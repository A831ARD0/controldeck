// Tarjetas, tamaños, música con portada y clima.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateButton, validateAction } from '../shared/actions.js';
import { createWeather } from '../agent/weather.js';
import { locate, createHere } from '../web/place.js';
import { createArtwork, imageDataUrl } from '../agent/artwork.js';
import { createActivityMonitor } from '../agent/activity.js';
import { createMacDriver } from '../agent/drivers/mac.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
const place = { name: 'Oaxaca', lat: 17.0606, lon: -96.7253 };

test('tamaño y estilo: se guardan solo los conocidos', () => {
  const base = { id: 'a', label: 'x', action: { type: 'media', cmd: 'mute' } };
  const b = validateButton({ ...base, size: 'large', style: 'solid', icon: 'i:volume' });
  assert.deepEqual([b.size, b.style, b.icon], ['large', 'solid', 'i:volume']);
  const c = validateButton({ ...base, size: 'enorme', style: '<b>' });
  assert.ok(!('size' in c) && !('style' in c));
});

test('clima: la ubicación se redondea, se renueva sola y no se pide sin permiso', async () => {
  const geo = { getCurrentPosition: (ok) => ok({ coords: { latitude: 17.06542, longitude: -96.72365 } }) };
  const mine = { name: 'Mi ubicación', lat: 17.07, lon: -96.72, here: true };
  assert.deepEqual(await locate(geo, true), mine);
  assert.deepEqual(validateAction({ type: 'stat', metric: 'weather', place: mine }).place, mine);
  await assert.rejects(locate(geo, false), /https/);
  await assert.rejects(locate({ getCurrentPosition: (ok, no) => no({ code: 1 }) }, true), /permiso/);
  let on = false, t = 1, asked = 0;
  const here = createHere({ allowed: () => on, onChange() {}, now: () => t, find: async () => { asked++; return { ...mine, lat: 20 + asked }; } });
  assert.equal(here.resolve(mine), mine);
  assert.equal(asked, 0);
  on = true;
  here.resolve(mine); here.resolve(mine);
  await new Promise((r) => setImmediate(r));
  assert.equal(here.resolve(mine).lat, 21);
  t += 16 * 60_000;
  here.resolve(mine);
  await new Promise((r) => setImmediate(r));
  assert.equal(here.resolve(mine).lat, 22);
  assert.equal(here.resolve(place), place);
});

test('clima: exige ciudad y redondea las coordenadas', () => {
  assert.deepEqual(validateAction({ type: 'stat', metric: 'weather', place }).place, { name: 'Oaxaca', lat: 17.06, lon: -96.73 });
  for (const bad of [undefined, null, { name: 'x', lat: 91, lon: 0 }, { name: 'x', lat: '1', lon: 0 }, { name: '', lat: 1, lon: 1 }]) {
    assert.throws(() => validateAction({ type: 'stat', metric: 'weather', place: bad }));
  }
});

test('clima: una sola consulta para varias tablets y se renueva a los 15 minutos', async () => {
  const urls = [];
  let t = 0;
  let ok = true;
  const body = { current: { temperature_2m: 20.6, weather_code: 2, is_day: 0 }, daily: { time: ['2026-12-22', '2026-12-23'], weather_code: [2, 61], temperature_2m_min: [9.4, 8], temperature_2m_max: [24, null] } };
  const w = createWeather({ now: () => t, fetchImpl: async (u) => { urls.push(new URL(u)); return { ok, status: 503, json: async () => body }; } });
  const [a, b] = await Promise.all([w.get(17.0606, -96.7253), w.get(17.06, -96.73)]);
  assert.equal(a, b);
  assert.deepEqual(a, { temp: 21, code: 2, day: false, days: [{ date: '2026-12-22', code: 2, min: 9, max: 24 }, { date: '2026-12-23', code: 61, min: 8, max: null }] });
  assert.equal(urls.length, 1);
  assert.equal(urls[0].host, 'api.open-meteo.com');
  assert.equal(urls[0].searchParams.get('latitude'), '17.06');
  t = 16 * 60_000;
  ok = false;
  await assert.rejects(w.get(17.06, -96.73), /503/);
  await assert.rejects(w.get(200, 0), /inválida/);
  await assert.rejects(w.find(' '), /ciudad/);
});

test('portada: solo imágenes conocidas y una vez por canción', async () => {
  assert.equal(imageDataUrl(Buffer.from('<svg onload=alert(1)>')), null);
  assert.equal(imageDataUrl(Buffer.alloc(500 * 1024, 0xff)), null);
  let n = 0;
  let track = { app: 'Music', title: 'A', artist: 'B', album: 'C' };
  const art = createArtwork({ current: () => track, driver: { artwork: async () => { n++; return JPEG; } } });
  const [x, y] = await Promise.all([art.get(), art.get()]);
  assert.match(x.image, /^data:image\/jpeg;base64,/);
  assert.equal(x.key, 'Music|A|B|C');
  assert.equal(y.image, x.image);
  assert.equal(n, 1);
  track = null;
  assert.equal((await art.get()).image, null);
});

test('portada de Spotify: solo se baja de su servidor de imágenes', async () => {
  const urls = [];
  const d = createMacDriver({ fetchImpl: async (u) => { urls.push(u); return { ok: true, arrayBuffer: async () => JPEG }; } });
  assert.equal(await d.artwork({ app: 'Spotify', artUrl: 'http://192.168.1.1/admin' }), null);
  assert.equal(await d.artwork({ app: 'Spotify', artUrl: 'https://i.scdn.co/image/../x' }), null);
  assert.equal(urls.length, 0);
  assert.ok(await d.artwork({ app: 'Spotify', artUrl: 'https://i.scdn.co/image/ab67616d0000b273abc' }));
  assert.deepEqual(urls, ['https://i.scdn.co/image/ab67616d00001e02abc']);
});

test('música: en pausa no cuenta como sonando, y la dirección de la portada no sale', async () => {
  const sent = [];
  const m = createActivityMonitor({
    driver: { frontmostApp: async () => 'x', idleMs: async () => 0, nowPlaying: async () => ({ app: 'Spotify', title: 'T', artist: 'A', album: 'D', duration: 100, position: 12.4, playing: false, artUrl: 'https://i.scdn.co/image/a' }) },
    hub: { broadcast: (p) => sent.push(p) }, intervalMs: 60_000,
  });
  m.want('tablet', { music: true });
  m.update(true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sent[0].music, '');
  assert.deepEqual(sent[0].track, { app: 'Spotify', title: 'T', artist: 'A', album: 'D', duration: 100, playing: false, position: 12.4 });
  m.close();
});
