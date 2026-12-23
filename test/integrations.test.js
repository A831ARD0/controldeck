// Integraciones con servicios simulados, secuencias con condiciones, MCP y modo sencillo.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { registerHooks } from 'node:module';
import http from 'node:http';
import { PassThrough } from 'node:stream';
import nacl from 'tweetnacl';
import { WebSocketServer } from 'ws';
import { createProtocol } from '../shared/protocol.js';
import { validateAction, validateAutomations } from '../shared/actions.js';
import { openStore } from '../agent/store.js';
import { createExecutor } from '../agent/executor.js';
import { createMockDriver } from '../agent/drivers/mock.js';
import { createIntegrations } from '../agent/integrations/index.js';
import { parseEvents } from '../agent/integrations/calendar.js';
import { obsAuth } from '../agent/integrations/obs.js';
import { frame } from '../agent/integrations/discord.js';
import { serviceFor } from '../agent/integrations/homeassistant.js';
import { createMcp, runMcpBridge, MCP_TOOLS } from '../agent/mcp.js';
import { buildSimple, OUT } from '../scripts/build-simple.mjs';

// Los módulos de la tablet usan rutas del navegador (/shared/…): se resuelven a los archivos.
registerHooks({ resolve: (spec, ctx, next) => next(spec.startsWith('/shared/') ? new URL(`..${spec}`, import.meta.url).href : spec, ctx) });
const { keyState, statValue, upcoming } = await import('../web/integrations.js');

const proto = createProtocol(nacl);
const until = async (fn, ms = 3000) => { const t = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('no llegó a tiempo'); await new Promise((r) => setTimeout(r, 10)); } };
const reply = (status, body, headers = {}) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers });

function setup(t, extra = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-int-'));
  const store = openStore({ home, proto });
  const sent = [];
  const hub = { broadcast: (p) => sent.push(p) };
  const integ = createIntegrations({ store, hub, ...extra });
  const driver = createMockDriver({ os: 'mac' });
  const executor = createExecutor({ driver, store, integrations: integ });
  t.after(() => { integ.close(); fs.rmSync(home, { recursive: true, force: true }); });
  return { home, store, sent, hub, integ, driver, executor, run: (action) => executor.run({ action, device: { id: 'd', name: 'T' } }) };
}

test('validación: lo peligroso o incompleto no se acepta', () => {
  for (const bad of [
    { type: 'http', url: 'file:///etc/passwd' }, { type: 'http', url: 'https://u:p@x.com' }, { type: 'http', method: 'TRACE', url: 'https://x.com' }, { type: 'http', method: 'GET', url: 'https://x.com', body: 'x' },
    { type: 'ha', entity: 'lock.puerta' }, { type: 'ha', entity: 'alarm_control_panel.casa' }, { type: 'ha', entity: 'light.x/../../y' },
    { type: 'obs', op: 'scene' }, { type: 'obs', op: 'x' }, { type: 'twitch', op: 'chat' }, { type: 'twitch', op: 'ad', seconds: 7 }, { type: 'discord', op: 'x' },
    { type: 'if', what: 'app', value: 'x' }, { type: 'stat', metric: 'ha' },
  ]) assert.throws(() => validateAction(bad), undefined, JSON.stringify(bad));
  assert.equal(validateAction({ type: 'ha', entity: 'scene.cine', op: 'off' }).op, 'on');
  assert.equal(serviceFor('cover.garaje', 'on'), 'open_cover');
  assert.equal(serviceFor('button.timbre', 'on'), 'press');
});

const key = (keys) => ({ type: 'hotkey', keys });
test('secuencias: la estructura de condiciones se revisa', () => {
  const multi = (...steps) => () => validateAction({ type: 'multi', steps });
  const IF = { type: 'if', what: 'app', value: 'Excel' };
  assert.throws(multi(IF, IF, key('a')), /anterior/);
  assert.throws(multi({ type: 'else' }, key('a')), /Si no/);
  assert.throws(multi(IF, key('a'), { type: 'else' }, { type: 'else' }), /Si no/);
  assert.throws(multi(key('a'), { type: 'end' }), /sobra/);
  assert.throws(multi(IF, { type: 'end' }), /ninguna acción/);
  multi(IF, key('a'), { type: 'else' }, key('b'), { type: 'end' }, key('c'))();
  assert.throws(() => validateAutomations([{ id: 'a', when: { type: 'app', app: 'x' }, action: { type: 'multi', steps: [{ type: 'ask', text: '?' }, key('a')] } }]), /preguntas/);
});

test('secuencias: condiciones, si no, y preguntas', async (t) => {
  const { run, driver } = setup(t);
  const done = [];
  driver.hotkey = async (c) => { done.push(c.key); };
  driver.text = async (x) => { done.push(x); };
  driver.open = async (x) => { done.push(x.value); };
  driver.listWindows = undefined;
  driver.frontmostApp = async () => 'Microsoft Excel';
  const seq = (cond, ...rest) => run({ type: 'multi', steps: [cond, key('a'), { type: 'else' }, key('b'), { type: 'end' }, key('c'), ...rest] });
  await seq({ type: 'if', what: 'app', value: 'excel' });
  await seq({ type: 'if', what: 'app', value: 'excel', not: true });
  assert.deepEqual(done.splice(0), ['a', 'c', 'b', 'c']);
  driver.setAudio({ micMuted: true });
  await seq({ type: 'if', what: 'mic' });
  assert.deepEqual(done.splice(0), ['a', 'c']);
  // Si no se sabe, no se ejecuta nada de lo que sigue.
  driver.frontmostApp = async () => '';
  assert.match((await seq({ type: 'if', what: 'app', value: 'excel' })).error, /condición/);
  assert.match((await seq({ type: 'if', what: 'stream' })).error, /OBS no está configurado/);
  assert.deepEqual(done, []);
  const ask = (answer, kind = 'text') => ({ type: 'ask', kind, text: '¿Qué?', ...(answer === undefined ? {} : { answer }) });
  const steps = (q) => ({ type: 'multi', steps: [q, { type: 'open', target: 'https://x.com/?q={respuesta}' }, { type: 'text', text: '<{respuesta}>' }] });
  assert.match((await run(steps(ask()))).error, /pregunta/);
  assert.match((await run(steps(ask(false, 'confirm')))).error, /pregunta/);
  assert.equal((await run(steps(ask('a&b $& c')))).ok, true);
  assert.deepEqual(done, ['https://x.com/?q=a%26b%20$%26%20c'.replace('$', '%24'), '<a&b $& c>']);
});

test('HTTP: la credencial solo va a su sitio, y no se siguen redirecciones', async (t) => {
  const calls = [];
  let res = () => reply(200, {});
  const { integ, run, store, executor } = setup(t, { fetchImpl: async (u, o) => { calls.push([u, o]); return res(); } });
  await integ.admin('http', 'add', { name: 'n8n', url: 'https://n8n.mio.com/x', value: 'Bearer secreto' });
  assert.equal((await run({ type: 'http', method: 'POST', url: 'https://n8n.mio.com/hook', body: '{"a":1}', auth: 'n8n' })).ok, true);
  assert.equal(calls[0][1].headers.Authorization, 'Bearer secreto');
  assert.equal(calls[0][1].headers['Content-Type'], 'application/json');
  assert.equal(calls[0][1].redirect, 'manual');
  assert.match((await run({ type: 'http', url: 'https://otro.com/', auth: 'n8n' })).error, /solo se puede usar/);
  assert.match((await run({ type: 'http', url: 'https://n8n.mio.com.otro.com/', auth: 'n8n' })).error, /solo se puede usar/);
  assert.equal(calls.length, 1);
  // Lo contestado no rompe el JSON.
  await run({ type: 'multi', steps: [{ type: 'ask', kind: 'text', text: '?', answer: 'di "hola"' }, { type: 'http', method: 'POST', url: 'https://x.com/', body: '{"t":"{respuesta}"}' }] });
  assert.deepEqual(JSON.parse(calls[1][1].body), { t: 'di "hola"' });
  res = () => reply(302, {}, { Location: 'https://malo.com' });
  assert.match((await run({ type: 'http', url: 'https://x.com/' })).error, /redirige/);
  res = () => reply(500, { secreto: 1 });
  assert.match((await run({ type: 'http', url: 'https://x.com/' })).error, /error 500$/);
  assert.ok(!JSON.stringify([integ.adminState(), await integ.options('http'), executor.getLog()]).includes('secreto'));
  store.savePolicy({ allow: { http: false } });
  assert.match((await run({ type: 'http', url: 'https://x.com/' })).error, /no permite/);
  assert.equal(fs.statSync(path.join(store.home, 'integrations.json')).mode & 0o777, 0o600);
});

test('Home Assistant: estado real, acción y token fuera de la tablet', async (t) => {
  let on = false;
  const calls = [];
  const { integ, run, sent } = setup(t, { options: { ha: { pollMs: 50 } }, fetchImpl: async (u, o) => {
    calls.push(`${o.method} ${new URL(u).pathname}`);
    if (o.headers.Authorization !== 'Bearer token-de-prueba') return reply(401, {});
    if (u.endsWith('/api/')) return reply(200, {});
    if (u.endsWith('/api/states')) return reply(200, [{ entity_id: 'light.sala', attributes: { friendly_name: 'Sala' } }, { entity_id: 'lock.puerta' }, { entity_id: 'sensor.t' }]);
    if (u.endsWith('/light.sala')) return reply(200, { entity_id: 'light.sala', state: on ? 'on' : 'off', attributes: {} });
    if (o.method === 'POST') { on = !on; return reply(200, []); }
    return reply(404, {});
  } });
  await assert.rejects(integ.admin('ha', 'save', { url: 'http://ha.local:8123', token: 'token-equivocado' }), /rechazó/);
  assert.equal(integ.adminState().ha.configured, false);
  await integ.admin('ha', 'save', { url: 'http://ha.local:8123/', token: 'token-de-prueba' });
  // Cambiar de dirección no puede mandar el token guardado a otro servidor.
  await assert.rejects(integ.admin('ha', 'save', { url: 'http://otro:8123' }), /token/);
  assert.deepEqual((await integ.options('ha')).map((o) => o.id), ['light.sala']);
  assert.equal((await integ.options('sensor')).length, 3);
  const tab = {};
  integ.want(tab, { ha: ['light.sala', '../x'] });
  await until(() => sent.at(-1)?.data.ha['light.sala']?.on === false);
  assert.equal((await run({ type: 'ha', entity: 'light.sala' })).ok, true);
  assert.ok(calls.includes('POST /api/services/light/toggle'));
  await until(() => sent.at(-1).data.ha['light.sala'].on === true);
  assert.equal(keyState({ type: 'ha', entity: 'light.sala' }, sent.at(-1).data.ha).text, 'Encendido');
  assert.ok(!JSON.stringify([sent, integ.adminState()]).includes('token-de-prueba'));
  integ.want(tab, null);
  await new Promise((r) => setTimeout(r, 80));
  const n = calls.length;
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(calls.length, n, 'sin tablets no consulta');
  // Si la tablet vuelve y nada cambió, igual recibe el estado.
  const before = sent.length;
  integ.want(tab, { ha: ['light.sala'] });
  await until(() => sent.length > before && sent.at(-1).data.ha['light.sala']?.on === true);
});

test('OBS: autenticación, estado, eventos y reconexión', async (t) => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  t.after(() => { for (const c of wss.clients) c.terminate(); wss.close(); });
  await new Promise((r) => wss.once('listening', r));
  const auth = { salt: 's4l', challenge: 'ch4' };
  const got = [];
  const ev = (eventType, eventData) => { for (const c of wss.clients) c.send(JSON.stringify({ op: 5, d: { eventType, eventData } })); };
  wss.on('connection', (c) => {
    c.send(JSON.stringify({ op: 0, d: { rpcVersion: 1, authentication: auth } }));
    c.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.op === 1) return m.d.authentication === obsAuth('clave', auth) ? c.send(JSON.stringify({ op: 2, d: {} })) : c.close(4009);
      const { requestType, requestId, requestData } = m.d;
      got.push([requestType, requestData]);
      const data = { GetSceneList: { currentProgramSceneName: 'Inicio', scenes: [{ sceneName: 'Juego' }, { sceneName: 'Inicio' }] }, GetStreamStatus: { outputActive: false }, GetRecordStatus: { outputActive: true, outputPaused: false }, GetInputList: { inputs: [{ inputName: 'Mic' }, { inputName: 'Imagen' }] }, GetInputMute: requestData?.inputName === 'Mic' ? { inputMuted: false } : null }[requestType];
      const ok = data !== null && requestType !== 'GetVirtualCamStatus';
      c.send(JSON.stringify({ op: 7, d: { requestId, requestStatus: { result: ok, code: ok ? 100 : 604, comment: ok ? undefined : 'no' }, responseData: data ?? undefined } }));
      return undefined;
    });
  });
  const { integ, run, store } = setup(t, { options: { obs: { retryMs: 40 } } });
  const url = `ws://127.0.0.1:${wss.address().port}`;
  const data = () => integ.snapshot().data.obs;
  await integ.admin('obs', 'save', { url, password: 'mala' });
  await until(() => /contraseña/.test(integ.adminState().obs.error ?? ''));
  await integ.admin('obs', 'save', { url, password: 'clave' });
  await until(() => data().ready);
  assert.deepEqual([data().scene, data().recording, data().streaming, data().mutes], ['Inicio', true, false, { Mic: false }]);
  // Guardar permisos no abre otra conexión; quitar el permiso la suelta.
  integ.policyChanged();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(wss.clients.size, 1);
  store.savePolicy({ allow: { integrations: false } });
  integ.policyChanged();
  await until(() => wss.clients.size === 0);
  store.savePolicy({ allow: { integrations: true } });
  integ.policyChanged();
  await until(() => data().ready);
  assert.deepEqual((await integ.options('scene')).map((o) => o.id), ['Inicio', 'Juego']);
  assert.equal((await run({ type: 'obs', op: 'scene', name: 'Juego' })).ok, true);
  assert.deepEqual(got.at(-1), ['SetCurrentProgramScene', { sceneName: 'Juego' }]);
  ev('CurrentProgramSceneChanged', { sceneName: 'Juego' });
  ev('RecordStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_PAUSED' });
  ev('InputMuteStateChanged', { inputName: 'Mic', inputMuted: true });
  await until(() => data().mutes?.Mic === true);
  assert.deepEqual([keyState({ type: 'obs', op: 'scene', name: 'Juego' }, data()).on, keyState({ type: 'obs', op: 'record' }, data()).text], [true, 'En pausa']);
  for (const c of wss.clients) c.terminate();
  await until(() => !data().ready);
  assert.equal(keyState({ type: 'obs', op: 'stream' }, data()).on, null);
  await until(() => data().ready);
});

test('Twitch: conexión por código, renovación única y mensajes de error', async (t) => {
  let approved = false;
  let valid = 'a1';
  let refreshes = 0;
  const calls = [];
  const { integ, run, store } = setup(t, { fetchImpl: async (u, o = {}) => {
    const url = new URL(u);
    if (url.pathname.endsWith('/device')) return reply(200, { device_code: 'd', user_code: 'ABCD', verification_uri: 'https://www.twitch.tv/activate?x=1', interval: 1, expires_in: 60 });
    if (url.pathname.endsWith('/token')) {
      if (o.body.get('grant_type') === 'refresh_token') { refreshes += 1; valid = 'a2'; return o.body.get('refresh_token') === 'r1' ? reply(200, { access_token: 'a2', refresh_token: 'r2', expires_in: 9999 }) : reply(400, {}); }
      return approved ? reply(200, { access_token: 'a1', refresh_token: 'r1', expires_in: 9999 }) : reply(400, { message: 'authorization_pending' });
    }
    calls.push([o.method ?? 'GET', url.pathname, o.body ? JSON.parse(o.body) : null]);
    if (o.headers.Authorization !== `Bearer ${valid}`) return reply(401, {});
    if (url.pathname.endsWith('/users')) return reply(200, { data: [{ id: '7', login: 'yo' }] });
    if (url.pathname.endsWith('/streams')) return reply(200, { data: [{ viewer_count: 12 }] });
    if (url.pathname.endsWith('/clips')) return reply(404, {});
    return reply(200, { data: [{ is_sent: true }] });
  } });
  assert.match((await run({ type: 'twitch', op: 'clip' })).error, /no está conectado/);
  const r = await integ.admin('twitch', 'connect', { clientId: 'abcdefghij12345' });
  assert.equal(r.userCode, 'ABCD');
  approved = true;
  await until(() => integ.adminState().twitch.configured, 4000);
  integ.want({}, { twitch: true });
  await until(() => integ.snapshot().data.twitch?.viewers === 12);
  assert.equal(statValue({ metric: 'twitch' }, integ.snapshot().data.twitch), '12');
  valid = 'vencido';
  const both = await Promise.all([run({ type: 'twitch', op: 'chat', text: 'hola' }), run({ type: 'twitch', op: 'marker' })]);
  assert.deepEqual(both.map((x) => x.ok), [true, true]);
  assert.equal(refreshes, 1, 'el token de renovación solo sirve una vez');
  assert.equal(store.getIntegration('twitch').refresh, 'r2');
  assert.deepEqual(calls.find((c) => c[1].endsWith('/messages'))[2], { broadcaster_id: '7', sender_id: '7', message: 'hola' });
  assert.match((await run({ type: 'twitch', op: 'clip' })).error, /en vivo/);
});

test('Discord: permiso, silencio real y conexión que no se suelta', { skip: process.platform === 'win32' }, async (t) => {
  const dir = fs.mkdtempSync('/tmp/cdd-');
  const file = path.join(dir, 'discord-ipc-0');
  const voice = { mute: false, deaf: false };
  const conns = new Set();
  const server = net.createServer((s) => {
    conns.add(s);
    s.on('error', () => {});
    s.on('close', () => conns.delete(s));
    let buf = Buffer.alloc(0);
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 8 && buf.length >= 8 + buf.readUInt32LE(4)) {
        const op = buf.readUInt32LE(0);
        const m = JSON.parse(buf.subarray(8, 8 + buf.readUInt32LE(4)));
        buf = buf.subarray(8 + buf.readUInt32LE(4));
        if (op === 0) { s.write(frame(1, { cmd: 'DISPATCH', evt: 'READY', data: {} })); continue; }
        if (m.cmd === 'SET_VOICE_SETTINGS') Object.assign(voice, m.args);
        const bad = m.cmd === 'AUTHENTICATE' && m.args.access_token !== 'acc';
        const out = frame(1, { cmd: m.cmd, nonce: m.nonce, evt: bad ? 'ERROR' : null, data: bad ? { message: 'no' } : { AUTHORIZE: { code: 'C' }, GET_VOICE_SETTINGS: voice, SET_VOICE_SETTINGS: voice }[m.cmd] ?? {} });
        s.write(out.subarray(0, 5)); s.write(out.subarray(5)); // en dos partes
      }
    });
  });
  await new Promise((r) => server.listen(file, r));
  t.after(() => { for (const s of conns) s.destroy(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { integ, run } = setup(t, { options: { discord: { paths: [path.join(dir, 'no'), file], retryMs: 40 } }, fetchImpl: async (u, o) => { assert.equal(o.body.get('code'), 'C'); return reply(200, { access_token: 'acc', refresh_token: 'r', expires_in: 9999 }); } });
  await integ.admin('discord', 'connect', { clientId: '123456789012345678', clientSecret: 'secreto-de-app' });
  const data = () => integ.snapshot().data.discord;
  assert.deepEqual(data(), { ready: true, mute: false, deaf: false });
  assert.equal((await run({ type: 'discord', op: 'mute' })).ok, true);
  assert.equal(data().mute, true);
  assert.equal(conns.size, 1, 'sigue conectado: si se suelta, Discord abre el micrófono');
  // Cambio hecho en Discord, con un aviso que no trae "mute".
  voice.mute = false;
  for (const s of conns) s.write(frame(1, { cmd: 'DISPATCH', evt: 'VOICE_SETTINGS_UPDATE', data: {} }));
  await until(() => data().mute === false);
  for (const s of conns) s.destroy();
  await until(() => !data().ready);
  await until(() => data().ready);
});

const ICS = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:x
BEGIN:VTIMEZONE
TZID:Zona rara
BEGIN:STANDARD
DTSTART:19700101T000000
TZOFFSETFROM:-0600
TZOFFSETTO:-0600
END:STANDARD
END:VTIMEZONE
BEGIN:VEVENT
UID:1
DTSTART;TZID=Zona rara:20200106T090000
DTEND;TZID=Zona rara:20200106T093000
RRULE:FREQ=WEEKLY;BYDAY=MO,WE
EXDATE;TZID=Zona rara:20261228T090000
SUMMARY:Junta semanal
DESCRIPTION:Entra: https://meet.google.com/abc-defg-hij gracias
END:VEVENT
BEGIN:VEVENT
UID:1
RECURRENCE-ID;TZID=Zona rara:20261223T090000
DTSTART;TZID=Zona rara:20261223T110000
DTEND;TZID=Zona rara:20261223T113000
SUMMARY:Junta movida
LOCATION:https://evil.com/?u=https://meet.google.com.evil.com/x
END:VEVENT
BEGIN:VEVENT
UID:2
DTSTART;VALUE=DATE:20261225
DTEND;VALUE=DATE:20261226
SUMMARY:Navidad
END:VEVENT
BEGIN:VEVENT
UID:3
DTSTART:20261224T150000Z
DTEND:20261224T160000Z
STATUS:CANCELLED
SUMMARY:Cancelada
END:VEVENT
END:VCALENDAR`.replace(/\n/g, '\r\n');

test('calendario: repeticiones, excepciones, zona horaria y enlaces', async (t) => {
  const from = new Date('2026-12-22T12:00:00Z');
  const list = parseEvents(ICS, from, new Date('2026-12-31T12:00:00Z'));
  assert.deepEqual(list.map((e) => e.title), ['Junta movida', 'Navidad', 'Junta semanal']);
  assert.equal(list[0].start, '2026-12-23T17:00:00.000Z');
  assert.equal(list[0].link, undefined, 'un dominio parecido no cuenta como reunión');
  assert.equal(list[1].allDay, true);
  assert.equal(list[2].start, '2026-12-30T15:00:00.000Z');
  assert.equal(list[2].link, 'https://meet.google.com/abc-defg-hij');
  assert.equal(upcoming(list, new Date('2026-12-26T12:00:00Z').getTime()).length, 1);

  const { integ } = setup(t, { options: { calendar: { now: () => from.getTime() } }, fetchImpl: async (u) => new Response(u.includes('malo') ? '<html>' : ICS) });
  await assert.rejects(integ.admin('calendar', 'add', { url: 'https://x.com/malo' }), /\.ics/);
  await assert.rejects(integ.admin('calendar', 'add', { url: 'http://x.com/a.ics' }), /https/);
  await integ.admin('calendar', 'add', { name: 'Trabajo', url: 'webcal://x.com/secreto/basic.ics' });
  assert.equal(integ.snapshot().data.calendar[0].cal, 'Trabajo');
  assert.ok(!JSON.stringify([integ.adminState(), integ.snapshot()]).includes('secreto'));
});

test('MCP: apagado de fábrica, edita, y ejecutar es aparte', async (t) => {
  const { store, hub, sent, integ, executor, driver } = setup(t);
  const mcp = createMcp({ store, hub, executor, integrations: integ, activity: { current: () => null }, os: 'mac' });
  assert.match((await mcp.call('listar_botones', {})).error, /apagado/);
  store.savePolicy({ allow: { mcp: true } });
  const added = await mcp.call('agregar_boton', { label: 'Hola', action: { type: 'text', text: 'hola' } });
  assert.ok(added.ok, added.error);
  assert.equal(sent.at(-1).k, 'deck');
  assert.match((await mcp.call('ejecutar_boton', { id: added.result.id })).error, /apagado/);
  store.savePolicy({ allow: { mcpRun: true, script: true } });
  const typed = [];
  driver.text = async (x) => { typed.push(x); };
  assert.ok((await mcp.call('ejecutar_boton', { id: added.result.id })).ok);
  assert.deepEqual(typed, ['hola']);
  assert.match((await mcp.call('agregar_boton', { label: 'x', action: { type: 'power', cmd: 'shutdown' } })).error, /tablet/);
  assert.match((await mcp.call('editar_boton', { id: added.result.id, action: { type: 'multi', steps: [{ type: 'script', name: 'x' }] } })).error, /tablet/);
  assert.ok((await mcp.call('eliminar_boton', { id: added.result.id })).ok);
  assert.equal((await mcp.call('constructor', {})).ok, false);
});

test('MCP: el puente habla JSON-RPC y avisa si ControlDeck está cerrado', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-mcp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const panelFile = path.join(dir, 'panel-url');
  const seen = [];
  const server = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { seen.push([req.headers['x-admin-token'], JSON.parse(b)]); res.end(JSON.stringify({ ok: true, result: { a: 1 } })); }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const talk = async (...msgs) => {
    const input = new PassThrough();
    const output = new PassThrough();
    let out = '';
    output.on('data', (c) => { out += c; });
    for (const m of msgs) input.write(`${typeof m === 'string' ? m : JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
    input.end();
    await runMcpBridge({ panelFile, version: '1', input, output });
    return out.trim().split('\n').map((l) => JSON.parse(l));
  };
  const call = { id: 3, method: 'tools/call', params: { name: 'ver_estado', arguments: {} } };
  assert.match((await talk(call))[0].result.content[0].text, /no está abierto/);
  fs.writeFileSync(panelFile, `http://127.0.0.1:${server.address().port}/#t=tok`);
  const r = await talk({ id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, { method: 'notifications/initialized' }, { id: 2, method: 'tools/list' }, call, { id: 4, method: 'x' }, 'basura');
  const by = (id) => r.find((m) => m.id === id);
  assert.equal(by(1).result.protocolVersion, '2025-03-26');
  assert.equal(by(2).result.tools.length, MCP_TOOLS.length);
  assert.equal(by(3).result.content[0].text, '{"a":1}');
  assert.equal(by(4).error.code, -32601);
  assert.equal(by(null).error.code, -32700);
  assert.deepEqual(seen, [['tok', { tool: 'ver_estado', args: {} }]]);
});

test('modo sencillo: el archivo compilado está al día', async () => {
  assert.equal(fs.readFileSync(OUT, 'utf8'), await buildSimple(), 'Ejecuta "npm run build:simple"');
});
