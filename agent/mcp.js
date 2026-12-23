// Servidor MCP: deja que un asistente de IA (Claude y otros) vea y edite los botones y, si se
// permite aparte, los ejecute. Está apagado hasta que se active en el panel.
//
// Son dos piezas: createMcp corre dentro del agente; runMcpBridge es el programa que abre el
// asistente (controldeck --mcp) y solo pasa los mensajes al agente por 127.0.0.1.

import fs from 'node:fs';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { validateDeck, actionTypes, isDangerous, TABLET_ACTIONS } from '../shared/actions.js';

const S = (description) => ({ type: 'string', description });
const ACTION_HELP = `Acción del botón, como objeto. Tipos:
{"type":"hotkey","keys":"mod+shift+s"} (mod = Cmd en Mac y Ctrl en Windows; opcionales "mac" y "win")
{"type":"text","text":"..."} · {"type":"open","target":"https://... o nombre de app"}
{"type":"media","cmd":"playpause|next|prev|volup|voldown|mute|micmute"} · {"type":"window","op":"left|right|top|bottom|center|maximize|minimize"}
{"type":"volume"} · {"type":"stat","metric":"cpu|ram|battery|app|clock|music|calendar|twitch"} · {"type":"stat","metric":"ha","entity":"sensor.x"}
{"type":"http","method":"POST","url":"https://...","body":"..."} · {"type":"ha","entity":"light.sala","op":"toggle|on|off"}
{"type":"obs","op":"scene|mute","name":"..."} · {"type":"obs","op":"stream|record|pause|replay|vcam"}
{"type":"twitch","op":"clip|marker|chat|title|ad","text":"..."} · {"type":"discord","op":"mute|deafen"}
{"type":"multi","steps":[acciones, {"type":"delay","ms":300}, {"type":"if","what":"app|mic|sound|music|stream|record|ha","value":"...","not":true}, {"type":"else"}, {"type":"end"}, {"type":"ask","kind":"confirm|text","text":"..."}]} ({respuesta} usa lo contestado)`;
const BUTTON_PROPS = {
  label: S('Nombre corto'), icon: S('Un emoji, o i:mic, i:music, i:home… para un ícono de trazo'), color: S('Color #rrggbb'),
  size: { type: 'string', enum: ['normal', 'wide', 'tall', 'large'] }, style: { type: 'string', enum: ['relief', 'solid'] },
  action: { type: 'object', description: ACTION_HELP },
};
const obj = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

export const MCP_TOOLS = [
  { name: 'listar_botones', description: 'Lista las páginas y los botones de ControlDeck con sus ids y acciones.', inputSchema: obj(), annotations: { readOnlyHint: true } },
  { name: 'ver_estado', description: 'Estado de esta computadora: app al frente, volumen, silencio, música y qué integraciones están configuradas.', inputSchema: obj(), annotations: { readOnlyHint: true } },
  { name: 'agregar_boton', description: 'Agrega un botón a una página. En la tablet se puede deshacer.', inputSchema: obj({ page: S('Id o nombre de la página; si falta, la primera'), ...BUTTON_PROPS }, ['label', 'action']) },
  { name: 'editar_boton', description: 'Cambia un botón. Solo se modifican los campos enviados.', inputSchema: obj({ id: S('Id del botón'), ...BUTTON_PROPS }, ['id']) },
  { name: 'eliminar_boton', description: 'Elimina un botón. En la tablet se puede deshacer.', inputSchema: obj({ id: S('Id del botón') }, ['id']), annotations: { destructiveHint: true } },
  { name: 'agregar_pagina', description: 'Agrega una página vacía.', inputSchema: obj({ name: S('Nombre de la página') }, ['name']) },
  { name: 'ejecutar_boton', description: 'Ejecuta en esta computadora un botón que ya existe. No sirve para energía ni scripts.', inputSchema: obj({ id: S('Id del botón') }, ['id']), annotations: { destructiveHint: true } },
];

export function createMcp({ store, executor, hub, activity, integrations, os }) {
  const newId = (p) => p + crypto.randomBytes(5).toString('hex');
  const find = (deck, id) => {
    for (const page of deck.pages) { const i = page.buttons.findIndex((b) => b.id === id); if (i >= 0) return { page, i, button: page.buttons[i] }; }
    throw new Error('No existe un botón con ese id. Usa listar_botones para ver los ids.');
  };
  function change(fn) {
    const deck = structuredClone(store.getDeck());
    const r = fn(deck);
    const saved = store.saveDeck(validateDeck(deck));
    hub.broadcast({ k: 'deck', deck: saved });
    return r;
  }
  function apply(button, a) {
    for (const k of ['label', 'icon', 'color', 'action']) if (a[k] !== undefined) button[k] = a[k];
    if (a.size !== undefined) button.size = a.size === 'normal' ? undefined : a.size;
    if (a.style !== undefined) button.style = a.style === 'relief' ? undefined : a.style;
    if (!String(button.label ?? '').trim()) throw new Error('El botón necesita un nombre');
    // Los scripts y la energía se agregan a mano, en la tablet.
    if (a.action !== undefined && isDangerous(validateDeck({ pages: [{ id: 'x', name: 'x', buttons: [button] }] }).pages[0].buttons[0].action)) throw new Error('Los botones de energía y de scripts solo se crean desde la tablet');
    return button;
  }

  const tools = {
    listar_botones: () => ({ pages: store.getDeck().pages.map((p) => ({ id: p.id, name: p.name, buttons: p.buttons.map(({ image, ...b }) => (image ? { ...b, image: true } : b)) })) }),
    ver_estado: () => {
      const s = activity.current() ?? {};
      return { computer: store.identity.name, os, app: s.app ?? null, volume: s.volume ?? null, muted: s.muted ?? null, micMuted: s.micMuted ?? null, music: s.music || null, integrations: integrations.snapshot().list };
    },
    agregar_boton: (a) => change((d) => {
      const page = a.page ? d.pages.find((p) => p.id === a.page || p.name.toLowerCase() === String(a.page).toLowerCase()) : d.pages[0];
      if (!page) throw new Error('No existe esa página');
      const b = apply({ id: newId('m'), color: '#3e63dd', target: 'focus' }, a);
      page.buttons.push(b);
      return { id: b.id, page: page.name };
    }),
    editar_boton: (a) => change((d) => { const { button } = find(d, a.id); apply(button, a); return { id: a.id }; }),
    eliminar_boton: (a) => change((d) => { const { page, i, button } = find(d, a.id); page.buttons.splice(i, 1); return { deleted: button.label }; }),
    agregar_pagina: (a) => change((d) => { const id = newId('p'); d.pages.push({ id, name: String(a.name ?? '').trim(), buttons: [] }); return { id }; }),
    ejecutar_boton: async (a) => {
      if (!store.getPolicy().allow.mcpRun) throw new Error('Ejecutar botones desde un asistente está apagado. Se activa en el panel de ControlDeck.');
      const { button } = find(store.getDeck(), a.id);
      const types = actionTypes(button.action);
      if (button.action.type === 'cycle' || types.some((t) => TABLET_ACTIONS.includes(t))) throw new Error('Ese botón solo funciona desde la tablet');
      if (isDangerous(button.action)) throw new Error('Los botones de energía y de scripts solo se ejecutan desde la tablet');
      if (button.target !== 'focus' && button.target !== 'all' && button.target !== store.identity.id) throw new Error('Ese botón es de otra computadora');
      const r = await executor.run({ action: button.action, device: { id: 'mcp', name: 'Asistente (MCP)' } });
      if (!r.ok) throw new Error(r.error);
      return { done: button.label };
    },
  };

  return {
    async call(name, args) {
      try {
        if (!store.getPolicy().allow.mcp) throw new Error('El acceso para asistentes (MCP) está apagado. Actívalo en el panel de ControlDeck.');
        if (!Object.hasOwn(tools, name)) throw new Error('Herramienta desconocida');
        return { ok: true, result: await tools[name](args && typeof args === 'object' ? args : {}) };
      } catch (err) { return { ok: false, error: String(err.message ?? err).slice(0, 400) }; }
    },
  };
}

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

// JSON-RPC por líneas en la entrada y salida estándar.
export async function runMcpBridge({ panelFile, version, input = process.stdin, output = process.stdout, fetchImpl = fetch }) {
  const send = (m) => output.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);

  async function call(tool, args) {
    // El enlace se lee cada vez: cambia cuando el agente se reinicia.
    const m = /^(http:\/\/127\.0\.0\.1:\d+)\/#t=([\w-]+)$/.exec((() => { try { return fs.readFileSync(panelFile, 'utf8').trim(); } catch { return ''; } })());
    const closed = { ok: false, error: 'ControlDeck no está abierto en esta computadora' };
    if (!m) return closed;
    try {
      const res = await fetchImpl(`${m[1]}/api/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Token': m[2] }, body: JSON.stringify({ tool, args }), signal: AbortSignal.timeout(60_000) });
      const j = await res.json();
      return typeof j.ok === 'boolean' ? j : { ok: false, error: j.error ?? `Error ${res.status}` };
    } catch { return closed; }
  }

  async function handle(msg) {
    const { id, method, params } = msg ?? {};
    if (id === undefined || id === null) return; // las notificaciones no llevan respuesta
    if (method === 'initialize') {
      return void send({ id, result: { protocolVersion: VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: 'controldeck', version },
        instructions: 'ControlDeck es un panel de botones en una tablet. Usa listar_botones antes de editar. Los cambios se ven al momento en la tablet y ahí se pueden deshacer.' } });
    }
    if (method === 'ping') return void send({ id, result: {} });
    if (method === 'tools/list') return void send({ id, result: { tools: MCP_TOOLS } });
    if (method === 'tools/call') {
      const r = await call(params?.name, params?.arguments);
      return void send({ id, result: { content: [{ type: 'text', text: r.ok ? JSON.stringify(r.result) : r.error }], ...(r.ok ? {} : { isError: true }) } });
    }
    send({ id, error: { code: -32601, message: 'Método no disponible' } });
  }

  const running = new Set();
  for await (const line of readline.createInterface({ input })) {
    if (!line.trim()) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { send({ id: null, error: { code: -32700, message: 'JSON inválido' } }); continue; }
    const job = handle(msg).finally(() => running.delete(job));
    running.add(job);
  }
  await Promise.all(running);
}
