// Trozos de sonido de "Escuchar aquí" (lo que va dentro del mensaje cifrado). Encabezado de 24 bytes:
//   u8 formato (0 PCM de 16 bits, 1 comprimido 4 a 1) · 3 libres · u32 número · f64 hora en ms ·
//   u32 muestras por segundo · u32 cuadros. Siempre estéreo, little endian.
// El comprimido es IMA ADPCM: cada trozo trae su punto de partida, así que se entiende por sí solo.

const HEAD = 24;
const STEP = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];
const MOVE = [-1, -1, -1, -1, 2, 4, 6, 8];

export const newSoundState = () => [{ p: 0, i: 0 }, { p: 0, i: 0 }];

// Avanza un canal con un código de 4 bits; codificar y decodificar usan lo mismo.
function advance(c, code) {
  const step = STEP[c.i];
  let d = step >> 3;
  if (code & 4) d += step;
  if (code & 2) d += step >> 1;
  if (code & 1) d += step >> 2;
  c.p = Math.max(-32768, Math.min(32767, code & 8 ? c.p - d : c.p + d));
  c.i = Math.max(0, Math.min(88, c.i + MOVE[code & 7]));
}
function codeFor(c, sample) {
  let step = STEP[c.i];
  let d = sample - c.p;
  let code = 0;
  if (d < 0) { code = 8; d = -d; }
  if (d >= step) { code |= 4; d -= step; }
  step >>= 1;
  if (d >= step) { code |= 2; d -= step; }
  step >>= 1;
  if (d >= step) code |= 1;
  return code;
}

// state: el de newSoundState para comprimir; sin él, va tal cual.
export function packSound({ n, at, rate, pcm, state = null }) {
  const frames = pcm.length >> 2;
  const out = new Uint8Array(HEAD + (state ? 8 + frames : frames * 4));
  const v = new DataView(out.buffer);
  out[0] = state ? 1 : 0;
  v.setUint32(4, n, true);
  v.setFloat64(8, at, true);
  v.setUint32(16, rate, true);
  v.setUint32(20, frames, true);
  if (!state) { out.set(pcm.subarray(0, frames * 4), HEAD); return out; }
  state.forEach((c, k) => { v.setInt16(HEAD + k * 4, c.p, true); out[HEAD + k * 4 + 2] = c.i; });
  const src = new DataView(pcm.buffer, pcm.byteOffset, frames * 4);
  for (let f = 0; f < frames; f++) {
    let byte = 0;
    for (let k = 0; k < 2; k++) {
      const code = codeFor(state[k], src.getInt16(f * 4 + k * 2, true));
      advance(state[k], code);
      byte |= code << (k * 4);
    }
    out[HEAD + 8 + f] = byte;
  }
  return out;
}

// Devuelve { n, at, rate, frames, left, right } con muestras de -1 a 1, o null si no se entiende.
export function unpackSound(bytes) {
  if (bytes.length < HEAD) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const small = bytes[0] === 1;
  const rate = v.getUint32(16, true);
  const frames = v.getUint32(20, true);
  if (bytes[0] > 1 || rate < 8000 || rate > 192_000 || !frames || frames > rate) return null;
  if (bytes.length !== HEAD + (small ? 8 + frames : frames * 4)) return null;
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  if (small) {
    const st = [0, 4].map((o) => ({ p: v.getInt16(HEAD + o, true), i: Math.min(88, bytes[HEAD + o + 2]) }));
    for (let f = 0; f < frames; f++) {
      const b = bytes[HEAD + 8 + f];
      advance(st[0], b & 15); advance(st[1], b >> 4);
      left[f] = st[0].p / 32768; right[f] = st[1].p / 32768;
    }
  } else {
    for (let f = 0; f < frames; f++) { left[f] = v.getInt16(HEAD + f * 4, true) / 32768; right[f] = v.getInt16(HEAD + f * 4 + 2, true) / 32768; }
  }
  return { n: v.getUint32(4, true), at: v.getFloat64(8, true), rate, frames, left, right };
}

// Une los trozos en un sonido continuo. Guarda una reserva para aguantar los huecos de la red: crece
// con cada corte, según cuánto faltó, y se achica sola cuando sobra, yendo apenas más rápido (0.6 %, no se nota) en vez de
// quitar pedazos. refill: con cuánto se empieza; margin: lo que debe sobrar en el peor momento.
const NORMAL = { refill: 0.2, maxRefill: 0.7, margin: 0.1, maxMargin: 0.4 };
const MUSIC = { refill: 1.2, maxRefill: 2, margin: 0.8, maxMargin: 1.5 };
const LOW = { refill: 0.1, maxRefill: 0.45, margin: 0.04, maxMargin: 0.14 };
const WINDOW_S = 2;
const WINDOWS = 45; // recuerda los tirones de los últimos 90 s
const CALM_S = 180;
const EXTRA_S = 0.04;
const FAST = 1.006;
const SLOW = 0.996;
const BLEND_S = 0.006;

export function createSmoother({ outRate, mode: name = 'normal' }) {
  const mode = { music: MUSIC, low: LOW }[name] ?? NORMAL;
  let next = 0; // cuadro de salida donde sigue el sonido (0: hay que empezar)
  let started = false;
  let hist = [new Float32Array(3), new Float32Array(3)]; // últimas muestras, para unir los trozos
  let pos = 1;
  let last = [0, 0];
  let lastN = 0;
  let speed = 1;
  let { refill, margin } = mode;
  let mins = [];
  let min = Infinity;
  let windowAt = 0;
  let cutAt = 0;
  let calmAt = 0;
  let debt = 0; // segundos por saltar
  let cuts = 0;

  function review(now) {
    if (now - windowAt < WINDOW_S) return;
    windowAt = now;
    if (min < Infinity) mins.push(min);
    if (mins.length > WINDOWS) mins.shift();
    min = Infinity;
    if (now - Math.max(cutAt, calmAt) > CALM_S) { calmAt = now; margin = Math.max(mode.margin, margin * 0.8); refill = Math.max(mode.refill, refill * 0.8); }
    const spare = mins.length ? Math.min(...mins) - margin : 0;
    const recent = mins.length ? Math.min(...mins.slice(-3)) : margin;
    speed = mins.length >= 5 && spare > 0.02 ? FAST : recent < margin * 0.4 ? SLOW : 1;
  }

  return {
    get cuts() { return cuts; },
    // Devuelve { at (segundos), left, right } ya en la frecuencia de salida, o null si se descarta.
    push(p, now) {
      let ahead = next / outRate - now;
      let blend = p.n > 0 && lastN > 0 && p.n !== lastN + 1; // la computadora se saltó sonido
      lastN = p.n;
      if (!started || ahead < 0.005) {
        if (started) {
          const late = Math.min(1, Math.max(0, -ahead)) + EXTRA_S;
          cuts++; cutAt = now; mins = []; min = Infinity; speed = 1;
          refill = Math.min(mode.maxRefill, refill + late);
          margin = Math.min(mode.maxMargin, margin + late);
        } else { windowAt = calmAt = now; }
        started = true;
        next = Math.ceil((now + refill) * outRate);
        ahead = refill;
        last = [0, 0]; // empieza desde silencio
        blend = true; debt = 0;
      }
      // Llegó mucho junto después de un atasco: se salta de una vez hasta la reserva normal.
      if (!debt && ahead > mode.maxRefill + 0.3) debt = ahead - refill;
      if (debt > 0) {
        debt -= p.frames / p.rate;
        if (debt > 0) return null;
        debt = 0; blend = true;
      }
      min = Math.min(min, ahead);
      review(now);

      const step = (p.rate / outRate) * speed;
      const size = 3 + p.frames;
      const count = Math.max(0, Math.ceil((size - 2 - pos) / step));
      const out = [p.left, p.right].map((x, ch) => {
        const src = new Float32Array(size);
        src.set(hist[ch]); src.set(x, 3);
        hist[ch] = src.slice(size - 3);
        const y = new Float32Array(count);
        for (let i = 0; i < count; i++) {
          const at = pos + i * step;
          const k = Math.floor(at);
          const t = at - k;
          const a = src[k - 1], b = src[k], c = src[k + 1], d = src[k + 2];
          y[i] = t === 0 ? b : b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
        }
        if (blend) { const n = Math.min(count, Math.round(BLEND_S * outRate)); for (let i = 0; i < n; i++) y[i] = last[ch] + (y[i] - last[ch]) * (i / n); }
        if (count) last[ch] = y[count - 1];
        return y;
      });
      pos += count * step - (size - 3);
      if (!count) return null;
      const at = next / outRate;
      next += count;
      return { at, left: out[0], right: out[1] };
    },
  };
}
