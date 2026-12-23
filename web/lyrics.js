// Letra de la canción mientras se escucha la Mac en modo Música: una línea debajo de la barra de
// arriba y, al tocarla, la letra completa que avanza sola.

import { h, openSheet, confirmModal } from './ui.js';
import { icon } from './icons.js';

const TICK_MS = 250;
export const LYRICS_HINT = 'La computadora manda el título, el artista, el disco y la duración a lrclib.net para buscarla. No todas las canciones tienen letra.';

// Línea que toca en el segundo t (-1: todavía no empieza).
export function lineAt(lines, t) {
  let i = -1;
  while (i + 1 < lines.length && lines[i + 1].t <= t) i++;
  return i;
}

// hooks.active(): si se escucha en modo Música; hooks.enabled(): true, false o null (sin decidir);
// hooks.enable(); hooks.track(): { key, title, artist, playing, position } de lo que se oye; hooks.load().
export function createLyrics({ bar, hooks }) {
  const line = h('span', { class: 'ly-line' });
  bar.append(icon('music', { size: 18 }), line);
  let got = { key: null, lines: [], state: 'none' }; // state: loading, ready, error
  let sheet = null;
  let rows = [];
  let shown = -2;
  let retry = 0;

  async function load(key) {
    got = { key, lines: [], state: 'loading' };
    build();
    try {
      const r = await hooks.load();
      if (got.key !== key) return;
      // La canción cambió mientras llegaba: se vuelve a pedir.
      if (r.key !== key) { got = { key: null, lines: [], state: 'none' }; retry = Date.now() + 1500; return; }
      got = { ...r, state: 'ready' };
    } catch (e) {
      if (got.key !== key) return;
      got = { key, lines: [], state: 'error', error: e.message };
      retry = Date.now() + 60_000;
    }
    build();
    tick();
  }

  function message(t) {
    if (got.state === 'loading') return 'Buscando la letra…';
    if (got.state === 'error') return got.error;
    if (got.instrumental) return `${t.title} es instrumental`;
    if (!got.lines.length) return `No encontré la letra de ${t.title}`;
    return `${t.title} · ${t.artist}`;
  }

  // Letra completa.
  function build() {
    if (!sheet) return;
    const t = hooks.track();
    rows = got.lines.map((l) => h('p', {}, l.text || '♪'));
    sheet.head.textContent = t ? `${t.title} · ${t.artist}` : '';
    sheet.list.classList.toggle('is-plain', !got.synced);
    sheet.list.replaceChildren(...(rows.length ? rows : [h('p', { class: 'hint' }, t ? message(t) : 'No hay música sonando.')]));
    shown = -2;
  }
  function open() {
    const head = h('p', { class: 'lead' });
    const list = h('div', { class: 'ly-list' });
    const s = openSheet([head, list, h('p', { class: 'hint' }, 'Letra de lrclib.net')], { title: 'Letra', onClose: () => { sheet = null; rows = []; } });
    sheet = { head, list, close: s.close };
    build();
    tick();
  }

  function tick() {
    const on = hooks.active() && hooks.enabled() !== false;
    const t = on ? hooks.track() : null;
    bar.hidden = !t;
    if (!t) { if (!on && sheet) sheet.close(); return; }
    if (!hooks.enabled()) { set('Toca para ver la letra'); return; }
    const wait = Date.now() < retry;
    if (got.key === null ? !wait : got.key !== t.key || (got.state === 'error' && !wait)) load(t.key);
    if (got.key !== t.key || !got.synced) { set(got.key === t.key ? message(t) : 'Buscando la letra…'); return; }
    const i = lineAt(got.lines, t.position);
    set(i < 0 ? `${t.title} · ${t.artist}` : got.lines[i].text || '♪');
    if (sheet && i !== shown) {
      rows[shown]?.classList.remove('now');
      shown = i;
      const row = rows[i];
      if (row) {
        row.classList.add('now');
        sheet.list.scrollTo({ top: row.offsetTop - sheet.list.clientHeight / 2 + row.offsetHeight / 2, behavior: 'smooth' });
      }
    }
  }
  function set(text) { if (line.textContent !== text) line.textContent = text; }

  bar.addEventListener('click', async () => {
    if (!hooks.enabled()) {
      if (!await confirmModal(LYRICS_HINT, { title: '¿Mostrar la letra?', okText: 'Mostrar' })) return;
      hooks.enable();
    }
    open();
  });
  setInterval(tick, TICK_MS);
  return { tick };
}
