// OBS Studio por obs-websocket 5 (viene incluido desde OBS 28). La conexión queda abierta para
// saber al momento qué escena está al aire, si transmite y qué fuentes están en silencio.

import crypto from 'node:crypto';
import { ActionError } from '../../shared/actions.js';

const EVENTS = 1 | 2 | 4 | 8 | 64; // generales, configuración, escenas, fuentes y salidas
const REQUEST_MS = 5000;
const sha = (v) => crypto.createHash('sha256').update(v).digest('base64');
export const obsAuth = (password, { salt, challenge }) => sha(sha(password + salt) + challenge);

export function createObs({ store, WebSocketImpl, onChange, retryMs = 10_000 }) {
  let ws = null;
  let ready = false;
  let state = null;
  let error = null;
  let timer = null;
  let closed = false;
  let nextId = 1;
  const pending = new Map();
  const config = () => store.getIntegration('obs');

  function request(requestType, requestData) {
    if (!ready) return Promise.reject(new ActionError(config() ? (error ?? 'OBS no está abierto') : 'OBS no está configurado en esta computadora'));
    const requestId = String(nextId++);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { pending.delete(requestId); reject(new ActionError('OBS no respondió')); }, REQUEST_MS);
      pending.set(requestId, { resolve, reject, t });
      ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, ...(requestData ? { requestData } : {}) } }));
    });
  }
  const optional = (type, data) => request(type, data).catch(() => null);

  async function load() {
    const [scenes, stream, record, vcam, inputs] = await Promise.all([
      request('GetSceneList'), optional('GetStreamStatus'), optional('GetRecordStatus'), optional('GetVirtualCamStatus'), optional('GetInputList')]);
    // Solo las fuentes con audio responden; las demás dan error y se descartan.
    const mutes = {};
    await Promise.all((inputs?.inputs ?? []).slice(0, 200).map(async (i) => {
      const r = await optional('GetInputMute', { inputName: i.inputName });
      if (r) mutes[i.inputName] = r.inputMuted === true;
    }));
    state = {
      scene: scenes.currentProgramSceneName ?? '',
      scenes: (scenes.scenes ?? []).map((s) => String(s.sceneName)).reverse(),
      streaming: stream?.outputActive === true, recording: record?.outputActive === true, paused: record?.outputPaused === true,
      vcam: vcam?.outputActive === true, mutes,
    };
    onChange();
  }

  let reloading = null;
  function reload() {
    clearTimeout(reloading);
    reloading = setTimeout(() => load().catch(() => {}), 150);
    reloading.unref?.();
  }

  function onEvent(type, d = {}) {
    if (/^(Scene(Created|Removed|NameChanged|ListChanged)|Input(Created|Removed|NameChanged)|CurrentSceneCollectionChanged)$/.test(type)) return reload();
    if (!state) return undefined;
    if (type === 'CurrentProgramSceneChanged') state.scene = String(d.sceneName);
    else if (type === 'StreamStateChanged') state.streaming = d.outputActive === true;
    else if (type === 'RecordStateChanged') { state.recording = d.outputActive === true || d.outputState === 'OBS_WEBSOCKET_OUTPUT_PAUSED'; state.paused = d.outputState === 'OBS_WEBSOCKET_OUTPUT_PAUSED'; } else if (type === 'VirtualcamStateChanged') state.vcam = d.outputActive === true;
    else if (type === 'InputMuteStateChanged') state.mutes[String(d.inputName)] = d.inputMuted === true;
    else return undefined;
    return onChange();
  }

  function drop(message) {
    const was = ready || error !== message;
    ready = false;
    state = null;
    error = message;
    for (const p of pending.values()) { clearTimeout(p.t); p.reject(new ActionError('Se cortó la conexión con OBS')); }
    pending.clear();
    if (was) onChange();
  }

  function connect() {
    clearTimeout(timer);
    const cfg = config();
    if (closed || !cfg) return;
    let socket;
    try { socket = new WebSocketImpl(cfg.url, 'obswebsocket.json', { handshakeTimeout: 5000 }); } catch { drop('Dirección de OBS inválida'); return; }
    ws = socket;
    socket.on('error', () => {});
    socket.on('message', (raw) => {
      if (ws !== socket) return;
      let m;
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (m.op === 0) {
        const auth = m.d?.authentication;
        socket.send(JSON.stringify({ op: 1, d: { rpcVersion: 1, eventSubscriptions: EVENTS, ...(auth ? { authentication: obsAuth(cfg.password, auth) } : {}) } }));
      } else if (m.op === 2) {
        ready = true;
        error = null;
        load().catch((e) => { error = e.message; onChange(); });
      } else if (m.op === 5) onEvent(m.d?.eventType, m.d?.eventData);
      else if (m.op === 7) {
        const p = pending.get(m.d?.requestId);
        if (!p) return;
        clearTimeout(p.t);
        pending.delete(m.d.requestId);
        if (m.d.requestStatus?.result) p.resolve(m.d.responseData ?? {});
        else p.reject(new ActionError(`OBS no pudo hacerlo${m.d.requestStatus?.comment ? `: ${String(m.d.requestStatus.comment).slice(0, 160)}` : ''}`));
      }
    });
    socket.on('close', (code) => {
      if (ws !== socket) return;
      ws = null;
      drop(code === 4009 ? 'La contraseña de OBS no es correcta' : 'OBS no está abierto o su servidor WebSocket está apagado');
      if (closed || !config()) return;
      timer = setTimeout(connect, retryMs);
      timer.unref?.();
    });
  }

  function disconnect() {
    clearTimeout(timer);
    const s = ws;
    ws = null;
    try { s?.terminate(); } catch {}
    drop(null);
  }

  return {
    get configured() { return Boolean(config()); },
    data: () => (state ? { ready: true, scene: state.scene, streaming: state.streaming, recording: state.recording, paused: state.paused, vcam: state.vcam, mutes: state.mutes } : { ready: false }),
    adminState: () => ({ configured: Boolean(config()), url: config()?.url ?? '', connected: Boolean(state), error }),
    configure({ url, password }) {
      let u;
      try { u = new URL(String(url ?? '').trim()); } catch { throw new Error('Dirección inválida: por ejemplo ws://127.0.0.1:4460'); }
      if (!['ws:', 'wss:'].includes(u.protocol)) throw new Error('La dirección de OBS empieza con ws://');
      const prev = config();
      const base = `${u.protocol}//${u.host}`;
      store.setIntegration('obs', { url: base, password: String(password ?? '') || (prev?.url === base ? prev.password : '') });
      disconnect();
      connect();
    },
    remove() { store.setIntegration('obs', null); disconnect(); },
    options: (kind) => (kind === 'mute' ? Object.keys(state?.mutes ?? {}) : state?.scenes ?? []).map((n) => ({ id: n, name: n })),
    async run(a) {
      switch (a.op) {
        case 'scene': return void await request('SetCurrentProgramScene', { sceneName: a.name });
        case 'mute': return void await request('ToggleInputMute', { inputName: a.name });
        case 'replay': return void await request('SaveReplayBuffer');
        default: return void await request({ stream: 'ToggleStream', record: 'ToggleRecord', pause: 'ToggleRecordPause', vcam: 'ToggleVirtualCam' }[a.op]);
      }
    },
    condition(what) {
      if (!state) throw new ActionError(config() ? (error ?? 'OBS no está abierto') : 'OBS no está configurado en esta computadora');
      return what === 'stream' ? state.streaming : state.recording;
    },
    start() { if (!ws) connect(); },
    stop: disconnect,
    close() { closed = true; clearTimeout(reloading); disconnect(); },
  };
}
