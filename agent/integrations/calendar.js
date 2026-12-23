// Calendario por suscripción (.ics): Google, iCloud, Outlook y otros dan una dirección privada de
// solo lectura. La computadora la consulta y a la tablet solo le manda los próximos eventos.

import crypto from 'node:crypto';
import ICAL from 'ical.js';

const FRESH_MS = 10 * 60_000;
const DAYS = 7;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_EVENTS = 40;
const MEETING_RE = /https:\/\/(?:[\w-]+\.)*(?:zoom\.us|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|webex\.com|whereby\.com|meet\.jit\.si)\/[^\s<>"'\\)\]]+/i;

const clip = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);

// Eventos entre `from` y `to`, con las repeticiones ya calculadas.
export function parseEvents(text, from, to) {
  const root = new ICAL.Component(ICAL.parse(text));
  for (const tz of root.getAllSubcomponents('vtimezone')) ICAL.TimezoneService.register(tz);
  const masters = [];
  const exceptions = new Map();
  for (const c of root.getAllSubcomponents('vevent')) {
    const uid = String(c.getFirstPropertyValue('uid') ?? '');
    if (c.hasProperty('recurrence-id')) exceptions.set(uid, [...(exceptions.get(uid) ?? []), c]);
    else masters.push([uid, c]);
  }
  const out = [];
  const add = (item, start, end) => {
    const s = start.toJSDate();
    const e = end ? end.toJSDate() : s;
    if (!(s < to) || !(e > from || (+s === +e && s >= from))) return;
    if (/^cancelled$/i.test(String(item.component.getFirstPropertyValue('status') ?? ''))) return;
    const link = [item.component.getFirstPropertyValue('x-google-conference'), item.component.getFirstPropertyValue('x-microsoft-skypeteamsmeetingurl'), item.location, item.description, item.component.getFirstPropertyValue('url')]
      .map((v) => MEETING_RE.exec(String(v ?? ''))?.[0]).find(Boolean);
    out.push({ title: clip(item.summary, 120) || 'Sin título', start: s.toISOString(), end: e.toISOString(), allDay: start.isDate, place: clip(item.location, 120), ...(link && link.length <= 1000 ? { link } : {}) });
  };
  for (const [uid, comp] of masters) {
    try {
      const ev = new ICAL.Event(comp, { exceptions: exceptions.get(uid) ?? [] });
      exceptions.delete(uid);
      if (!ev.isRecurring()) { add(ev, ev.startDate, ev.endDate); continue; }
      const it = ev.iterator();
      for (let n = 0; n < 20_000; n++) {
        const next = it.next();
        if (!next) break;
        const d = ev.getOccurrenceDetails(next);
        add(d.item, d.startDate, d.endDate);
        if (next.toJSDate() > to) break;
      }
    } catch {} // un evento mal escrito no deja sin calendario
  }
  // Cambios de una sola fecha cuyo evento original no viene en el archivo.
  for (const list of exceptions.values()) for (const c of list) { try { const ev = new ICAL.Event(c); add(ev, ev.startDate, ev.endDate); } catch {} }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

export function createCalendar({ store, fetchImpl, onChange, now = Date.now, tickMs = 60_000 }) {
  let wanted = false;
  let timer = null;
  let loading = null;
  const cache = new Map(); // id -> { at, text, error }
  const list = () => store.getIntegration('calendar')?.list ?? [];
  let events = [];

  async function download(url) {
    let res;
    try { res = await fetchImpl(url, { signal: AbortSignal.timeout(20_000), headers: { Accept: 'text/calendar', 'User-Agent': 'ControlDeck' } }); } catch { throw new Error('No se pudo descargar el calendario'); }
    if (!res.ok) throw new Error(`El calendario respondió con error ${res.status}`);
    const text = await res.text();
    if (text.length > MAX_BYTES) throw new Error('El calendario es demasiado grande');
    if (!/^\uFEFF?\s*BEGIN:VCALENDAR/i.test(text)) throw new Error('Esa dirección no es un calendario .ics');
    return text;
  }

  function rebuild() {
    const from = new Date(now());
    const to = new Date(now() + DAYS * 86_400_000);
    const all = [];
    for (const c of list()) {
      const hit = cache.get(c.id);
      if (!hit?.text) continue;
      try { all.push(...parseEvents(hit.text, from, to).map((e) => ({ ...e, cal: c.name }))); } catch { hit.error = 'No se pudo leer el calendario'; }
    }
    const next = all.sort((a, b) => a.start.localeCompare(b.start)).slice(0, MAX_EVENTS);
    if (JSON.stringify(next) !== JSON.stringify(events)) { events = next; onChange(); }
  }

  function refresh() {
    loading ??= (async () => {
      let fresh = false;
      await Promise.all(list().map(async (c) => {
        const hit = cache.get(c.id);
        // Si falló, se reintenta al minuto; si no, cada 10.
        if (hit && now() - hit.at < (hit.error ? 55_000 : FRESH_MS)) return;
        fresh = true;
        try { cache.set(c.id, { at: now(), text: await download(c.url), error: null }); } catch (e) { cache.set(c.id, { at: now(), text: hit?.text ?? null, error: e.message }); }
      }));
      // Los eventos que ya terminaron salen de la lista aunque no se haya descargado nada.
      if (fresh || events.some((e) => new Date(e.end) <= now())) rebuild();
    })().finally(() => { loading = null; });
    return loading;
  }
  function sync() {
    const active = wanted && list().length > 0;
    if (active && !timer) { timer = setInterval(refresh, tickMs); timer.unref?.(); }
    if (!active && timer) { clearInterval(timer); timer = null; }
    if (active) refresh();
  }

  return {
    get configured() { return list().length > 0; },
    want(v) { if (v !== wanted) { wanted = v; sync(); } },
    data: () => events,
    // La dirección es secreta (quien la tenga ve el calendario): el panel solo muestra el sitio.
    adminState: () => ({ configured: list().length > 0, list: list().map((c) => ({ id: c.id, name: c.name, host: new URL(c.url).host, error: cache.get(c.id)?.error ?? null })) }),
    async add({ name, url }) {
      const n = clip(name, 40) || 'Calendario';
      let u;
      try { u = new URL(String(url ?? '').trim().replace(/^webcals?:/i, 'https:')); } catch { throw new Error('Pega la dirección del calendario (termina en .ics)'); }
      if (u.protocol !== 'https:') throw new Error('La dirección del calendario debe empezar con https:// o webcal://');
      if (list().length >= 10) throw new Error('Máximo 10 calendarios');
      const text = await download(u.href);
      try { parseEvents(text, new Date(now()), new Date(now() + 86_400_000)); } catch { throw new Error('No se pudo leer ese calendario'); }
      const item = { id: crypto.randomBytes(4).toString('hex'), name: n, url: u.href };
      store.setIntegration('calendar', { list: [...list(), item] });
      cache.set(item.id, { at: now(), text, error: null });
      rebuild();
      sync();
    },
    removeOne(id) {
      const next = list().filter((c) => c.id !== id);
      store.setIntegration('calendar', next.length ? { list: next } : null);
      cache.delete(id);
      rebuild();
      sync();
    },
    refresh,
    start: sync,
    close() { if (timer) clearInterval(timer); timer = null; },
  };
}
