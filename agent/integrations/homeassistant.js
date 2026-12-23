// Home Assistant por su API REST. Solo se consultan los dispositivos que alguna tablet muestra.

import { ActionError, HA_DOMAINS, HA_ONE_SHOT, haDomain } from '../../shared/actions.js';

const TIMEOUT_MS = 8000;
const POLL_MS = 3000;
const OFF = new Set(['off', 'closed', 'idle', 'paused', 'standby', 'not_home']);
const UNKNOWN = new Set(['unavailable', 'unknown', '']);

export function serviceFor(entity, op) {
  const d = haDomain(entity);
  if (d === 'button' || d === 'input_button') return 'press';
  if (HA_ONE_SHOT.includes(d)) return 'turn_on';
  if (d === 'cover') return { toggle: 'toggle', on: 'open_cover', off: 'close_cover' }[op];
  return { toggle: 'toggle', on: 'turn_on', off: 'turn_off' }[op];
}

export function createHomeAssistant({ store, fetchImpl, onChange, pollMs = POLL_MS }) {
  let wanted = [];
  let states = {};
  let error = null;
  let timer = null;
  let busy = false;
  const config = () => store.getIntegration('ha');

  async function api(path, { method = 'GET', body, cfg = config() } = {}) {
    if (!cfg) throw new ActionError('Home Assistant no está configurado en esta computadora');
    let res;
    try {
      res = await fetchImpl(`${cfg.url}/api${path}`, {
        method, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { Authorization: `Bearer ${cfg.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch { throw new ActionError('No se pudo conectar con Home Assistant'); }
    if (res.status === 401 || res.status === 403) throw new ActionError('Home Assistant rechazó el token; crea uno nuevo y guárdalo en el panel');
    if (res.status === 404) throw new ActionError('Home Assistant no encontró ese dispositivo');
    if (!res.ok) throw new ActionError(`Home Assistant respondió con error ${res.status}`);
    return res.json().catch(() => null);
  }

  const clip = (v, n) => String(v ?? '').slice(0, n);
  function toState(s) {
    const state = clip(s?.state, 60);
    const on = HA_ONE_SHOT.includes(haDomain(s?.entity_id)) || UNKNOWN.has(state) ? null : !OFF.has(state);
    return { state, on, name: clip(s?.attributes?.friendly_name, 60), unit: clip(s?.attributes?.unit_of_measurement, 12) };
  }

  async function refresh() {
    if (busy || !config() || !wanted.length) return;
    busy = true;
    try {
      const list = [...wanted];
      let failed = null;
      const got = await Promise.all(list.map(async (id) => {
        try { return [id, toState(await api(`/states/${id}`))]; } catch (e) { failed = e.message; return [id, { state: 'unavailable', on: null, name: '', unit: '' }]; }
      }));
      const next = Object.fromEntries(got);
      const changed = JSON.stringify(next) !== JSON.stringify(states) || failed !== error;
      states = next;
      error = failed;
      if (changed) onChange();
    } finally { busy = false; }
  }

  function sync() {
    const active = Boolean(config()) && wanted.length > 0;
    if (active && !timer) { timer = setInterval(refresh, pollMs); timer.unref?.(); }
    if (!active && timer) { clearInterval(timer); timer = null; states = {}; }
    if (active) refresh();
  }

  return {
    get configured() { return Boolean(config()); },
    want(list) {
      const next = [...new Set(list)].slice(0, 100);
      if (next.join() === wanted.join()) return;
      wanted = next;
      sync();
    },
    data: () => states,
    adminState: () => ({ configured: Boolean(config()), url: config()?.url ?? '', error }),

    async configure({ url, token }) {
      let u;
      try { u = new URL(String(url ?? '').trim()); } catch { throw new Error('Dirección inválida: por ejemplo http://homeassistant.local:8123'); }
      if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Dirección inválida: usa http:// o https://');
      const base = u.origin + u.pathname.replace(/\/+$/, '');
      const prev = config();
      // El token guardado solo se reutiliza si la dirección no cambió.
      const t = String(token ?? '').trim() || (prev?.url === base ? prev.token : '');
      if (!t) throw new Error('Pega el token de acceso de larga duración');
      if (!/^[\x21-\x7e]{10,2000}$/.test(t)) throw new Error('Ese token no parece válido');
      const cfg = { url: base, token: t };
      await api('/', { cfg });
      store.setIntegration('ha', cfg);
      error = null;
      sync();
    },
    remove() { store.setIntegration('ha', null); states = {}; error = null; sync(); },

    // Para elegir en el editor.
    async options(kind) {
      const all = await api('/states');
      return (Array.isArray(all) ? all : [])
        .filter((s) => typeof s?.entity_id === 'string' && (kind === 'sensor' || HA_DOMAINS.includes(haDomain(s.entity_id))))
        .map((s) => ({ id: clip(s.entity_id, 141), name: clip(s.attributes?.friendly_name || s.entity_id, 60) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'es')).slice(0, 1000);
    },

    async run(a) {
      await api(`/services/${haDomain(a.entity)}/${serviceFor(a.entity, a.op)}`, { method: 'POST', body: { entity_id: a.entity } });
      setTimeout(refresh, 400).unref?.();
    },
    async isOn(entity) { return toState(await api(`/states/${entity}`)).on; },
    refresh,
    start: sync,
    close() { wanted = []; if (timer) clearInterval(timer); timer = null; },
  };
}
