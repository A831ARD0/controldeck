// Reúne las integraciones: qué hay configurado, qué datos necesita cada tablet y cómo se ejecuta
// cada acción. Las claves viven en la computadora; a la tablet solo le llega el estado.

import WebSocket from 'ws';
import { ActionError } from '../../shared/actions.js';
import { createHttp } from './http.js';
import { createHomeAssistant } from './homeassistant.js';
import { createObs } from './obs.js';
import { createTwitch } from './twitch.js';
import { createDiscord } from './discord.js';
import { createCalendar } from './calendar.js';

const LIVE = ['ha', 'obs', 'twitch', 'discord', 'calendar'];

export function createIntegrations({ store, hub, fetchImpl = globalThis.fetch, WebSocketImpl = WebSocket, options = {} }) {
  const wants = new Map(); // sesión de tablet -> { ha: [...], twitch, calendar }
  let closed = false;
  let sent = '';
  const base = { store, fetchImpl, onChange: () => publish() };
  const mods = {
    http: createHttp(base),
    ha: createHomeAssistant({ ...base, ...options.ha }),
    obs: createObs({ ...base, WebSocketImpl, ...options.obs }),
    twitch: createTwitch({ ...base, ...options.twitch }),
    discord: createDiscord({ ...base, ...options.discord }),
    calendar: createCalendar({ ...base, ...options.calendar }),
  };
  const allowed = () => store.getPolicy().allow.integrations !== false;

  function snapshot() {
    const list = allowed() ? LIVE.filter((k) => mods[k].configured) : [];
    return { list, data: Object.fromEntries(list.map((k) => [k, mods[k].data()])) };
  }
  function publish() {
    if (closed) return;
    const s = snapshot();
    const json = JSON.stringify(s);
    if (json === sent) return;
    sent = json;
    hub.broadcast({ k: 'integ', ...s });
  }
  function syncWants() {
    const all = allowed() ? [...wants.values()] : [];
    mods.ha.want(all.flatMap((w) => w.ha));
    mods.twitch.want(all.some((w) => w.twitch));
    mods.calendar.want(all.some((w) => w.calendar));
  }
  const need = (name) => { if (!mods[name]) throw new Error('Integración desconocida'); return mods[name]; };

  return {
    start() { if (allowed()) { mods.obs.start(); mods.discord.start(); } },
    // Al cambiar el permiso en el panel: conectar o soltar todo.
    policyChanged() { syncWants(); if (allowed()) this.start(); else { mods.obs.stop(); mods.discord.stop(); } publish(); },
    snapshot,
    want(session, w) {
      if (w) wants.set(session, { ha: Array.isArray(w.ha) ? w.ha.filter((e) => /^[a-z_]{1,40}\.[a-z0-9_]{1,100}$/.test(e)).slice(0, 100) : [], twitch: w.twitch === true, calendar: w.calendar === true });
      else wants.delete(session);
      syncWants();
      // Quien llega recibe una copia aparte: el siguiente dato se manda aunque sea igual al último.
      sent = '';
    },
    run: (action, vars) => need(action.type).run(action, vars),
    async condition(what, value) {
      const v = what === 'ha' ? await mods.ha.isOn(value) : mods.obs.condition(what);
      if (typeof v !== 'boolean') throw new ActionError('No se pudo saber el estado de la condición');
      return v;
    },
    async options(kind) {
      if (!allowed()) throw new Error('Esta computadora no permite integraciones');
      if (kind === 'http') return mods.http.options();
      if (kind === 'ha' || kind === 'sensor') return mods.ha.options(kind);
      if (kind === 'scene' || kind === 'mute') return mods.obs.options(kind);
      throw new Error('Lista desconocida');
    },
    adminState: () => Object.fromEntries(Object.entries(mods).map(([k, m]) => [k, m.adminState()])),
    async admin(name, op, body) {
      const m = need(name);
      const call = {
        'http/add': () => m.addCredential(body), 'http/remove': () => m.removeCredential(String(body.name)),
        'calendar/add': () => m.add(body), 'calendar/remove': () => m.removeOne(String(body.id)),
        'ha/save': () => m.configure(body), 'obs/save': () => m.configure(body),
        'twitch/connect': () => m.connect(body), 'discord/connect': () => m.connect(body),
        'ha/remove': () => m.remove(), 'obs/remove': () => m.remove(), 'twitch/remove': () => m.remove(), 'discord/remove': () => m.remove(),
      }[`${name}/${op}`];
      if (!call) throw new Error('Operación desconocida');
      const r = await call();
      publish();
      return r;
    },
    close() { closed = true; for (const m of Object.values(mods)) m.close?.(); },
  };
}
