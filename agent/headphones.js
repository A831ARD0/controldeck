// Audífonos Bluetooth de esta computadora: lista de los emparejados, conectar y soltar. Mientras
// alguna tablet tenga una tecla de audífonos se revisa cada pocos segundos cuáles están conectados.

import { ActionError, isBluetoothId } from '../shared/actions.js';

const GAP_MS = 5000;

export function createHeadphones({ driver, hub, store, gapMs = GAP_MS }) {
  const watchers = new Set();
  let timer = null;
  let closed = false;
  let sent = '';
  let last = null;
  let reads = 0;
  let busy = false;
  const allowed = () => store.getPolicy().allow.media;

  async function read() {
    if (!driver.headphones) throw new ActionError('Por ahora los audífonos solo se pueden pasar a una Mac');
    if (!allowed()) throw new ActionError('Esta computadora no permite acciones de multimedia. Actívalas en la configuración del agente.');
    const n = ++reads;
    const list = (await driver.headphones()).filter((d) => isBluetoothId(d.id)).slice(0, 40)
      .map((d) => ({ id: d.id, name: String(d.name || 'Audífonos').slice(0, 60), connected: d.connected === true }));
    if (n === reads) publish(list);
    return list;
  }
  function publish(list) {
    last = list;
    const json = JSON.stringify(list);
    if (closed || json === sent) return;
    sent = json;
    hub.broadcast({ k: 'phones', list });
  }
  const refresh = () => read().catch(() => {});

  return {
    list: read,
    want(session, on) {
      if (on) watchers.add(session); else watchers.delete(session);
      const run = !closed && watchers.size > 0 && Boolean(driver.headphones);
      if (run && !timer) { timer = setInterval(() => { if (!busy) refresh(); }, gapMs); timer.unref?.(); refresh(); }
      else if (run && on && last) session.send({ k: 'phones', list: last });
      if (!run && timer) { clearInterval(timer); timer = null; last = null; sent = ''; }
    },
    async toggle(id) {
      if (!driver.toggleHeadphones) throw new ActionError('Por ahora los audífonos solo se pueden pasar a una Mac');
      if (busy) throw new ActionError('Los audífonos todavía se están conectando; espera un momento');
      busy = true;
      try { await driver.toggleHeadphones(id); } finally { busy = false; if (watchers.size && !closed) refresh(); }
    },
    close() { closed = true; clearInterval(timer); timer = null; },
  };
}
