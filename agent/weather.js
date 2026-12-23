// Clima con Open-Meteo (gratis, sin cuenta ni llave). Lo pide la computadora, no la tablet, y solo
// si alguna tecla lo muestra. Lo único que sale a internet es el nombre de la ciudad al buscarla y
// sus coordenadas redondeadas (≈1 km) al consultar el clima.

const FRESH_MS = 15 * 60_000;
const TIMEOUT_MS = 10_000;
const CACHE_MAX = 20;

export function createWeather({ fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const cache = new Map(); // "lat,lon" -> { at, data } ; las consultas en curso se comparten
  const pending = new Map();

  async function getJson(url) {
    let res;
    try { res = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' }); } catch { throw new Error('No se pudo consultar el clima. Revisa la conexión a internet de la computadora.'); }
    if (!res.ok) throw new Error(`El servicio de clima respondió con error ${res.status}`);
    return res.json();
  }

  async function load(lat, lon) {
    const q = new URLSearchParams({
      latitude: lat, longitude: lon, current: 'temperature_2m,weather_code,is_day',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min', timezone: 'auto', forecast_days: '4',
    });
    const j = await getJson(`https://api.open-meteo.com/v1/forecast?${q}`);
    const num = (v) => (Number.isFinite(v) ? Math.round(v) : null);
    if (num(j.current?.temperature_2m) === null) throw new Error('El servicio de clima no devolvió datos');
    return {
      temp: num(j.current.temperature_2m), code: num(j.current.weather_code), day: j.current.is_day !== 0,
      days: (j.daily?.time ?? []).slice(0, 4).map((date, i) => ({
        date: String(date).slice(0, 10), code: num(j.daily.weather_code?.[i]),
        min: num(j.daily.temperature_2m_min?.[i]), max: num(j.daily.temperature_2m_max?.[i]),
      })),
    };
  }

  return {
    async find(query) {
      const name = String(query ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60);
      if (name.length < 2) throw new Error('Escribe el nombre de una ciudad');
      const j = await getJson(`https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name, count: '6', language: 'es', format: 'json' })}`);
      return (j.results ?? []).filter((r) => Number.isFinite(r.latitude) && Number.isFinite(r.longitude)).map((r) => ({
        name: String(r.name).slice(0, 60), region: [r.admin1, r.country].filter(Boolean).join(', ').slice(0, 80),
        lat: Math.round(r.latitude * 100) / 100, lon: Math.round(r.longitude * 100) / 100,
      }));
    },

    async get(rawLat, rawLon) {
      const lat = Math.round(Number(rawLat) * 100) / 100;
      const lon = Math.round(Number(rawLon) * 100) / 100;
      if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw new Error('Ubicación inválida');
      const key = `${lat},${lon}`;
      const hit = cache.get(key);
      if (hit && now() - hit.at < FRESH_MS) return hit.data;
      if (!pending.has(key)) {
        pending.set(key, load(lat, lon).then((data) => {
          cache.delete(key);
          cache.set(key, { at: now(), data });
          if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
          return data;
        }).finally(() => pending.delete(key)));
      }
      return pending.get(key);
    },
  };
}
