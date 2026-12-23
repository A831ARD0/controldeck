// Modo sencillo: usar los botones desde una tablet vieja. Se compila a web/simple.bundle.js con
// sintaxis antigua (npm run build:simple). Editar se hace desde otra tablet.

import { createConnections } from '../web/connections.js';
import { hasState, integrationOf, keyState, statValue } from '../web/integrations.js';
import { MUTE_STATE } from '../shared/actions.js';

const $ = (id) => document.getElementById(id);
const LINE = { mic: '🎙️', camera: '📹', volume: '🔊', voloff: '🔇', phones: '🎧', music: '🎵', play: '▶️', pause: '⏸️', prev: '⏮️', next: '⏭️', live: '📡', film: '🎬', record: '⏺️', image: '🖼️', moon: '🌙', sun: '☀️', power: '⏻', lock: '🔒', bolt: '⚡', bell: '🔔', globe: '🌐', mail: '📧', chat: '💬', date: '📅', clock: '🕒', home: '🏠', folder: '📁', search: '🔎', edit: '✏️', check: '✅', close: '✖️', plus: '➕', trash: '🗑️', repeat: '🔁', star: '⭐', code: '💻', layers: '🗂️', laptop: '💻', grid: '🔲' };
const UNSUPPORTED = { touchpad: 1, windows: 1 };
let deck = null;
let pageId = null;
let cells = [];
let shownSas = null;
try { pageId = localStorage.getItem('cd.page'); } catch (e) {}

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }
function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
let toastTimer;
function toast(m, bad) { const t = $('toast'); t.textContent = m; t.style.background = bad ? '#c62828' : '#2e7d32'; t.style.display = 'block'; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.style.display = 'none'; }, 3500); }

// Diálogo a pantalla completa. Devuelve lo elegido: true, el texto, o false al cancelar.
function dialog(message, { input, ok = 'Sí', cancel = 'No', big } = {}) {
  const d = $('dialog');
  clear(d);
  d.appendChild(el('div', '', message));
  if (big) d.appendChild(el('b', '', big));
  let field = null;
  if (input) { field = el('input'); field.type = 'text'; field.maxLength = 500; d.appendChild(field); }
  d.style.display = 'block';
  if (field) field.focus();
  return new Promise((resolve) => {
    const end = (v) => { d.style.display = 'none'; resolve(v); };
    if (big) return;
    const no = el('button', '', cancel); no.onclick = () => end(false);
    const yes = el('button', 'main', ok); yes.onclick = () => end(field ? field.value.trim() || false : true);
    d.appendChild(no); d.appendChild(yes);
  });
}

const page = () => (deck ? deck.pages.filter((p) => p.id === pageId)[0] || deck.pages[0] : null);

function ink(hex) { const n = parseInt((hex || '#3e63dd').slice(1), 16); return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 165 ? '#111' : '#fff'; }

// [encendida, roja, texto] según el estado real.
function look(b) {
  const a = b.action;
  if (a.type === 'media' && MUTE_STATE[a.cmd]) { const m = conns.mutedFor(b.target, a.cmd); return [m, true, m === null ? '' : m ? 'Silenciado' : 'Activo']; }
  if (hasState(a)) { const s = keyState(a, conns.integFor(a.type, b.target)); return [s.on, s.bad, s.text]; }
  if (a.type === 'cycle') { const s = a.steps[conns.cycleIndex(b)]; return [null, false, s.label || '']; }
  if (a.type === 'volume') { const v = conns.stateFor(b.target); return [null, false, v && v.state && v.state.volume != null ? `${v.state.volume} %` : '']; }
  if (a.type !== 'stat') return [null, false, UNSUPPORTED[a.type] ? 'En la app completa' : ''];
  if (integrationOf(a)) return [null, false, statValue(a, conns.integFor(a.metric, b.target))];
  if (a.metric === 'clock') { const d = new Date(); return [null, false, `${d.getHours()}:${`0${d.getMinutes()}`.slice(-2)}`]; }
  const v = conns.stateFor(b.target);
  const s = v && v.state;
  if (!s) return [null, false, '—'];
  return [null, false, a.metric === 'cpu' || a.metric === 'ram' ? `${s[a.metric]} %` : a.metric === 'battery' ? (s.battery ? `${s.battery.percent} %` : 'Sin batería') : a.metric === 'app' ? s.app || '—' : a.metric === 'music' ? s.music || 'Nada sonando' : 'En la app completa'];
}

function update() {
  cells.forEach(({ b, cell, sub }) => {
    const [on, bad, text] = look(b);
    cell.className = `k${on ? (bad ? ' bad' : ' on') : ''}`;
    if (sub.textContent !== text) sub.textContent = text;
  });
  const list = conns.list();
  const ready = list.filter((a) => a.live.status === 'ready');
  $('status').textContent = ready.length ? ready.map((a) => a.name).join(' · ') : 'Sin conexión. Se reconecta solo.';
  const pairing = list.filter((a) => a.live.status === 'sas' && a.live.sas)[0];
  const sas = pairing ? pairing.live.sas : null;
  if (sas !== shownSas) {
    if (sas) dialog('En la computadora, revisa que el código sea este y aprueba:', { big: sas });
    else if (shownSas) $('dialog').style.display = 'none';
    shownSas = sas;
  }
}

function press(b, cell) {
  const type = b.action.type;
  if (type === 'stat' || UNSUPPORTED[type]) return;
  const done = (ok) => { cell.className += ok ? ' ok' : ' err'; setTimeout(update, 700); };
  if (type === 'volume') {
    dialog('Volumen (0 a 100)', { input: true, ok: 'Poner', cancel: 'Cancelar' }).then((v) => {
      const n = Math.round(Number(v));
      if (v === false || !(n >= 0 && n <= 100)) return;
      conns.setVolume(b, n).then((rs) => rs.forEach((r) => { if (!r.ok) toast(r.error, true); }), (e) => toast(e.message, true));
    });
    return;
  }
  conns.run(b, { confirm: (m) => dialog(m), ask: (m, kind) => (kind === 'text' ? dialog(m, { input: true, ok: 'Seguir', cancel: 'Cancelar' }) : dialog(m)) }).then((rs) => {
    if (!rs.length) return;
    const bad = rs.filter((r) => !r.ok);
    done(!bad.length);
    bad.forEach((r) => toast(`${r.agent.name}: ${r.error}`, true));
  }).catch((e) => { done(false); toast(e.message, true); });
}

function render() {
  const p = page();
  const grid = $('grid');
  const bar = $('pages');
  clear(grid); clear(bar);
  cells = [];
  if (!p) return;
  p.buttons.forEach((b) => {
    const cell = el('div', 'k');
    const btn = el('button');
    btn.style.background = b.color || '#3e63dd';
    btn.style.color = ink(b.color);
    const icon = el('span', 'i');
    if (b.image && /^data:image\//.test(b.image)) { const img = el('img'); img.src = b.image; img.alt = ''; icon.appendChild(img); } else icon.textContent = /^i:/.test(b.icon || '') ? LINE[b.icon.slice(2)] || '●' : b.icon || '●';
    const sub = el('span', 's');
    btn.appendChild(icon); btn.appendChild(el('span', 'l', b.label)); btn.appendChild(sub);
    btn.onclick = () => press(b, cell);
    cell.appendChild(btn);
    grid.appendChild(cell);
    cells.push({ b, cell, sub });
  });
  deck.pages.forEach((q) => {
    const t = el('button', q === p ? 'now' : '', q.name);
    t.onclick = () => { pageId = q.id; try { localStorage.setItem('cd.page', pageId); } catch (e) {} render(); };
    bar.appendChild(t);
  });
  if (Element.prototype.replaceChildren) { const full = el('a', '', 'App completa'); full.href = '/'; bar.appendChild(full); }
  update();
}

const conns = createConnections({
  onChange: () => update(),
  onDeck: (d) => { deck = d; conns.setWants(conns.wantsOf(d)); render(); },
  onToast: toast,
});
setInterval(update, 15000);
update();
