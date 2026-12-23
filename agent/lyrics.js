// Letra de la canción que suena, para verla mientras se escucha en modo Música. Viene de LRCLIB
// (lrclib.net, gratis y sin cuenta). Solo se busca cuando una tablet la pide, y lo único que sale a
// internet es el título, el artista, el disco y la duración. No se guarda en disco.

import { trackKey } from './artwork.js';

const HOST = 'https://lrclib.net/api';
const TIMEOUT_MS = 10_000;
const CACHE_MAX = 20;
const MAX_LINES = 400;
const RETRY_MS = 60_000;

// "[01:02.50] texto" → { t: 62.5, text }. Una línea puede traer varias marcas.
export function parseLrc(lrc) {
  const out = [];
  for (const raw of String(lrc ?? '').split(/\r?\n/)) {
    const marks = [...raw.matchAll(/\[(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?)\]/g)];
    if (!marks.length) continue;
    const text = clean(raw.replace(/\[[^\]]*\]/g, ''));
    for (const m of marks) out.push({ t: Number(m[1]) * 60 + Number(m[2]), text });
  }
  return out.sort((a, b) => a.t - b.t).slice(0, MAX_LINES);
}
const clean = (s) => String(s).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
const plain = (s) => String(s ?? '').split(/\r?\n/).map((l) => ({ text: clean(l) })).slice(0, MAX_LINES);

export function createLyrics({ current, fetchImpl = globalThis.fetch, now = Date.now }) {
  const cache = new Map(); // canción → { key, synced, lines }
  const jobs = new Map();
  const failed = new Map();

  async function ask(path, params) {
    let res;
    try {
      res = await fetchImpl(`${HOST}/${path}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error', headers: { Accept: 'application/json' } });
    } catch { throw new Error('No se pudo buscar la letra. Revisa la conexión a internet de la computadora.'); }
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`El servicio de letras respondió con error ${res.status}`);
    return res.json();
  }

  async function load(key, { title, artist, album, duration }) {
    const base = { track_name: title, artist_name: artist };
    const has = (r) => r && (r.syncedLyrics || r.plainLyrics || r.instrumental);
    let r = duration > 0 ? await ask('get', { ...base, album_name: album ?? '', duration: Math.round(duration) }) : null;
    if (!r?.syncedLyrics) {
      // Otra versión del disco: sirve si dura casi lo mismo, para que los tiempos coincidan.
      const found = await ask('search', base);
      const list = (Array.isArray(found) ? found : []).filter((x) => has(x) && (!(duration > 0) || Math.abs(x.duration - duration) <= 3));
      r = list.find((x) => x.syncedLyrics) ?? (has(r) ? r : list[0]) ?? null;
    }
    const lines = parseLrc(r?.syncedLyrics);
    if (lines.length) return { key, synced: true, lines };
    return { key, synced: false, lines: r?.plainLyrics ? plain(r.plainLyrics) : [], instrumental: r?.instrumental === true };
  }

  return {
    async get() {
      const track = current();
      const key = trackKey(track);
      if (!track?.title || !track.artist) return { key, synced: false, lines: [] };
      if (cache.has(key)) return cache.get(key);
      const bad = failed.get(key);
      if (bad && now() - bad.at < RETRY_MS) throw bad.error;
      if (!jobs.has(key)) {
        jobs.set(key, load(key, track).then((r) => {
          cache.set(key, r);
          if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
          return r;
        }, (error) => { failed.clear(); failed.set(key, { at: now(), error }); throw error; }).finally(() => jobs.delete(key)));
      }
      return jobs.get(key);
    },
  };
}
