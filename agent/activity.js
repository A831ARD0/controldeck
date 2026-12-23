// Observa qué app está al frente y cuánto lleva la persona sin tocar teclado o mouse. La tablet
// usa el tiempo de inactividad para saber en qué computadora estás trabajando ("sigue el foco").
// Solo consulta mientras hay alguna tablet conectada.

import os from 'node:os';

const ACTIVE_MS = 3000;
const HEARTBEAT_MS = 5_000;

// Uso de procesador entre dos lecturas de os.cpus(), en %.
export function cpuPercent(prev, next) {
  let idle = 0, total = 0;
  next.forEach((c, i) => {
    const p = prev[i];
    if (!p) return;
    const t = (o) => Object.values(o.times).reduce((a, b) => a + b, 0);
    total += t(c) - t(p);
    idle += c.times.idle - p.times.idle;
  });
  return total > 0 ? Math.round(100 * (1 - idle / total)) : null;
}

export function createActivityMonitor({ driver, hub, intervalMs = 1500, onApp = () => {} }) {
  let current = null;
  let polls = 0;
  let lastCpus = os.cpus();
  let audio = { volume: null, muted: null, micMuted: null };
  let audioRead = 0;
  let battery = null;
  let ram = null;
  let music = null; // lo que suena, con la hora de la lectura (at) para calcular por dónde va
  let musicRead = 0;
  const wantMusic = new Set();
  const wantAudio = new Set();
  let lastSent = 0;
  let wantClients = false;
  let wantAutomations = false;
  let closed = false;
  let timer = null;
  let busy = false;

  // Volumen y silencio reales. Devuelve si algo cambió. Una lectura que empezó antes que otra más
  // reciente se descarta: podría traer el estado de antes de tocar la tecla.
  async function readAudio() {
    if (!driver.audio) return false;
    const n = ++audioRead;
    const r = await driver.audio().catch(() => null);
    if (n !== audioRead) return false;
    const next = { volume: r?.volume ?? null, muted: r?.muted ?? null, micMuted: r?.micMuted ?? null };
    const changed = Object.keys(next).some((k) => next[k] !== audio[k]);
    audio = next;
    return changed;
  }

  async function readMusic() {
    if (!driver.nowPlaying) return false;
    const n = ++musicRead;
    const r = await driver.nowPlaying().catch(() => null);
    if (n !== musicRead) return false;
    const id = (m) => (m ? [m.app, m.title, m.artist, m.playing].join('|') : '');
    const changed = id(r) !== id(music);
    music = r ? { ...r, at: Date.now() } : null;
    return changed;
  }

  // Lo que se manda a la tablet: el texto de siempre y los datos para la tarjeta de música.
  function musicState() {
    if (!music) return { music: null, track: null };
    const { app, title, artist, album, duration, position, playing, at } = music;
    const now = position + (playing ? (Date.now() - at) / 1000 : 0);
    return {
      music: playing ? [artist, title].filter(Boolean).join(' — ').slice(0, 120) : '',
      track: { app, title, artist, album, duration, playing, position: Math.round(Math.min(now, duration || now) * 10) / 10 },
    };
  }

  async function poll() {
    if (busy) return;
    busy = true;
    try {
      const [app, idleMs] = await Promise.all([
        driver.frontmostApp().catch(() => ''),
        driver.idleMs().catch(() => null),
      ]);
      onApp(app);
      polls += 1;
      const cpus = os.cpus();
      const cpu = cpuPercent(lastCpus, cpus);
      lastCpus = cpus;
      const prevAudio = audio;
      if (wantAudio.size || polls % 3 === 1) await readAudio();
      if (polls % 20 === 1 && driver.battery) battery = await driver.battery().catch(() => null);
      if (polls % 3 === 1) ram = (driver.memory ? await driver.memory().catch(() => null) : null) ?? Math.round(100 * (1 - os.freemem() / os.totalmem()));
      let musicChanged = false;
      if (wantMusic.size && polls % 2 === 1) musicChanged = await readMusic();
      if (!wantMusic.size) music = null;
      const next = { app, idleMs, at: Date.now(), cpu, ram, ...audio, battery, ...musicState() };
      // Se avisa solo cuando cambia la app, cuando la persona empieza o deja de usar esta
      // computadora, o cada 10 s. La tablet estima el resto sumando el tiempo transcurrido.
      const active = (s) => s && s.idleMs !== null && s.idleMs < ACTIVE_MS;
      const changed = !current || current.app !== next.app || active(current) !== active(next) || ['volume', 'muted', 'micMuted'].some((k) => prevAudio[k] !== audio[k]) || musicChanged
        || next.at - lastSent >= HEARTBEAT_MS;
      current = next;
      if (changed) { lastSent = next.at; hub.broadcast({ k: 'state', ...next }); }
    } finally {
      busy = false;
    }
  }

  return {
    current: () => current,
    // Se consulta si hay tablets conectadas o si alguna automatización depende de la app al frente.
    update(hasClients = wantClients) {
      wantClients = hasClients;
      // Una vez cerrado no vuelve a arrancar (al cerrar el agente, las tablets se desconectan después).
      const want = !closed && (wantClients || wantAutomations);
      if (want && !timer) { driver.warmup?.(); timer = setInterval(poll, intervalMs); poll(); }
      if (!want && timer) { clearInterval(timer); timer = null; }
    },
    needForAutomations(v) { wantAutomations = v; this.update(); },
    // La música solo se consulta si alguna tablet tiene una tecla que la muestra; el volumen y el
    // silencio se consultan más seguido en ese caso.
    want(who, { music: m, audio: a }) {
      if (m) wantMusic.add(who); else wantMusic.delete(who);
      if (a) wantAudio.add(who); else wantAudio.delete(who);
    },
    track: () => music,
    async refreshMusic() {
      if (closed || !timer || !wantMusic.size) return;
      // La app tarda un momento en cambiar de canción o de estado.
      await new Promise((r) => setTimeout(r, 350));
      if (await readMusic() && current && !closed) {
        current = { ...current, ...musicState() };
        hub.broadcast({ k: 'state', ...current });
      }
    },
    // Después de una acción multimedia: avisar el estado nuevo sin esperar la siguiente lectura.
    async refreshAudio() {
      if (closed || !timer) return;
      if (await readAudio() && current && !closed) {
        current = { ...current, ...audio };
        hub.broadcast({ k: 'state', ...current });
      }
    },
    close() { closed = true; if (timer) clearInterval(timer); timer = null; },
  };
}

export function createHub({ onSizeChange = () => {} } = {}) {
  const sessions = new Set();
  return {
    add(s) { sessions.add(s); onSizeChange(sessions.size); },
    remove(s) { if (sessions.delete(s)) onSizeChange(sessions.size); },
    broadcast(payload, except) { for (const s of sessions) if (s !== except) s.send(payload); },
    kickDevice(deviceId) { for (const s of sessions) if (s.deviceId === deviceId) s.kick(); },
    get size() { return sessions.size; },
    // Conexiones abiertas por tablet: una tablet puede tener ControlDeck abierto en varios lugares.
    perDevice() { const m = {}; for (const s of sessions) if (s.deviceId) m[s.deviceId] = (m[s.deviceId] ?? 0) + 1; return m; },
  };
}
