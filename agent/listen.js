// "Escuchar aquí": manda el sonido de esta computadora a las tablets que lo pidieron, por el mismo
// canal cifrado que todo lo demás. Solo captura mientras alguien escucha.

import { ActionError } from '../shared/actions.js';
import { packSound, newSoundState } from '../shared/sound.js';

const CHUNK_MS = 20;
const MAX_BUFFERED = 120_000; // con más que esto pendiente de salir, se salta sonido en vez de atrasarlo
// La tablet confirma lo que recibe. Lo enviado y sin confirmar es sonido atorado en la red, o sea retraso:
const TIGHT = 12; // trozos (unos 250 ms)
const TIGHT_FOR = 30; // si sigue así durante estos trozos no es un hueco del Wi-Fi: la red no da, y se manda comprimido un rato
const FULL = 45; // cerca de 1 s: se salta sonido hasta que se ponga al corriente
const PATIENT = 3; // en modo Música la tablet guarda más de un segundo: se espera más antes de comprimir o saltar
const SMALL_MS = 20_000;
const MAX_RESTARTS = 5;

export function createListen({ driver, store, restartMs = 300, silentMs = 10_000 }) {
  const sessions = new Map(); // sesión → { bin, wait, sent, acked, tight, smallUntil, skipping, state }
  let capture = null;
  let timer = null;
  let first = null; // espera del primer trozo: sin permiso de macOS no llega ninguno
  let restarts = 0;
  let parts = [];
  let size = 0;
  const allowed = () => store.getPolicy().allow.listen;

  function flush(rate) {
    const pcm = Buffer.concat(parts);
    const at = Date.now() - (pcm.length / 4 / rate) * 1000;
    parts = []; size = 0;
    let d = null;
    for (const [s, l] of sessions) {
      if (!l.bin) { // tablet con una versión anterior de la página
        if (s.buffered < MAX_BUFFERED) s.send({ k: 'audio', r: rate, d: d ??= pcm.toString('base64') });
        continue;
      }
      const waiting = l.sent - l.acked;
      l.tight = waiting >= TIGHT ? l.tight + 1 : 0;
      if (l.tight >= TIGHT_FOR * l.wait) l.smallUntil = Date.now() + SMALL_MS;
      l.skipping = waiting >= (l.skipping ? TIGHT : FULL * l.wait);
      if (l.skipping) continue;
      const small = Date.now() < l.smallUntil;
      l.state = small ? l.state ?? newSoundState() : null;
      s.sendBytes(packSound({ n: ++l.sent, at, rate, pcm, state: l.state }));
    }
  }
  function onPacket(rate, pcm) {
    restarts = 0;
    clearTimeout(first); first = null;
    parts.push(Buffer.from(pcm));
    size += pcm.length;
    if (size >= (rate * 4 * CHUNK_MS) / 1000) flush(rate);
  }
  function end(error) {
    const all = [...sessions.keys()];
    sessions.clear();
    stop();
    for (const s of all) s.send({ k: 'audio', end: true, error });
  }
  function start() {
    parts = []; size = 0;
    const mine = driver.captureAudio({
      onPacket: (rate, pcm) => { if (capture === mine) onPacket(rate, pcm); },
      onClose: ({ changed, error }) => {
        if (capture !== mine) return;
        capture = null;
        if (!sessions.size) return;
        // Cambió la salida de sonido (por ejemplo, se conectaron audífonos): se empieza de nuevo.
        if (changed && ++restarts <= MAX_RESTARTS) timer = setTimeout(() => { timer = null; if (sessions.size && !capture) start(); }, restartMs);
        else end(error || 'La computadora dejó de mandar el sonido');
      },
    });
    capture = mine;
    clearTimeout(first);
    first = setTimeout(() => end('No llega el sonido de la Mac. En la Mac, acepta el permiso o actívalo en Configuración del Sistema → Privacidad y seguridad → Grabación de pantalla y audio del sistema, y vuelve a tocar la tecla'), silentMs);
  }
  function stop() {
    clearTimeout(timer); timer = null;
    clearTimeout(first); first = null;
    const c = capture;
    capture = null;
    c?.stop();
  }

  return {
    add(session, { bin = false, music = false } = {}) {
      if (!allowed()) throw new ActionError('Esta computadora no permite escuchar su sonido. Actívalo en su panel.');
      const why = driver.captureAudio ? driver.captureProblem?.() : 'Por ahora solo se puede escuchar el sonido de una Mac';
      if (why) throw new ActionError(why);
      sessions.set(session, { bin, wait: music ? PATIENT : 1, sent: 0, acked: 0, tight: 0, smallUntil: 0, skipping: false, state: null });
      if (!capture && !timer) { restarts = 0; start(); }
    },
    ack(session, n) {
      const l = sessions.get(session);
      if (l && Number.isSafeInteger(n) && n > l.acked && n <= l.sent) l.acked = n;
    },
    remove(session) { if (sessions.delete(session) && !sessions.size) stop(); },
    policyChanged() { if (sessions.size && !allowed()) end('Se apagó el permiso para escuchar el sonido en el panel de la computadora'); },
    get active() { return Boolean(capture); },
    close() { sessions.clear(); stop(); },
  };
}
