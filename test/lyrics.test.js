// Letra de la canción en modo Música. Los textos son inventados.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLyrics, parseLrc } from '../agent/lyrics.js';
import { lineAt } from '../web/lyrics.js';

const LRC = '[ar:Nadie]\n[00:10.50] línea uno\n[00:20.00][01:00.00] línea dos\n[00:30.25]\n';
const track = { app: 'Spotify', title: 'Prueba', artist: 'Nadie', album: 'Disco', duration: 100 };
const json = (b, status = 200) => ({ ok: status < 300, status, json: async () => b });

test('letra: lee los tiempos, las repeticiones y encuentra la línea que toca', () => {
  const l = parseLrc(LRC);
  assert.deepEqual(l.map((x) => x.t), [10.5, 20, 30.25, 60]);
  assert.deepEqual([l[0].text, l[2].text, l[3].text], ['línea uno', '', 'línea dos']);
  assert.deepEqual([0, 10.5, 25, 99].map((t) => lineAt(l, t)), [-1, 0, 1, 3]);
  assert.deepEqual(parseLrc(null), []);
});

test('letra: manda solo los datos de la canción y la busca una vez', async () => {
  const urls = [];
  let t = track;
  const l = createLyrics({ current: () => t, fetchImpl: async (u) => { urls.push(new URL(u)); return json({ syncedLyrics: LRC }); } });
  const [a, b] = await Promise.all([l.get(), l.get()]);
  assert.equal(a, b);
  assert.ok(a.synced && a.key === 'Spotify|Prueba|Nadie|Disco');
  assert.equal(urls.length, 1);
  assert.deepEqual([...urls[0].searchParams.keys()].sort(), ['album_name', 'artist_name', 'duration', 'track_name']);
  t = null;
  assert.deepEqual((await l.get()).lines, []);
  assert.equal(urls.length, 1);
});

test('letra: usa otra versión solo si dura lo mismo, y acepta letra sin tiempos', async () => {
  const make = (results) => createLyrics({ current: () => track, fetchImpl: async (u) => (u.includes('/get?') ? json({}, 404) : json(results)) }).get();
  assert.equal((await make([{ duration: 140, syncedLyrics: LRC }])).lines.length, 0);
  assert.equal((await make([{ duration: 101, syncedLyrics: LRC }])).synced, true);
  const p = await make([{ duration: 100, plainLyrics: 'uno\ndos' }]);
  assert.deepEqual([p.synced, p.lines.length], [false, 2]);
  assert.equal((await make([{ duration: 100, instrumental: true }])).instrumental, true);
});

test('letra: si falla avisa y no insiste enseguida', async () => {
  let n = 0, at = 0;
  const l = createLyrics({ now: () => at, current: () => track, fetchImpl: async () => { n++; throw new Error('red'); } });
  await assert.rejects(l.get(), /internet/);
  await assert.rejects(l.get(), /internet/);
  assert.equal(n, 1);
  at = 61_000;
  await assert.rejects(l.get(), /internet/);
  assert.equal(n, 2);
});
