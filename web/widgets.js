// Tarjetas: datos en vivo que ocupan más de una tecla (gráfica, reloj, música y clima).
// Cada una devuelve { el, update(data) }: se dibuja una vez y después solo cambian sus valores.

import { h } from './ui.js';
import { icon } from './icons.js';
import { upcoming, eventTime, dayName } from './integrations.js';

const NS = 'http://www.w3.org/2000/svg';
const setText = (el, v) => { if (el.textContent !== v) el.textContent = v; };

// Códigos de clima de la OMM que usa Open-Meteo.
export function weatherLook(code, day = true) {
  if (code === 0) return [day ? '☀️' : '🌙', 'Despejado'];
  if (code === 1) return [day ? '🌤️' : '🌙', 'Casi despejado'];
  if (code === 2) return [day ? '⛅' : '☁️', 'Parcialmente nublado'];
  if (code === 3) return ['☁️', 'Nublado'];
  if (code === 45 || code === 48) return ['🌫️', 'Niebla'];
  if (code >= 51 && code <= 57) return ['🌦️', 'Llovizna'];
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return ['🌧️', 'Lluvia'];
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return ['🌨️', 'Nieve'];
  if (code >= 95) return ['⛈️', 'Tormenta'];
  return ['🌡️', 'Clima'];
}

export const formatTime = (s) => (Number.isFinite(s) && s >= 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');

// Gráfica de línea con relleno. Crece desde la derecha hasta llenarse (60 lecturas de 0 a 100).
export function createSpark({ second = false } = {}) {
  const el = document.createElementNS(NS, 'svg');
  el.setAttribute('class', 'w-spark');
  el.setAttribute('viewBox', '0 0 100 40');
  el.setAttribute('preserveAspectRatio', 'none');
  el.setAttribute('aria-hidden', 'true');
  const path = (cls) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('class', cls); el.append(p); return p; };
  const area = path('area');
  const line = path('line');
  const line2 = second ? path('line second') : null;
  const step = 100 / 59;
  const trace = (pts, x) => pts.map((v, i) => `${i ? 'L' : 'M'}${x(i)} ${(38 - Math.min(100, Math.max(0, v)) * 0.36).toFixed(2)}`).join('');
  return {
    el,
    draw(pts = [], pts2 = []) {
      const x = (list) => (i) => (100 - (list.length - 1 - i) * step).toFixed(2);
      const d = pts.length < 2 ? '' : trace(pts, x(pts));
      line.setAttribute('d', d);
      area.setAttribute('d', d && `${d}L100 40L${x(pts)(0)} 40Z`);
      line2?.setAttribute('d', pts2.length < 2 ? '' : trace(pts2, x(pts2)));
    },
  };
}

function graph(button) {
  const value = h('span', { class: 'w-value' }, '—');
  const spark = createSpark();
  return {
    el: h('span', { class: 'widget w-graph' }, h('span', { class: 'w-head' }, h('span', { class: 'w-title' }, button.label), value), spark.el),
    update({ text, series }) { setText(value, text); spark.draw(series ?? []); },
  };
}

function clock() {
  const time = h('span', { class: 'w-time' });
  const date = h('span', { class: 'w-sub' });
  const w = {
    el: h('span', { class: 'widget w-clock' }, time, date),
    update({ text }) {
      setText(time, text);
      const d = new Date().toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
      setText(date, d[0].toUpperCase() + d.slice(1));
    },
  };
  // En las plantillas y el editor no llegan datos: que se vea la hora de una vez.
  w.update({ text: new Date().toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false }) });
  return w;
}

function music(button, { onMedia }) {
  const art = h('span', { class: 'w-art' }, icon('music', { size: 30 }));
  const title = h('span', { class: 'w-title' }, button.label);
  const artist = h('span', { class: 'w-sub' });
  const fill = h('i');
  const pos = h('span');
  const dur = h('span');
  const progress = h('span', { class: 'w-progress' }, h('span', { class: 'w-bar' }, fill), h('span', { class: 'w-times' }, pos, dur));
  const btn = (cmd, name, label) => {
    const b = h('button', { type: 'button', class: 'w-btn', 'aria-label': label }, icon(name, { size: 22 }));
    // Que tocar un control no hunda la tarjeta ni abra su editor.
    for (const ev of ['pointerdown', 'pointerup']) b.addEventListener(ev, (e) => e.stopPropagation());
    b.addEventListener('click', (e) => { e.stopPropagation(); onMedia?.(cmd); });
    return b;
  };
  const play = btn('playpause', 'play', 'Reproducir o pausar');
  let shownArt, shownPlaying;
  const el = h('span', { class: 'widget w-music' }, art,
    h('span', { class: 'w-info' }, title, artist, progress,
      h('span', { class: 'w-controls' }, btn('prev', 'prev', 'Anterior'), play, btn('next', 'next', 'Siguiente'))));
  return {
    el,
    update({ track, position, art: image }) {
      setText(title, track?.title || 'Nada sonando');
      setText(artist, track?.artist ?? '');
      const playing = track?.playing === true;
      if (playing !== shownPlaying) { shownPlaying = playing; play.replaceChildren(icon(playing ? 'pause' : 'play', { size: 22 })); }
      if ((image ?? null) !== shownArt) {
        shownArt = image ?? null;
        art.replaceChildren(shownArt ? h('img', { src: shownArt, alt: '' }) : icon('music', { size: 30 }));
        el.classList.toggle('has-art', Boolean(shownArt));
      }
      const known = track?.duration > 0;
      progress.hidden = !known;
      if (known) {
        const p = Math.min(position ?? 0, track.duration);
        fill.style.width = `${(100 * p) / track.duration}%`;
        setText(pos, formatTime(p));
        setText(dur, formatTime(track.duration));
      }
    },
  };
}

function weather(button) {
  const glyph = h('span', { class: 'w-glyph', 'aria-hidden': 'true' });
  const temp = h('span', { class: 'w-value' }, '—');
  const desc = h('span', { class: 'w-title' }, 'Clima');
  const place = h('span', { class: 'w-sub' }, button.action.place?.name ?? '');
  const days = h('span', { class: 'w-days' });
  let shown;
  return {
    el: h('span', { class: 'widget w-weather' }, h('span', { class: 'w-head' }, glyph, temp), h('span', {}, desc, place), days),
    update({ weather: w, error }) {
      if (!w) { if (error) setText(desc, 'Sin datos del clima'); return; }
      if (w === shown) return;
      shown = w;
      const [emoji, name] = weatherLook(w.code, w.day);
      setText(glyph, emoji);
      setText(temp, `${w.temp}°`);
      setText(desc, name);
      const next = w.days.slice(1).filter((d) => d.min !== null && d.max !== null);
      const lo = Math.min(...next.map((d) => d.min));
      const span = Math.max(1, Math.max(...next.map((d) => d.max)) - lo);
      days.replaceChildren(...next.map((d) => {
        const bar = h('i');
        bar.style.left = `${(100 * (d.min - lo)) / span}%`;
        bar.style.right = `${100 - (100 * (d.max - lo)) / span}%`;
        const [y, m, day] = d.date.split('-').map(Number);
        const [dayEmoji, dayName] = weatherLook(d.code);
        return h('span', { class: 'w-day' },
          h('b', {}, new Date(y, m - 1, day).toLocaleDateString('es-MX', { weekday: 'short' }).slice(0, 3)),
          h('span', { role: 'img', 'aria-label': dayName }, dayEmoji), h('span', { class: 'lo' }, `${d.min}°`), h('span', { class: 'range' }, bar), h('span', {}, `${d.max}°`));
      }));
    },
  };
}

function calendar(button) {
  const list = h('span', { class: 'w-events' });
  let shown;
  return {
    el: h('span', { class: 'widget w-calendar' }, h('span', { class: 'w-title' }, button.label), list),
    update({ events }) {
      const next = upcoming(events).slice(0, button.size === 'wide' ? 2 : 5);
      const key = JSON.stringify([events === null, next.map((e) => [e.title, eventTime(e), dayName(e.start)])]);
      if (key === shown) return;
      shown = key;
      list.replaceChildren(...(next.length ? next.map((e) => h('span', { class: 'w-event' },
        h('b', {}, e.title), h('span', { class: 'w-sub' }, `${dayName(e.start)} · ${eventTime(e)}`)))
        : [h('span', { class: 'w-sub' }, events ? 'Nada en los próximos 7 días' : 'Configura tu calendario en el panel')]));
    },
  };
}

const WIDGETS = { cpu: graph, ram: graph, clock, music, weather, calendar };

// ¿Esta tecla se dibuja como tarjeta? Los datos en vivo, cuando ocupan más de una tecla.
export const isWidget = (b) => b.action?.type === 'stat' && Boolean(b.size) && Boolean(WIDGETS[b.action.metric]);
export const createWidget = (button, handlers = {}) => WIDGETS[button.action.metric](button, handlers);
