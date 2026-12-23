// Ubicación de esta tablet o teléfono para el clima. Se redondea a 1 km aquí mismo, antes de salir
// del dispositivo, y solo se pide cuando la persona toca "Usar mi ubicación" (después se renueva sola).

const FRESH_MS = 15 * 60_000;
const RETRY_MS = 60_000;
export const HERE_HINT = 'La ciudad, o tu ubicación redondeada a 1 km si la usas, se consulta en open-meteo.com desde la computadora principal.';

const WHY = {
  1: 'No diste permiso de ubicación. Actívalo para este sitio en los ajustes del navegador y vuelve a tocar.',
  2: 'Este dispositivo no pudo saber dónde está. Revisa que la ubicación esté encendida.',
  3: 'La ubicación tardó demasiado. Vuelve a intentarlo.',
};

export function locate(geo = globalThis.navigator?.geolocation, secure = globalThis.isSecureContext) {
  if (!secure) return Promise.reject(new Error('Para usar tu ubicación abre ControlDeck por su dirección segura (https). La encuentras en el panel de la computadora, en "Usar fuera de casa con Tailscale".'));
  if (!geo) return Promise.reject(new Error('Este dispositivo no comparte su ubicación.'));
  const round = (v) => Math.round(v * 100) / 100;
  return new Promise((resolve, reject) => geo.getCurrentPosition(
    ({ coords }) => resolve({ name: 'Mi ubicación', lat: round(coords.latitude), lon: round(coords.longitude), here: true }),
    (e) => reject(new Error(WHY[e.code] ?? WHY[2])),
    { enableHighAccuracy: false, timeout: 15_000, maximumAge: 10 * 60_000 },
  ));
}

// Lugar que se consulta: si es "mi ubicación" y este dispositivo ya la compartió, la de ahora; si no,
// la que se guardó al elegirla. allowed: si aquí ya se dio permiso (para no preguntar de sorpresa).
export function createHere({ allowed, onChange, find = locate, now = Date.now }) {
  let last = null;
  let next = 0;
  return {
    set(place) { last = place; next = now() + FRESH_MS; },
    resolve(place) {
      if (!place?.here || !allowed()) return place;
      if (now() >= next) {
        next = now() + RETRY_MS;
        find().then((p) => { last = p; next = now() + FRESH_MS; onChange(); }).catch(() => {});
      }
      return last ?? place;
    },
  };
}
