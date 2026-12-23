// Pestaña de monitoreo: un tablero con lo que suena, la hora, el clima, el volumen y cómo va la
// computadora (procesador, memoria, gráficos, red, disco y apps que más usan). Mientras se ve, la
// computadora manda las lecturas en vivo ("monitor.watch").

import { h, segmented, openSheet, field, toast } from './ui.js';
import { icon } from './icons.js';
import { HERE_HINT } from './place.js';
import { createWidget, createSpark } from './widgets.js';

const KEEP = 60; // lecturas que guarda cada gráfica (unos 2 minutos)
const setText = (el, v) => { if (el.textContent !== v) el.textContent = v; };

const number = (n, digits) => n.toLocaleString('es-MX', { maximumFractionDigits: digits });
export function formatBytes(n, base = 1000) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= base && i < units.length - 1) { n /= base; i += 1; }
  return `${number(n, i < 2 || n >= 100 ? 0 : 1)} ${units[i]}`;
}
export function formatUptime(s) {
  const d = Math.floor(s / 86400), hr = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${hr} h` : hr ? `${hr} h ${m} min` : `${m} min`;
}
// Las barras avisan con color cuando queda poco margen.
const level = (p) => (p >= 90 ? 'high' : p >= 75 ? 'mid' : '');

function card(name, { size = '', color, title, iconName } = {}, ...children) {
  const value = h('span', { class: 'w-value' }, '—');
  const el = h('section', { class: `key key-widget mon-card mon-${name}${size ? ` size-${size}` : ''}`, 'aria-label': title },
    h('span', { class: 'widget' }, h('span', { class: 'w-head' }, h('span', { class: 'mon-name' }, icon(iconName, { size: 18 }), title), value), ...children));
  el.style.setProperty('--c', color);
  return { el, value };
}

function meter() {
  const fill = h('i');
  const el = h('span', { class: 'mon-meter', 'aria-hidden': 'true' }, fill);
  return { el, set(p) { fill.style.width = `${Math.min(100, Math.max(0, p))}%`; el.dataset.level = level(p); } };
}

// hooks.data(tecla): datos para las tarjetas compartidas; hooks.media(tecla, orden); hooks.city():
// ciudad del clima; hooks.setCity(ciudad); hooks.findPlace(texto); hooks.myPlace().
export function createMonitorPanel({ conns, hooks }) {
  let key = null;
  let visible = false;
  let readyKeys = null;
  let watched = null;
  let timer = null;
  let since = 0;
  const history = new Map(); // lecturas recientes de cada computadora
  const last = new Map();

  // --- Tarjetas que ya existen como teclas: música, reloj y clima ---
  const shared = (metric, size, color, label, extra = {}) => {
    const button = { id: `mon-${metric}`, label, color, size, target: 'focus', action: { type: 'stat', metric, ...extra } };
    const w = createWidget(button, { onMedia: (cmd) => hooks.media(button, cmd) });
    const el = h('section', { class: `key key-widget mon-card mon-${metric} size-${size}`, 'aria-label': label }, w.el);
    el.style.setProperty('--c', color);
    return { el, button, update: () => w.update(hooks.data(button)) };
  };
  const music = shared('music', 'large', '#8e4ec6', 'Música');
  const clock = shared('clock', 'wide', '#3e63dd', 'Hora');
  let weather = null;
  const weatherSlot = h('div', { class: 'mon-slot size-large' });
  function buildWeather() {
    const place = hooks.city();
    if (!place) {
      weather = null;
      weatherSlot.replaceChildren(h('button', { type: 'button', class: 'key key-widget mon-card mon-city', onclick: pickCity },
        icon('sun', { size: 34 }), h('span', { class: 'label' }, 'Clima'), h('span', { class: 'hint' }, 'Toca para elegir tu ciudad o usar tu ubicación')));
      return;
    }
    weather = shared('weather', 'large', '#ffb224', 'Clima', { place });
    weather.el.append(h('button', { type: 'button', class: 'mon-edit', 'aria-label': 'Cambiar ciudad', onclick: pickCity }, icon('edit', { size: 15 })));
    weatherSlot.replaceChildren(weather.el);
    weather.update();
  }
  function pickCity() {
    const input = h('input', { type: 'text', placeholder: 'Ej. Oaxaca', maxlength: '60', enterkeyhint: 'search' });
    const results = h('div', { class: 'page-pick' });
    const search = async () => {
      if (!input.value.trim()) return input.focus();
      results.replaceChildren(h('span', { class: 'hint' }, 'Buscando…'));
      try {
        const places = await hooks.findPlace(input.value);
        results.replaceChildren(...(places.length ? places.map((p) => h('button', { class: 'btn', onclick: () => { hooks.setCity({ name: p.name, lat: p.lat, lon: p.lon }); buildWeather(); sheet.close(); } }, [p.name, p.region].filter(Boolean).join(', ')))
          : [h('span', { class: 'hint' }, 'No encontré esa ciudad.')]));
      } catch (e) { results.replaceChildren(h('span', { class: 'form-error' }, e.message)); }
    };
    const useMine = async () => {
      results.replaceChildren(h('span', { class: 'hint' }, 'Buscando tu ubicación…'));
      try { hooks.setCity(await hooks.myPlace()); buildWeather(); sheet.close(); } catch (e) { results.replaceChildren(h('span', { class: 'form-error' }, e.message)); }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
    const sheet = openSheet([field('Ciudad', input, HERE_HINT),
      h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: useMine }, icon('pin', { size: 16 }), 'Usar mi ubicación'), h('button', { class: 'btn primary', onclick: search }, icon('search', { size: 16 }), 'Buscar')), results], { title: 'Ciudad del clima' });
    setTimeout(() => input.focus(), 50);
  }

  // --- Volumen ---
  const vol = card('volume', { size: 'wide', color: '#0090ff', title: 'Volumen', iconName: 'volume' });
  const slider = h('input', { type: 'range', class: 'vol', min: '0', max: '100', step: '2', value: '0', 'aria-label': 'Volumen de la computadora' });
  let volTimer = null;
  let hold = 0; // hasta cuándo manda el dedo y no la lectura de la computadora
  for (const ev of ['pointerdown', 'pointermove', 'pointerup']) slider.addEventListener(ev, (e) => e.stopPropagation());
  slider.addEventListener('input', () => {
    hold = Date.now() + 2500;
    setText(vol.value, `${slider.value} %`);
    clearTimeout(volTimer);
    volTimer = setTimeout(() => conns.setVolume({ target: targetId() }, Number(slider.value))
      .then((rs) => { for (const r of rs) if (!r.ok) toast(r.error, true); }).catch((e) => toast(e.message, true)), 120);
  });
  // Silencia sin mover la barra: al quitarlo, el volumen sigue donde estaba.
  const muteBtn = h('button', { type: 'button', class: 'mon-mute', 'aria-pressed': 'false' });
  let muted = null;
  let muteHold = 0;
  function paintMute(on) {
    if (on === muted) return;
    muted = on;
    muteBtn.setAttribute('aria-pressed', String(on));
    muteBtn.setAttribute('aria-label', on ? 'Quitar el silencio de la computadora' : 'Silenciar la computadora');
    muteBtn.replaceChildren(icon(on ? 'volume-off' : 'volume', { size: 20 }));
    vol.el.classList.toggle('is-muted', on);
  }
  muteBtn.addEventListener('click', () => {
    muteHold = Date.now() + 2500;
    paintMute(!muted);
    hooks.media({ id: 'mon-mute', label: 'Silencio', target: targetId() }, 'mute');
  });
  paintMute(false);
  vol.el.firstChild.append(h('span', { class: 'mon-volrow' }, muteBtn, slider));

  // --- Computadora ---
  const cpu = card('cpu', { size: 'large', color: '#30a46c', title: 'Procesador', iconName: 'gauge' });
  const cpuModel = h('span', { class: 'w-sub' });
  const cores = h('span', { class: 'mon-cores', 'aria-hidden': 'true' });
  const cpuSpark = createSpark();
  cpu.el.firstChild.append(cpuModel, cores, cpuSpark.el);

  const ram = card('ram', { size: 'wide', color: '#8e4ec6', title: 'Memoria', iconName: 'layers' });
  const ramSub = h('span', { class: 'w-sub' });
  const ramSpark = createSpark();
  ram.el.firstChild.append(ramSub, ramSpark.el);

  const gpu = card('gpu', { size: 'wide', color: '#f76b15', title: 'Gráficos', iconName: 'image' });
  const gpuSpark = createSpark();
  gpu.el.firstChild.append(gpuSpark.el);

  const net = card('net', { size: 'wide', color: '#0090ff', title: 'Red', iconName: 'globe' });
  net.value.remove();
  const down = h('b', {}, '—');
  const up = h('b', {}, '—');
  const netSpark = createSpark({ second: true });
  net.el.firstChild.append(h('span', { class: 'mon-speeds' }, h('span', {}, icon('download', { size: 16, label: 'Bajada' }), down), h('span', { class: 'up' }, icon('upload', { size: 16, label: 'Subida' }), up)), netSpark.el);

  const disk = card('disk', { size: 'wide', color: '#12a594', title: 'Disco', iconName: 'folder' });
  const diskSub = h('span', { class: 'w-sub' });
  const diskMeter = meter();
  disk.el.firstChild.append(diskMeter.el, diskSub);

  const power = card('power', { size: 'wide', color: '#30a46c', title: 'Batería', iconName: 'bolt' });
  const powerSub = h('span', { class: 'w-sub' });
  const powerMeter = meter();
  power.el.firstChild.append(powerMeter.el, powerSub);

  const apps = card('apps', { size: 'large', color: '#e5484d', title: 'Apps que más usan', iconName: 'grid' });
  apps.value.remove();
  const appList = h('ul', { class: 'mon-applist' });
  apps.el.firstChild.append(appList);

  const grid = h('div', { class: 'mon-grid' }, music.el, clock.el, weatherSlot, vol.el, cpu.el, ram.el, net.el, apps.el, gpu.el, disk.el, power.el);
  const note = h('p', { class: 'hint mon-note', role: 'status' });
  const pickWrap = h('div', { class: 'win-pick' });
  const empty = h('div', { class: 'empty win-none' },
    h('div', { class: 'big' }, icon('gauge', { size: 28 })), h('h3', {}, 'Sin computadora conectada'), h('p', {}, 'Conecta una computadora para ver cómo va.'));
  const element = h('div', { class: 'win-panel mon-panel', 'aria-label': 'Monitoreo', hidden: true },
    h('div', { class: 'win-head' }, h('h2', {}, 'Monitoreo'), pickWrap), note, grid, empty);

  const ready = () => conns.list().filter((a) => a.live.status === 'ready');
  const targetId = () => ready().find((a) => a.key === key)?.id ?? 'focus';

  function watch(on) {
    const want = on && visible && document.visibilityState === 'visible' ? key : null;
    if (watched && watched !== want) conns.sendTo(watched, { k: 'monitor.watch', on: false });
    if (want && watched !== want) { conns.sendTo(want, { k: 'monitor.watch', on: true }); since = Date.now(); }
    watched = want;
  }

  function receive(k, m) {
    const hist = history.get(k) ?? { cpu: [], ram: [], gpu: [], down: [], up: [] };
    // Después de un rato sin mirar, lo viejo ya no es continuo con lo nuevo.
    if (Date.now() - (last.get(k)?.at ?? 0) > 10_000) for (const list of Object.values(hist)) list.length = 0;
    const add = (list, v) => { if (typeof v === 'number') { list.push(v); if (list.length > KEEP) list.shift(); } };
    add(hist.cpu, m.cpu); add(hist.ram, m.ram?.percent); add(hist.gpu, m.gpu); add(hist.down, m.net?.down); add(hist.up, m.net?.up);
    history.set(k, hist);
    last.set(k, { ...m, at: Date.now() });
    if (k === key) paint();
  }

  function paint() {
    const m = last.get(key);
    const stale = !m || Date.now() - m.at > 8000;
    element.classList.toggle('is-stale', stale);
    setText(note, !stale ? `Encendida desde hace ${formatUptime(m.uptime)}` : Date.now() - since < 6000 ? 'Leyendo la computadora…' : 'Esta computadora no está mandando lecturas. Revisa que tenga la versión más reciente de ControlDeck.');
    if (!m) return;
    const hist = history.get(key);
    const percent = (v) => (v == null ? '—' : `${v} %`);
    setText(cpu.value, percent(m.cpu));
    setText(cpuModel, [m.model, `${m.cores.length} núcleos`].filter(Boolean).join(' · '));
    if (cores.childElementCount !== m.cores.length) cores.replaceChildren(...m.cores.map(() => h('span', {}, h('i'))));
    m.cores.forEach((v, i) => { cores.children[i].firstChild.style.height = `${Math.max(4, v)}%`; });
    cpuSpark.draw(hist.cpu);
    setText(ram.value, percent(m.ram.percent));
    setText(ramSub, `${formatBytes(m.ram.used, 1024)} de ${formatBytes(m.ram.total, 1024)}`);
    ramSpark.draw(hist.ram);
    gpu.el.hidden = m.gpu === null;
    setText(gpu.value, percent(m.gpu));
    gpuSpark.draw(hist.gpu);
    net.el.hidden = !m.net;
    if (m.net) {
      setText(down, `${formatBytes(m.net.down)}/s`);
      setText(up, `${formatBytes(m.net.up)}/s`);
      // La escala se ajusta al tráfico; con menos de 100 KB/s se ve casi plana.
      const max = Math.max(100_000, ...hist.down, ...hist.up);
      netSpark.draw(hist.down.map((v) => (100 * v) / max), hist.up.map((v) => (100 * v) / max));
    }
    disk.el.hidden = !m.disk;
    if (m.disk) {
      const p = Math.round((100 * m.disk.used) / m.disk.total);
      setText(disk.value, `${p} %`);
      diskMeter.set(p);
      setText(diskSub, `${formatBytes(m.disk.total - m.disk.used)} libres de ${formatBytes(m.disk.total)}`);
    }
    power.el.hidden = !m.battery;
    if (m.battery) {
      setText(power.value, `${m.battery.percent} %`);
      powerMeter.set(m.battery.percent);
      powerMeter.el.dataset.level = m.battery.charging ? '' : m.battery.percent <= 15 ? 'high' : m.battery.percent <= 30 ? 'mid' : '';
      setText(powerSub, m.battery.charging ? 'Conectada a la corriente' : 'Usando la batería');
    }
    apps.el.hidden = !m.apps;
    if (m.apps) {
      const top = Math.max(5, m.apps[0]?.cpu ?? 0);
      appList.replaceChildren(...m.apps.map((a) => {
        const bar = h('i');
        bar.style.width = `${(100 * a.cpu) / top}%`;
        return h('li', {}, h('span', { class: 'n' }, a.name), h('span', { class: 'v' }, `${number(a.cpu, 1)} %`), h('span', { class: 'm' }, formatBytes(a.mem, 1024)), h('span', { class: 'b', 'aria-hidden': 'true' }, bar));
      }));
    }
  }

  // Lo que llega por el estado normal: música, hora, clima y volumen.
  function live() {
    if (!visible) return;
    music.update();
    clock.update();
    weather?.update();
    const state = key ? conns.stateFor(targetId())?.state : null;
    const v = state?.volume ?? null;
    if (Date.now() > muteHold) paintMute(state?.muted === true);
    vol.el.hidden = v == null;
    if (v != null && Date.now() > hold) { slider.value = String(v); setText(vol.value, muted ? 'Silencio' : `${v} %`); }
  }

  function setKey(k) {
    key = k;
    for (const c of [music, clock]) c.button.target = targetId();
    hold = 0;
    watch(true);
    paint();
    live();
  }

  function sync() {
    const r = ready();
    const keys = r.map((a) => `${a.key}:${a.name}`).join('|');
    if (keys !== readyKeys) {
      readyKeys = keys;
      if (!r.some((a) => a.key === watched)) watched = null; // al volver hay que pedirlo otra vez
      if (!r.some((a) => a.key === key)) key = conns.focusAgent()?.key ?? r[0]?.key ?? null;
      pickWrap.replaceChildren(r.length > 1
        ? segmented(r.map((a) => [a.key, a.name ?? 'Computadora', a.os === 'win' ? 'desktop' : 'laptop']), key, setKey).element
        : r.length === 1 ? h('span', { class: 'win-host' }, icon(r[0].os === 'win' ? 'desktop' : 'laptop', { size: 16 }), r[0].name ?? 'Computadora') : '');
      grid.hidden = note.hidden = !key;
      empty.hidden = Boolean(key);
      if (key) setKey(key);
    }
    live();
  }

  document.addEventListener('visibilitychange', () => { if (visible) watch(document.visibilityState === 'visible'); });

  return {
    element,
    receive,
    sync,
    show() {
      visible = true;
      buildWeather();
      sync();
      watch(true);
      if (key) paint();
      clearInterval(timer);
      timer = setInterval(() => { if (document.visibilityState !== 'visible') return; live(); if (key && Date.now() - (last.get(key)?.at ?? 0) > 8000) paint(); }, 1000);
    },
    hide() { visible = false; watch(false); clearInterval(timer); timer = null; },
  };
}
