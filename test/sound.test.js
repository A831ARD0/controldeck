// Audífonos a la Mac y "Escuchar aquí".

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import nacl from 'tweetnacl';
import WebSocket from 'ws';
import { createProtocol } from '../shared/protocol.js';
import { createAgentClient } from '../shared/client.js';
import { validateAction, validateAutomations, isBluetoothId } from '../shared/actions.js';
import { startAgent } from '../agent/index.js';
import { createMockDriver } from '../agent/drivers/mock.js';
import { createMacDriver, _scripts } from '../agent/drivers/mac.js';
import { createListen } from '../agent/listen.js';
import { packSound, unpackSound, newSoundState, createSmoother } from '../shared/sound.js';

const proto = createProtocol(nacl);
const ID = 'aa-bb-cc-00-11-22';
const until = async (fn) => { for (let i = 0; i < 400; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 5)); } throw new Error('no llegó a tiempo'); };

let agent, driver, home;
const clients = [];
before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'controldeck-test-'));
  driver = createMockDriver({ os: 'mac' });
  agent = await startAgent({ home, driver, port: 0, adminPort: 0, bind: '127.0.0.1', discovery: false, tailscale: false });
});
after(async () => { for (const c of clients) c.close(); await agent.close(); fs.rmSync(home, { recursive: true, force: true }); });

async function connect() {
  const kp = proto.boxKeyPair();
  agent.store.addDevice({ publicKey: proto.toB64(kp.publicKey), name: 'Prueba' });
  const got = [];
  const c = await new Promise((resolve, reject) => {
    const x = createAgentClient({ proto, WebSocketImpl: WebSocket, url: `ws://127.0.0.1:${agent.lanPort}/ws`, device: { pub: kp.publicKey, sec: kp.secretKey }, pinnedAgentPub: agent.store.identity.publicKey,
      onEvent: (e) => { if (e.type === 'message') got.push(e.payload); if (e.status === 'ready') resolve(x); if (e.status === 'error') reject(new Error(e.code)); } });
    x.connect();
  });
  clients.push(c);
  return { c, got, of: (k) => got.filter((p) => p.k === k) };
}

test('la acción solo acepta una dirección Bluetooth exacta', () => {
  assert.deepEqual(validateAction({ type: 'headphones', device: ID, name: 'AirPods', otro: 1 }), { type: 'headphones', device: ID, name: 'AirPods' });
  for (const bad of ['', 'AA-BB-CC-00-11-22', `${ID}; rm`, 'aa:bb:cc:00:11:22', `${ID}\n`, null]) assert.equal(isBluetoothId(bad), false);
  assert.throws(() => validateAction({ type: 'headphones', name: 'x' }), /Elige qué audífonos/);
  assert.throws(() => validateAction({ type: 'multi', steps: [{ type: 'headphones', device: ID, name: 'x' }] }), /secuencia/);
  assert.throws(() => validateAutomations([{ id: 'a', when: { type: 'app', app: 'Zoom' }, action: { type: 'listen' } }]), /tablet/);
});

test('escuchar aquí guarda solo sus dos opciones', () => {
  assert.deepEqual(validateAction({ type: 'listen' }), { type: 'listen' });
  assert.deepEqual(validateAction({ type: 'listen', background: true, mode: 'music', otro: 1 }), { type: 'listen', background: true, mode: 'music' });
  assert.deepEqual(validateAction({ type: 'listen', low: true }), { type: 'listen', mode: 'low' }, 'teclas guardadas con la 0.9.0');
  assert.deepEqual(validateAction({ type: 'listen', low: true, mode: 'normal' }), { type: 'listen' });
  assert.deepEqual(validateAction({ type: 'listen', background: 'si', mode: 'x' }), { type: 'listen' });
});

test('la tecla conecta, avisa el estado a la tablet y al volver a tocarla los suelta', async () => {
  const { c, of } = await connect();
  c.send({ k: 'state.want', phones: true });
  await until(() => of('phones').length === 1);
  assert.equal(of('phones')[0].list[0].connected, false);
  const action = { type: 'headphones', device: ID, name: 'Prueba' };
  assert.equal((await c.request({ k: 'action.run', action })).ok, true);
  await until(() => of('phones').at(-1).list[0].connected === true);
  assert.equal((await c.request({ k: 'action.run', action })).ok, true);
  await until(() => of('phones').at(-1).list[0].connected === false);
  assert.deepEqual(driver.calls.filter((x) => x.name === 'headphones').map((x) => x.arg), [ID, ID]);
  assert.equal((await c.request({ k: 'phones.list' })).list.length, 2);
  // Dos toques seguidos no se enciman, y el teclado no espera a los audífonos.
  const real = driver.toggleHeadphones;
  let release;
  driver.toggleHeadphones = () => new Promise((r) => { release = r; });
  const slow = c.request({ k: 'action.run', action });
  await until(() => release);
  assert.match((await c.request({ k: 'action.run', action })).error, /todavía se están conectando/);
  assert.equal((await c.request({ k: 'action.run', action: { type: 'hotkey', keys: 'mod+c' } })).ok, true);
  release();
  assert.equal((await slow).ok, true);
  driver.toggleHeadphones = real;
  agent.store.savePolicy({ allow: { media: false } });
  assert.match((await c.request({ k: 'action.run', action })).error, /multimedia/);
  assert.match((await c.request({ k: 'phones.list' })).error, /multimedia/);
  agent.store.savePolicy({ allow: { media: true } });
});

test('escuchar: el sonido llega solo a quien lo pidió y se apaga al irse', async () => {
  const a = await connect();
  const b = await connect();
  assert.equal((await a.c.request({ k: 'listen.start' })).ok, true);
  await until(() => a.of('audio').length >= 3);
  const p = a.of('audio')[0];
  assert.equal(p.r, 48000);
  assert.ok(Buffer.from(p.d, 'base64').length >= 3840);
  assert.equal(b.of('audio').length, 0);
  const stops = () => driver.calls.filter((x) => x.name === 'captureStop').length;
  a.c.send({ k: 'listen.stop' });
  await until(() => stops() === 1);
  await a.c.request({ k: 'listen.start' });
  a.c.close();
  await until(() => stops() === 2);
  agent.store.savePolicy({ allow: { listen: false } });
  assert.match((await b.c.request({ k: 'listen.start' })).error, /no permite escuchar/);
  agent.store.savePolicy({ allow: { listen: true } });
});

test('escuchar: en binario pesa la mitad, llega cifrado en orden y se mezcla con otros mensajes', async () => {
  const { c, of } = await connect();
  assert.equal((await c.request({ k: 'listen.start', bin: true })).ok, true);
  await until(() => of('audio').length >= 3);
  const now = (await c.request({ k: 'ping' })).now;
  await until(() => of('audio').length >= 6);
  const all = of('audio').map((p) => unpackSound(p.bytes));
  assert.deepEqual(all.slice(0, 6).map((p) => p.n), [1, 2, 3, 4, 5, 6]);
  assert.ok(all[0].rate === 48000 && Math.abs(all[0].at - now) < 5000);
  c.send({ k: 'listen.stop' });
  const k = nacl.randomBytes(32);
  const [tx, rx] = [0, 1].map(() => proto.createChannel({ sendKey: k, recvKey: k }));
  const f = tx.wrapBytes(new Uint8Array(3840));
  assert.ok(f.length < 3900);
  const bad = f.slice(); bad[40] ^= 1;
  assert.equal(rx.unwrapBytes(bad), null);
  assert.equal(rx.unwrapBytes(f).length, 3840);
  assert.equal(rx.unwrapBytes(f), null, 'repetido');
});

test('escuchar: el comprimido suena casi igual y cada trozo se entiende solo', () => {
  const pcm = Buffer.alloc(4096 * 4);
  for (let i = 0; i < 4096; i++) { pcm.writeInt16LE(Math.round(12000 * Math.sin(i / 12)), i * 4); pcm.writeInt16LE(Math.round(9000 * Math.sin(i / 7)), i * 4 + 2); }
  const state = newSoundState();
  let noise = 0, power = 0;
  for (let o = 0; o < 4; o++) {
    const part = pcm.subarray(o * 4096, (o + 1) * 4096);
    const packed = packSound({ n: o, at: 1, rate: 48000, pcm: part, state });
    assert.equal(packed.length, 24 + 8 + 1024);
    const u = unpackSound(packed);
    if (o) for (let i = 0; i < 1024; i++) { const x = part.readInt16LE(i * 4 + 2) / 32768; noise += (u.right[i] - x) ** 2; power += x * x; }
  }
  assert.ok(10 * Math.log10(power / noise) > 25);
  const plain = unpackSound(packSound({ n: 9, at: 1, rate: 44100, pcm: pcm.subarray(0, 400) }));
  assert.ok(plain.frames === 100 && plain.left[5] === pcm.readInt16LE(20) / 32768);
  for (const b of [new Uint8Array(3), new Uint8Array(40), new Uint8Array(24).fill(255)]) assert.equal(unpackSound(b), null);
});

test('escuchar: con la red lenta comprime, luego salta sonido y se recupera al confirmar', () => {
  let cap;
  const l = createListen({ store: { getPolicy: () => ({ allow: { listen: true } }) }, driver: { captureAudio: (h) => (cap = { ...h, stop() {} }) } });
  const got = [];
  const s = { buffered: 0, send() {}, sendBytes: (b) => got.push(b) };
  l.add(s, { bin: true });
  for (let i = 0; i < 60; i++) cap.onPacket(48000, Buffer.alloc(3840));
  assert.equal(got.length, 45, 'no se atora más de un segundo');
  assert.equal(got[0][0], 0); assert.equal(got[35][0], 0, 'un hueco corto no comprime'); assert.equal(got.at(-1)[0], 1);
  l.ack(s, 999); l.ack(s, 45);
  cap.onPacket(48000, Buffer.alloc(3840));
  assert.equal(got.length, 46);
  assert.equal(unpackSound(got.at(-1)).n, 46);
  l.close();
});

// Reproduce un tono con una red simulada y mide cortes, saltos bruscos y reserva.
function simulate({ mode, rate = 44100, outRate = 44100, seconds = 240, gap, drift = 1 }) {
  const s = createSmoother({ outRate, mode });
  const frames = 1024, long = frames / rate;
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let blocked = 0, nextGap = 0.5, end = 0, prev = 0, jump = 0, late = 0, aheadSum = 0, count = 0;
  for (let n = 1; n * long < seconds; n++) {
    const sent = n * long;
    if (sent > nextGap) { blocked = sent + gap(rnd); nextGap = blocked + 0.3 + rnd() * 1.5; }
    const now = Math.max(sent, blocked) * drift;
    const left = Float32Array.from({ length: frames }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * ((n - 1) * frames + i)) / rate));
    const before = s.cuts;
    const r = s.push({ n, rate, frames, left, right: left }, now);
    if (!r) continue;
    if (s.cuts === before && end) assert.ok(Math.abs(r.at - end) < 1e-6, 'sin huecos ni encimes');
    end = r.at + r.left.length / outRate;
    for (const x of r.left) { if (s.cuts === before) jump = Math.max(jump, Math.abs(x - prev)); prev = x; }
    if (sent > seconds / 2) { late += s.cuts - before; aheadSum += r.at - now; count++; }
  }
  return { cuts: s.cuts, late, jump, ahead: aheadSum / count };
}

test('escuchar: el sonido es continuo y se adapta a una red irregular', () => {
  const step = (2 * Math.PI * 440 * 0.5) / 44100;
  const calm = simulate({ gap: () => 0.02 });
  assert.equal(calm.cuts, 0);
  assert.ok(calm.ahead < 0.14, `la reserva que sobra se va: ${calm.ahead}`);
  assert.ok(calm.jump < step * 1.1, 'sin saltos bruscos');
  // Como el Wi-Fi medido en un iPhone: casi siempre 140 ms sin nada, a veces 300.
  const wifi = (rnd) => (rnd() < 0.8 ? 0.06 + rnd() * 0.08 : 0.15 + rnd() * 0.15);
  for (const mode of ['normal', 'low']) {
    const r = simulate({ mode, gap: wifi });
    assert.ok(r.late <= 3, `cortes en 2 minutos: ${r.late}`);
    assert.ok(r.ahead < 0.5 && r.jump < step * 3);
  }
  // Música: ni un corte aunque la red se atore casi un segundo.
  const music = simulate({ mode: 'music', gap: (rnd) => (rnd() < 0.9 ? 0.15 : 0.4 + rnd() * 0.5) });
  assert.equal(music.cuts, 0);
  assert.ok(music.ahead < 2 && music.jump < step * 1.1);
  // Relojes que no van exactamente igual y otra frecuencia de salida.
  for (const drift of [0.9997, 1.0003]) assert.ok(simulate({ drift, rate: 48000, gap: () => 0.02 }).cuts <= 1);
});

test('escuchar: sigue al cambiar de salida, avisa si falla y no acumula atraso', async () => {
  const caps = [];
  const l = createListen({ restartMs: 1, store: { getPolicy: () => ({ allow: { listen: true } }) }, driver: { captureAudio: (h) => { const cap = { ...h, stopped: false, stop() { cap.stopped = true; } }; caps.push(cap); return cap; } } });
  const make = (buffered) => { const got = []; return { got, buffered, send: (p) => got.push(p) }; };
  const ok = make(0), slow = make(1e6);
  l.add(ok); l.add(slow);
  assert.equal(caps.length, 1);
  caps[0].onPacket(48000, Buffer.alloc(2000));
  assert.equal(ok.got.length, 0, 'junta trozos de 20 ms');
  caps[0].onPacket(48000, Buffer.alloc(2000));
  assert.equal(ok.got.length, 1);
  assert.equal(slow.got.length, 0);
  caps[0].onClose({ changed: true });
  await until(() => caps.length === 2);
  caps[1].onClose({ changed: false, error: 'falló' });
  assert.deepEqual(ok.got.at(-1), { k: 'audio', end: true, error: 'falló' });
  assert.equal(l.active, false);
  // Sin permiso de macOS no llega nada: se avisa en vez de quedarse callado.
  const mute = createListen({ silentMs: 5, store: { getPolicy: () => ({ allow: { listen: true } }) }, driver: { captureAudio: () => ({ stop() {} }) } });
  const waiting = make(0);
  mute.add(waiting);
  await until(() => waiting.got.length === 1);
  assert.match(waiting.got[0].error, /permiso/);
  assert.equal(mute.active, false);
  assert.throws(() => createListen({ driver: {}, store: { getPolicy: () => ({ allow: { listen: true } }) } }).add(ok), /solo se puede escuchar el sonido de una Mac/);
});

test('Mac: la dirección viaja como argumento, el error llega limpio y se leen los paquetes partidos', async () => {
  const calls = [];
  const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  const d = createMacDriver({
    execFile: (cmd, args, opts, cb) => { calls.push([cmd, args]); cb(new Error('x'), '', 'execution error: Error: Error: No se pudieron conectar. Acércalos (-2700)\n'); },
    spawn: () => proc,
  });
  await assert.rejects(d.toggleHeadphones(ID), { message: 'No se pudieron conectar. Acércalos' });
  assert.deepEqual(calls[0], ['osascript', ['-l', 'JavaScript', '-e', _scripts.HEADPHONES_JXA, ID]]);
  assert.ok(!_scripts.HEADPHONES_JXA.includes('${'));

  const got = [];
  let end = null;
  const cap = d.captureAudio({ onPacket: (r, pcm) => got.push([r, pcm.length]), onClose: (r) => { end = r; } });
  const pkt = Buffer.alloc(20); pkt.writeUInt32LE(16, 0); pkt.writeDoubleLE(44100, 4);
  const two = Buffer.concat([pkt, pkt]);
  proc.stdout.write(two.subarray(0, 7)); proc.stdout.write(two.subarray(7, 30)); proc.stdout.write(two.subarray(30));
  await until(() => got.length === 2);
  assert.deepEqual(got, [[44100, 8], [44100, 8]]);
  cap.stop();
  assert.equal(proc.stdin.writableEnded, true);
  proc.emit('close', 75);
  assert.equal(end.changed, true);
});
