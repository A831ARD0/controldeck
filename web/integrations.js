// Integraciones en la tablet: estado real de cada tecla y nombres para el editor.

import { HA_ONE_SHOT, haDomain } from '/shared/actions.js';

export const NAMES = { http: 'HTTP', ha: 'Home Assistant', obs: 'OBS', twitch: 'Twitch', discord: 'Discord', calendar: 'Calendario' };

// Qué integración necesita una tecla (null si ninguna).
export function integrationOf(a) {
  if (!a) return null;
  if (a.type === 'stat') return ['ha', 'twitch', 'calendar'].includes(a.metric) ? a.metric : null;
  return ['http', 'ha', 'obs', 'twitch', 'discord'].includes(a.type) ? a.type : null;
}

// ¿La tecla muestra encendido o apagado?
export function hasState(a) {
  if (a?.type === 'ha') return !HA_ONE_SHOT.includes(haDomain(a.entity));
  if (a?.type === 'obs') return a.op !== 'replay';
  return a?.type === 'discord' || a?.type === 'headphones';
}

// Estado de una tecla: { on, bad, text }. on es null cuando no se sabe; bad lo pinta de rojo.
export function keyState(a, data) {
  const off = (text = 'Sin conexión') => ({ on: null, bad: false, text });
  if (a.type === 'headphones') return data ? { on: data.connected, bad: false, text: data.connected ? 'En la Mac' : 'Toca para conectar' } : off('…');
  if (!data) return off();
  if (a.type === 'ha') {
    const s = data[a.entity];
    if (!s) return off('…');
    if (s.on === null) return off('No disponible');
    const d = haDomain(a.entity);
    return { on: s.on, bad: false, text: d === 'cover' ? (s.on ? 'Abierta' : 'Cerrada') : d === 'media_player' && s.state === 'playing' ? 'Reproduciendo' : s.on ? 'Encendido' : 'Apagado' };
  }
  if (!data.ready) return off(`${NAMES[a.type]} sin conexión`);
  if (a.type === 'discord') {
    return a.op === 'mute' ? { on: data.mute || data.deaf, bad: true, text: data.mute || data.deaf ? 'Silenciado' : 'Micrófono activo' } : { on: data.deaf, bad: true, text: data.deaf ? 'Ensordecido' : 'Con audio' };
  }
  switch (a.op) {
    case 'scene': return { on: data.scene === a.name, bad: false, text: data.scene === a.name ? 'Al aire' : 'Escena' };
    case 'stream': return { on: data.streaming, bad: true, text: data.streaming ? 'En vivo' : 'Sin transmitir' };
    case 'record': return { on: data.recording, bad: true, text: data.paused ? 'En pausa' : data.recording ? 'Grabando' : 'Sin grabar' };
    case 'pause': return { on: data.paused, bad: false, text: data.paused ? 'En pausa' : data.recording ? 'Grabando' : 'Sin grabar' };
    case 'vcam': return { on: data.vcam, bad: false, text: data.vcam ? 'Encendida' : 'Apagada' };
    case 'mute': { const m = data.mutes?.[a.name]; return typeof m === 'boolean' ? { on: m, bad: true, text: m ? 'Silenciado' : 'Con sonido' } : off('No existe en OBS'); }
    default: return off('');
  }
}

const hour = (iso) => new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false });
export function dayName(iso, now = new Date()) {
  const d = new Date(iso);
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000);
  if (days <= 0) return 'Hoy';
  return days === 1 ? 'Mañana' : d.toLocaleDateString('es-MX', { weekday: 'long' }).replace(/^./, (c) => c.toUpperCase());
}
export const upcoming = (events, now = Date.now()) => (events ?? []).filter((e) => new Date(e.end) > now || (e.start === e.end && new Date(e.start) >= now));
export function eventTime(e, now = Date.now()) {
  if (e.allDay) return 'Todo el día';
  return new Date(e.start) <= now ? `Ahora, hasta ${hour(e.end)}` : hour(e.start);
}

// Texto de un dato en vivo de una integración.
export function statValue(a, data) {
  if (!data) return '—';
  if (a.metric === 'twitch') return data.live ? `${data.viewers}` : 'Fuera del aire';
  if (a.metric === 'ha') { const s = data[a.entity]; return !s ? '—' : { on: 'Encendido', off: 'Apagado', unavailable: 'No disponible', unknown: '—' }[s.state] ?? [s.state, s.unit].filter(Boolean).join(' '); }
  const next = upcoming(data).find((e) => !e.allDay) ?? upcoming(data)[0];
  if (!next) return 'Nada próximo';
  const day = dayName(next.start);
  return `${day === 'Hoy' ? '' : `${day} `}${eventTime(next).split(',')[0]} · ${next.title}`;
}
