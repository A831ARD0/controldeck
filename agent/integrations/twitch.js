// Twitch: clips, marcadores, chat, título, anuncios y espectadores. La cuenta se conecta con el
// flujo de código (se aprueba en twitch.tv): ControlDeck nunca ve la contraseña.

import { ActionError, expandText } from '../../shared/actions.js';

const SCOPES = 'clips:edit channel:manage:broadcast user:write:chat channel:edit:commercial';
const ID = 'https://id.twitch.tv/oauth2';
const HELIX = 'https://api.twitch.tv/helix';
const TIMEOUT_MS = 10_000;
const POLL_MS = 60_000;

export function createTwitch({ store, fetchImpl, onChange, now = Date.now, pollMs = POLL_MS }) {
  let wanted = false;
  let live = null;
  let error = null;
  let login = null; // conexión en curso: { userCode, url, timer }
  let timer = null;
  let refreshing = null;
  const config = () => store.getIntegration('twitch');

  async function send(url, init) {
    try { return await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) }); } catch { throw new ActionError('No se pudo conectar con Twitch'); }
  }
  async function form(path, params) {
    const res = await send(`${ID}/${path}`, { method: 'POST', body: new URLSearchParams(params) });
    return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) };
  }

  // El token de renovación sirve una sola vez: dos renovaciones a la vez perderían la conexión.
  function renew() {
    refreshing ??= (async () => {
      const cfg = config();
      const r = await form('token', { client_id: cfg.clientId, grant_type: 'refresh_token', refresh_token: cfg.refresh });
      if (!r.ok) {
        if (r.status === 400 || r.status === 401) { error = 'La conexión con Twitch venció; vuelve a conectarla en el panel'; onChange(); throw new ActionError(error); }
        throw new ActionError(`Twitch respondió con error ${r.status}`);
      }
      store.setIntegration('twitch', { ...cfg, access: r.body.access_token, refresh: r.body.refresh_token ?? cfg.refresh, expiresAt: now() + (r.body.expires_in ?? 3600) * 1000 });
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function api(path, { method = 'GET', body } = {}, retried = false) {
    if (!config()?.access) throw new ActionError('Twitch no está conectado en esta computadora');
    if (now() > config().expiresAt - 60_000) await renew();
    const cfg = config();
    const res = await send(`${HELIX}${path}`, {
      method, headers: { Authorization: `Bearer ${cfg.access}`, 'Client-Id': cfg.clientId, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 && !retried) { await renew(); return api(path, { method, body }, true); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 404) throw new ActionError('Tu canal de Twitch no está en vivo');
      throw new ActionError(`Twitch no lo aceptó: ${String(j.message || `error ${res.status}`).slice(0, 160)}`);
    }
    return j;
  }

  async function refresh() {
    if (!wanted || !config()?.access) return;
    try {
      const j = await api(`/streams?${new URLSearchParams({ user_id: config().user.id })}`);
      const s = j.data?.[0];
      const next = s ? { live: true, viewers: Number(s.viewer_count) || 0 } : { live: false, viewers: 0 };
      const changed = JSON.stringify(next) !== JSON.stringify(live) || error;
      live = next;
      error = null;
      if (changed) onChange();
    } catch (e) { if (error !== e.message) { error = e.message; live = null; onChange(); } }
  }
  function sync() {
    const active = wanted && Boolean(config()?.access);
    if (active && !timer) { timer = setInterval(refresh, pollMs); timer.unref?.(); refresh(); }
    if (!active && timer) { clearInterval(timer); timer = null; live = null; }
  }
  function cancelLogin() { clearTimeout(login?.timer); login = null; }

  return {
    get configured() { return Boolean(config()?.access); },
    want(v) { if (v !== wanted) { wanted = v; sync(); } },
    data: () => live,
    adminState: () => ({
      configured: Boolean(config()?.access), clientId: config()?.clientId ?? '', user: config()?.user?.login ?? '', error,
      login: login ? { userCode: login.userCode, url: login.url } : null,
    }),

    async connect({ clientId }) {
      const id = String(clientId ?? '').trim();
      if (!/^[a-z0-9]{10,60}$/i.test(id)) throw new Error('Ese Client ID no parece válido');
      cancelLogin();
      const r = await form('device', { client_id: id, scopes: SCOPES });
      if (!r.ok) throw new Error(`Twitch no aceptó el Client ID${r.body.message ? `: ${String(r.body.message).slice(0, 120)}` : ''}. Revisa que la app sea de tipo Público.`);
      const url = String(r.body.verification_uri ?? '');
      if (!url.startsWith('https://www.twitch.tv/')) throw new Error('Twitch devolvió una dirección inesperada');
      const mine = { userCode: String(r.body.user_code).slice(0, 20), url, timer: null };
      const until = now() + Math.min(1800, Number(r.body.expires_in) || 1800) * 1000;
      const every = Math.max(1, Number(r.body.interval) || 5) * 1000;
      login = mine;
      error = null;
      const poll = async () => {
        if (login !== mine) return;
        if (now() > until) { login = null; error = 'Nadie aprobó la conexión a tiempo'; return; }
        try {
          const t = await form('token', { client_id: id, scopes: SCOPES, device_code: r.body.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
          if (login !== mine) return;
          if (t.ok) {
            const res = await send(`${HELIX}/users`, { headers: { Authorization: `Bearer ${t.body.access_token}`, 'Client-Id': id } });
            const user = (await res.json().catch(() => ({}))).data?.[0];
            if (login !== mine) return;
            login = null;
            if (!user) { error = 'Twitch no devolvió tu usuario; intenta de nuevo'; return; }
            store.setIntegration('twitch', { clientId: id, access: t.body.access_token, refresh: t.body.refresh_token, expiresAt: now() + (t.body.expires_in ?? 3600) * 1000, user: { id: String(user.id), login: String(user.login).slice(0, 60) } });
            sync();
            onChange();
            return;
          }
          if (!/pending|slow/i.test(String(t.body.message ?? ''))) { login = null; error = 'Twitch no aprobó la conexión'; return; }
        } catch {}
        mine.timer = setTimeout(poll, every);
        mine.timer.unref?.();
      };
      mine.timer = setTimeout(poll, every);
      mine.timer.unref?.();
      return { userCode: mine.userCode, url };
    },
    remove() { cancelLogin(); store.setIntegration('twitch', null); error = null; live = null; sync(); },

    async run(a, { answer } = {}) {
      const id = config()?.user?.id;
      const text = a.text ? await expandText(a.text, { answer }) : '';
      if (a.op === 'clip') return void await api(`/clips?${new URLSearchParams({ broadcaster_id: id })}`, { method: 'POST' });
      if (a.op === 'marker') return void await api('/streams/markers', { method: 'POST', body: { user_id: id, ...(text ? { description: text.slice(0, 140) } : {}) } });
      if (a.op === 'title') return void await api(`/channels?${new URLSearchParams({ broadcaster_id: id })}`, { method: 'PATCH', body: { title: text.slice(0, 140) } });
      if (a.op === 'ad') return void await api('/channels/commercial', { method: 'POST', body: { broadcaster_id: id, length: a.seconds } });
      const r = await api('/chat/messages', { method: 'POST', body: { broadcaster_id: id, sender_id: id, message: text.slice(0, 500) } });
      const sent = r.data?.[0];
      if (sent && sent.is_sent === false) throw new ActionError(`Twitch descartó el mensaje: ${String(sent.drop_reason?.message ?? 'sin motivo').slice(0, 160)}`);
      return undefined;
    },
    refresh,
    start: sync,
    close() { cancelLogin(); if (timer) clearInterval(timer); timer = null; },
  };
}
