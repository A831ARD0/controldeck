// Dibuja una tecla: pozo con ícono o imagen arriba a la izquierda, nombre abajo y, debajo,
// el atajo real como teclitas para el sistema de destino (o una descripción de la acción).

import { h } from './ui.js';
import { icon, ACTION_ICONS, lineIcon } from './icons.js';
import { isWidget, createWidget } from './widgets.js';
import { formatKeys, actionHint, MUTE_STATE } from '/shared/actions.js';

const IMAGE_RE = /^data:image\/(png|jpeg|gif|webp);base64,/;

// Color de letra que se lee sobre un fondo de color: blanco si alcanza contraste, si no oscuro.
export function inkOn(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) >= 3 ? '#ffffff' : '#1f1c18';
}

// solid: pintar de color sólido aunque la tecla no lo pida (preferencia de la tablet).
// onMedia: controles de la tarjeta de música.
// live: texto del dato en vivo (teclas de datos) o volumen actual (deslizador).
// muted: silencio real de la computadora (null si no se sabe), para las teclas de silenciar.
// cycleIndex: paso actual de una tecla de varios estados.
export function renderKey(button, { os = 'mac', tag = null, showHints = true, as = 'button', live = null, muted = null, state = null, cycleIndex = 0, solid = false, onMedia } = {}) {
  const outer = button.action ?? {};
  if (isWidget(button)) return renderWidget(button, { tag, as, onMedia });
  const step = outer.type === 'cycle' ? outer.steps[cycleIndex % outer.steps.length] : null;
  const a = step ? step.action : outer;
  const well = h('span', { class: 'well', 'aria-hidden': 'true' });
  if (button.image && IMAGE_RE.test(button.image)) well.append(h('img', { src: button.image, alt: '' }));
  else if (lineIcon(button.icon)) { well.dataset.line = lineIcon(button.icon); well.append(icon(well.dataset.line, { size: 26 })); }
  else if (button.icon) well.append(button.icon);
  else well.append(icon(ACTION_ICONS[a.type] ?? 'keyboard', { size: 24 }));

  let detail = null;
  if (outer.type === 'stat') {
    detail = h('span', { class: outer.metric === 'calendar' ? 'stat-value is-text' : 'stat-value', 'aria-live': 'polite' }, live ?? '—');
  } else if (outer.type === 'volume') {
    detail = h('input', { type: 'range', class: 'vol', min: '0', max: '100', step: '2', value: String(live ?? 50), 'aria-label': `Volumen de ${button.label || 'la computadora'}` });
  } else if (step) {
    const n = outer.steps.length;
    detail = h('span', { class: 'cycle' },
      h('span', { class: 'dots', 'aria-hidden': 'true' }, outer.steps.map((_, i) => h('i', { class: i === cycleIndex % n ? 'on' : '' }))),
      h('span', { class: 'hint' }, step.label || `Paso ${(cycleIndex % n) + 1} de ${n}`));
  } else if (showHints) {
    if (a.type === 'hotkey') {
      const caps = formatKeys(a, os);
      if (caps.length) detail = h('span', { class: 'caps', 'aria-hidden': 'true' }, caps.map((c) => h('span', { class: 'cap' }, c)));
    } else {
      const hint = actionHint(a);
      if (hint) detail = h('span', { class: 'hint' }, hint);
    }
  }

  const el = h(as, { class: 'key', ...(as === 'button' ? { type: 'button' } : {}), 'aria-label': button.label || 'Botón sin nombre', 'data-id': button.id ?? '' },
    well,
    tag ? h('span', { class: 'tag' }, icon(tag.icon, { size: 13 }), tag.text) : null,
    h('span', { class: 'bottom' },
      button.label ? h('span', { class: 'label' }, button.label) : h('span', { class: 'label hint' }, 'Sin nombre'),
      detail),
    h('span', { class: 'burst', 'aria-hidden': 'true' }),
    h('span', { class: 'handle', 'aria-hidden': 'true' }, icon('grip', { size: 18, stroke: 3 })));
  if (button.color) el.style.setProperty('--c', button.color);
  sizeClass(el, button);
  if ((solid || button.style === 'solid') && outer.type !== 'volume') {
    el.classList.add('is-solid');
    el.style.setProperty('--on-c', inkOn(button.color ?? '#3e63dd'));
  }
  if (outer.type === 'stat') el.classList.add('key-stat');
  if (outer.type === 'volume') el.classList.add('key-volume');
  if (outer.type === 'media' && MUTE_STATE[outer.cmd]) applyMuted(el, outer, muted, showHints);
  if (state) applyState(el, state);
  return el;
}

function sizeClass(el, button) { if (button.size) el.classList.add(`size-${button.size}`); }

function renderWidget(button, { tag, as, onMedia }) {
  const w = createWidget(button, { onMedia });
  // La tarjeta de música trae botones adentro, así que ella misma no puede ser un botón.
  const el = h(as === 'button' && button.action.metric === 'music' ? 'div' : as, { class: 'key key-widget', ...(as === 'button' && button.action.metric !== 'music' ? { type: 'button' } : { role: 'group' }), 'aria-label': button.label, 'data-id': button.id ?? '' },
    w.el, tag ? h('span', { class: 'tag' }, icon(tag.icon, { size: 13 }), tag.text) : null,
    h('span', { class: 'burst', 'aria-hidden': 'true' }),
    h('span', { class: 'handle', 'aria-hidden': 'true' }, icon('grip', { size: 18, stroke: 3 })));
  if (button.color) el.style.setProperty('--c', button.color);
  sizeClass(el, button);
  el.updateWidget = w.update;
  return el;
}

// Pinta el estado real en una tecla de silenciar: roja y "Silenciado" cuando lo está. El texto se
// muestra aunque los atajos estén ocultos: el color solo no basta para saberlo.
export function applyMuted(el, action, muted, showHints = true) {
  el.classList.toggle('is-muted', muted === true);
  if (muted === null) el.removeAttribute('aria-pressed'); else el.setAttribute('aria-pressed', String(muted));
  const well = el.querySelector('.well');
  if (well?.dataset.line) {
    const name = muted ? (action.cmd === 'micmute' ? 'micoff' : 'voloff') : well.dataset.line;
    if (well.dataset.shown !== name) { well.dataset.shown = name; well.replaceChildren(icon(name, { size: 26 })); }
  }
  const text = muted === null ? (showHints ? actionHint(action) : '') : muted ? 'Silenciado' : action.cmd === 'micmute' ? 'Micrófono activo' : 'Con sonido';
  setStateText(el, text);
}

// Estado de una integración: encendido se resalta con el color de la tecla y lo delicado (en vivo,
// grabando, silenciado) va en rojo.
export function applyState(el, { on, bad, text }) {
  el.classList.toggle('is-muted', on === true && bad);
  el.classList.toggle('is-on', on === true && !bad);
  el.classList.toggle('is-unknown', on === null);
  if (on === null) el.removeAttribute('aria-pressed'); else el.setAttribute('aria-pressed', String(on));
  // El micrófono y la bocina se tachan al silenciar.
  const well = el.querySelector('.well');
  const crossed = { mic: 'micoff', volume: 'voloff' }[well?.dataset.line];
  if (crossed) {
    const name = on && bad ? crossed : well.dataset.line;
    if (well.dataset.shown !== name) { well.dataset.shown = name; well.replaceChildren(icon(name, { size: 26 })); }
  }
  setStateText(el, text);
}

function setStateText(el, text) {
  let hint = el.querySelector('.bottom .mute-state');
  if (!hint) {
    el.querySelector('.bottom .label + .hint')?.remove();
    hint = h('span', { class: 'hint mute-state' });
    el.querySelector('.bottom').append(hint);
  }
  if (hint.textContent !== text) hint.textContent = text;
  hint.hidden = !text;
}

export function flash(el, ok) {
  const burst = el.querySelector('.burst');
  burst?.replaceChildren(icon(ok ? 'check' : 'close', { size: 16, stroke: 3 }));
  el.classList.remove('ok', 'err');
  void el.offsetWidth;
  el.classList.add(ok ? 'ok' : 'err');
  setTimeout(() => el.classList.remove('ok', 'err'), 950);
}
