// Micrófono y audio de Discord, por el canal local que abre su app de escritorio (RPC por IPC).
// La conexión se queda abierta a propósito: cuando la app que silenció se desconecta, Discord
// regresa la voz a como estaba, y el micrófono podría quedar abierto sin que nadie lo note.

import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { ActionError } from '../../shared/actions.js';

const SCOPES = ['rpc', 'rpc.voice.read', 'rpc.voice.write'];
const TOKEN_URL = 'https://discord.com/api/oauth2/token';
export const REDIRECT = 'http://localhost';
const MAX_FRAME = 4 * 1024 * 1024;

export function frame(op, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  const head = Buffer.alloc(8);
  head.writeUInt32LE(op, 0);
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

function socketPaths() {
  const base = process.platform === 'win32' ? '\\\\?\\pipe' : process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || os.tmpdir();
  return Array.from({ length: 10 }, (_, i) => (process.platform === 'win32' ? `${base}\\discord-ipc-${i}` : path.join(base, `discord-ipc-${i}`)));
}

export function createDiscord({ store, fetchImpl, onChange, paths = socketPaths(), now = Date.now, retryMs = 15_000 }) {
  let conn = null; // { socket, pending, authed }
  let voice = null;
  let error = null;
  let timer = null;
  let closed = false;
  let working = null;
  const config = () => store.getIntegration('discord');

  const openSocket = (file) => new Promise((resolve, reject) => {
    const s = net.connect(file);
    s.once('connect', () => { s.off('error', reject); resolve(s); });
    s.once('error', reject);
  });

  function lost(c, message) {
    for (const p of c.pending.values()) { clearTimeout(p.t); p.reject(new ActionError(message)); }
    c.pending.clear();
    if (conn !== c) return;
    conn = null;
    voice = null;
    error = message;
    onChange();
    schedule();
  }

  async function open(clientId) {
    let socket = null;
    for (const p of paths) { try { socket = await openSocket(p); break; } catch {} }
    if (!socket) throw new ActionError('Discord no está abierto en esta computadora');
    const c = { socket, pending: new Map(), ready: null };
    const ready = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new ActionError('Discord no respondió')), 8000);
      c.ready = (err) => { clearTimeout(t); if (err) reject(err); else resolve(); };
    });
    let buf = Buffer.alloc(0);
    socket.on('error', () => {});
    socket.on('close', () => { c.ready(new ActionError('Discord cerró la conexión')); lost(c, 'Discord se cerró'); });
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 8) {
        const op = buf.readUInt32LE(0);
        const len = buf.readUInt32LE(4);
        if (len > MAX_FRAME) { socket.destroy(); return; }
        if (buf.length < 8 + len) return;
        let m = null;
        try { m = JSON.parse(buf.subarray(8, 8 + len).toString('utf8')); } catch {}
        buf = buf.subarray(8 + len);
        if (op === 3) socket.write(frame(4, m ?? {}));
        else if (op === 2) { c.ready(new ActionError(`Discord rechazó la conexión: ${String(m?.message ?? '').slice(0, 120)}`)); socket.destroy(); return; } else if (op === 1 && m) receive(c, m);
      }
    });
    socket.write(frame(0, { v: 1, client_id: clientId }));
    try { await ready; } catch (e) { socket.destroy(); throw e; }
    return c;
  }

  function receive(c, m) {
    if (m.evt === 'READY') return c.ready();
    if (m.nonce && c.pending.has(m.nonce)) {
      const p = c.pending.get(m.nonce);
      clearTimeout(p.t);
      c.pending.delete(m.nonce);
      return m.evt === 'ERROR' ? p.reject(new ActionError(`Discord: ${String(m.data?.message ?? 'error').slice(0, 160)}`)) : p.resolve(m.data ?? {});
    }
    if (m.evt === 'VOICE_SETTINGS_UPDATE') {
      // Según la versión, el aviso puede venir sin "mute" ni "deaf": entonces se preguntan.
      if (typeof m.data?.mute === 'boolean') setVoice(m.data);
      else command(c, 'GET_VOICE_SETTINGS').then(setVoice).catch(() => {});
    }
    return undefined;
  }

  function command(c, cmd, args = {}, { evt, ms = 8000 } = {}) {
    const nonce = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { c.pending.delete(nonce); reject(new ActionError('Discord no respondió')); }, ms);
      c.pending.set(nonce, { resolve, reject, t });
      c.socket.write(frame(1, { cmd, args, nonce, ...(evt ? { evt } : {}) }));
    });
  }

  function setVoice(d) {
    const next = { mute: typeof d.mute === 'boolean' ? d.mute : voice?.mute ?? false, deaf: typeof d.deaf === 'boolean' ? d.deaf : voice?.deaf ?? false };
    if (voice && voice.mute === next.mute && voice.deaf === next.deaf) return;
    voice = next;
    onChange();
  }

  async function token(params, cfg) {
    let res;
    try {
      res = await fetchImpl(TOKEN_URL, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000), body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, ...params }) });
    } catch { throw new ActionError('No se pudo conectar con discord.com'); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.access_token) throw new ActionError(`Discord no dio acceso: ${String(j.error_description ?? j.error ?? `error ${res.status}`).slice(0, 160)}`);
    return { ...cfg, access: j.access_token, refresh: j.refresh_token ?? cfg.refresh, expiresAt: now() + (Number(j.expires_in) || 3600) * 1000 };
  }

  async function enter(c, cfg) {
    await command(c, 'AUTHENTICATE', { access_token: cfg.access });
    const v = await command(c, 'GET_VOICE_SETTINGS');
    await command(c, 'SUBSCRIBE', {}, { evt: 'VOICE_SETTINGS_UPDATE' });
    if (c.socket.destroyed) throw new ActionError('Discord se cerró');
    conn = c;
    error = null;
    voice = null;
    setVoice(v);
  }

  function schedule() {
    clearTimeout(timer);
    if (closed || !config()?.access) return;
    timer = setTimeout(start, retryMs);
    timer.unref?.();
  }

  // Conexión normal, con el acceso ya guardado.
  function start() {
    if (closed || conn || working || !config()?.access) return working ?? Promise.resolve();
    clearTimeout(timer);
    working = (async () => {
      let c = null;
      try {
        let cfg = config();
        c = await open(cfg.clientId);
        if (now() > cfg.expiresAt - 60_000) { cfg = await token({ grant_type: 'refresh_token', refresh_token: cfg.refresh }, cfg); store.setIntegration('discord', cfg); }
        await enter(c, cfg);
      } catch (e) {
        c?.socket.destroy();
        if (error !== e.message) { error = e.message; onChange(); }
        schedule();
      }
    })().finally(() => { working = null; });
    return working;
  }

  function disconnect() {
    clearTimeout(timer);
    const c = conn;
    conn = null;
    voice = null;
    c?.socket.destroy();
  }

  return {
    get configured() { return Boolean(config()?.access); },
    data: () => (voice ? { ready: true, ...voice } : { ready: false }),
    adminState: () => ({ configured: Boolean(config()?.access), clientId: config()?.clientId ?? '', connected: Boolean(voice), error, redirect: REDIRECT }),
    // Pide permiso: Discord muestra una ventana para aceptar.
    async connect({ clientId, clientSecret }) {
      const prev = config();
      const id = String(clientId ?? '').trim();
      if (!/^\d{15,22}$/.test(id)) throw new Error('El Application ID es un número largo');
      const secret = String(clientSecret ?? '').trim() || (prev?.clientId === id ? prev.clientSecret : '');
      if (!/^[\w-]{10,100}$/.test(secret)) throw new Error('Pega el Client Secret de tu app de Discord');
      await working;
      disconnect();
      const c = await open(id);
      try {
        const { code } = await command(c, 'AUTHORIZE', { client_id: id, scopes: SCOPES }, { ms: 90_000 });
        const cfg = await token({ grant_type: 'authorization_code', code: String(code), redirect_uri: REDIRECT }, { clientId: id, clientSecret: secret });
        await enter(c, cfg);
        store.setIntegration('discord', cfg);
        onChange();
      } catch (e) { c.socket.destroy(); schedule(); throw e; }
    },
    remove() { store.setIntegration('discord', null); disconnect(); error = null; },
    async run(a) {
      if (!config()?.access) throw new ActionError('Discord no está conectado en esta computadora');
      if (!conn) await start();
      if (!conn) throw new ActionError(error ?? 'Discord no está abierto en esta computadora');
      setVoice(await command(conn, 'SET_VOICE_SETTINGS', a.op === 'mute' ? { mute: !voice.mute } : { deaf: !voice.deaf }));
    },
    start,
    stop: disconnect,
    close() { closed = true; disconnect(); },
  };
}
