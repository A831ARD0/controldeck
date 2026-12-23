// "Escuchar aquí": reproduce en esta tablet o teléfono el sonido de una computadora. Llega por el
// canal cifrado en trozos cortos que se programan uno tras otro, con una reserva pequeña que crece
// si la red se atrasa y se achica cuando deja de fallar.

import { packSound, unpackSound } from '/shared/sound.js';

// start: reserva inicial; max: hasta dónde crece; keep: la mínima que se conserva al recortar.
const NORMAL = { start: 0.08, max: 0.3, keep: 0.06, grow: 0.02, extra: 0.25 };
const LOW = { start: 0.04, max: 0.12, keep: 0.03, grow: 0.01, extra: 0.15 };
const ACK_EVERY = 5; // trozos
const CALM_MS = 10_000; // sin cortes durante este rato: la reserva se achica poco a poco
const loud = (x) => x > 0.0005 || x < -0.0005;
const QUIET_MS = 4000;

export function createListener({ conns, onChange, onError }) {
  let key = null; // computadora que se escucha (null: nada)
  let client = null; // conexión en la que ya se pidió
  let ctx = null;
  let out = null; // a dónde va el sonido
  let audio = null; // reproductor que lo mantiene con la pantalla bloqueada
  let mode = NORMAL;
  let cutAt = 0;
  let offset = null;
  let bestRtt = Infinity;
  let delays = [];
  let delay = 0; // ms, el de los últimos 2 s
  let next = 0;
  let target = NORMAL.start;
  let keep = NORMAL.keep;
  let slack = Infinity;
  let trim = 0;
  let loudAt = 0;
  let startedAt = 0;
  let timer = null;

  const category = (type) => { try { navigator.audioSession.type = type; } catch {} };
  const agent = () => conns.list().find((a) => a.key === key) ?? null;

  function stop(error) {
    if (!key) return;
    conns.sendTo(key, { k: 'listen.stop' });
    key = null; client = null;
    clearInterval(timer);
    if (audio) { audio.pause(); audio.srcObject = null; audio = null; }
    ctx?.close().catch(() => {});
    ctx = null;
    category('auto');
    if (error) onError(error);
    onChange();
  }

  // Pide el sonido, también después de reconectar.
  function sync() {
    if (!key) return;
    const a = agent();
    if (!a) return void stop();
    if (a.live.status !== 'ready' || a.live.client === client) return;
    const mine = client = a.live.client;
    next = 0; offset = null; bestRtt = Infinity; delays = []; delay = 0;
    askTime();
    conns.requestTo(key, { k: 'listen.start', bin: true }).catch((e) => { if (client === mine && a.live.status === 'ready') stop(e.message); });
  }

  // Se llama directo desde el toque: el navegador solo deja empezar a sonar así.
  function start(agentKey, { background = false, low = false } = {}) {
    key = agentKey; client = null;
    mode = low ? LOW : NORMAL;
    next = 0; target = mode.start; keep = mode.keep; slack = Infinity; trim = 0; loudAt = 0; startedAt = Date.now();
    // 'playback' suena en iPhone y iPad aunque esté en silencio, pero agrega retraso.
    category(low ? 'auto' : 'playback');
    ctx = new (window.AudioContext ?? window.webkitAudioContext)({ latencyHint: 'interactive' });
    ctx.resume().catch(() => {});
    out = ctx.destination;
    if (background) {
      out = ctx.createMediaStreamDestination();
      audio = new Audio();
      audio.srcObject = out.stream;
      audio.play().catch(() => { if (ctx && audio) { audio = null; out = ctx.destination; onError('Este dispositivo no permite seguir con la pantalla bloqueada; deja ControlDeck a la vista'); } });
    }
    timer = setInterval(() => {
      // Lo que sobró en la reserva durante estos 2 s es retraso de más: se recorta.
      trim = slack < Infinity && slack > keep + 0.02 ? slack - keep : 0;
      slack = Infinity;
      if (Date.now() - Math.max(cutAt, startedAt) > CALM_MS) { target = Math.max(mode.start, target * 0.9); keep = Math.max(mode.keep, keep * 0.9); }
      delay = delays.length ? Math.round(delays.sort((a, b) => a - b)[delays.length >> 1] / 10) * 10 : 0;
      delays = [];
      if (key && agent()?.live.status === 'ready') askTime();
      onChange();
    }, 2000);
    sync();
    onChange();
  }

  // Diferencia entre el reloj de la computadora y el de aquí, para saber el retraso real.
  function askTime() {
    const t0 = Date.now();
    conns.requestTo(key, { k: 'ping' }).then((r) => {
      const rtt = Date.now() - t0;
      if (typeof r.now === 'number' && rtt <= bestRtt + 2) { bestRtt = rtt; offset = r.now - (t0 + rtt / 2); }
    }).catch(() => {});
  }

  // Agentes anteriores mandan el sonido como texto.
  function fromText(rate, b64) {
    const bin = atob(b64);
    const pcm = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return pcm.length >= 4 ? unpackSound(packSound({ n: 0, at: 0, rate, pcm })) : null;
  }

  function play(p) {
    if (!p || !ctx) return;
    if (p.n && p.n % ACK_EVERY === 0) conns.sendTo(key, { k: 'listen.ack', n: p.n });
    if (ctx.state !== 'running') { ctx.resume().catch(() => {}); return; }
    const now = ctx.currentTime;
    const long = p.frames / p.rate;
    if (next < now + 0.005) {
      if (next > 0) { cutAt = Date.now(); target = Math.min(mode.max, target + mode.grow); keep = Math.min(target, keep + 0.005); }
      next = now + target;
    }
    slack = Math.min(slack, next - now);
    if (trim >= long || next - now > target + mode.extra) { trim -= long; return; }
    const buf = ctx.createBuffer(2, p.frames, p.rate);
    buf.getChannelData(0).set(p.left);
    buf.getChannelData(1).set(p.right);
    if (p.left.some(loud) || p.right.some(loud)) loudAt = Date.now();
    const s = ctx.createBufferSource();
    s.buffer = buf;
    s.connect(out);
    s.start(next);
    if (p.at && offset !== null) delays.push(Date.now() + offset + (next - now + (ctx.outputLatency || ctx.baseLatency || 0)) * 1000 - p.at);
    next += long;
  }

  return {
    get active() { return key !== null; },
    get background() { return audio !== null; },
    get name() { return agent()?.name ?? ''; },
    start,
    stop: () => stop(),
    sync,
    receive(from, p) {
      if (from !== key) return;
      if (p.end) stop(p.error || 'La computadora dejó de mandar el sonido');
      else if (p.bytes) play(unpackSound(p.bytes));
      else if (typeof p.d === 'string') play(fromText(p.r, p.d));
    },
    // Estado para la tecla.
    state() {
      if (!key) return { on: false, bad: false, text: 'Toca para escuchar' };
      const a = agent();
      if (a?.live.status !== 'ready') return { on: true, bad: false, text: 'Reconectando…' };
      if (loudAt && Date.now() - loudAt < QUIET_MS) return { on: true, bad: false, text: delay > 0 ? `Escuchando · ${delay} ms` : `Escuchando ${a.name}` };
      return { on: true, bad: false, text: Date.now() - startedAt < QUIET_MS ? 'Conectando…' : 'Sin sonido por ahora' };
    },
  };
}
