// Controlador de prueba: registra las acciones en lugar de ejecutarlas. Se usa en las pruebas
// automáticas y con `controldeck --dry-run` para probar la tablet sin tocar la computadora.

export function createMockDriver({ os = 'mac' } = {}) {
  const calls = [];
  let clipboard = 'texto del portapapeles';
  let front = 'Simulado';
  const audio = { volume: 50, muted: false, micMuted: false };
  const rec = (name) => async (arg) => { calls.push({ name, arg }); };
  return {
    os,
    calls,
    hotkey: rec('hotkey'),
    text: rec('text'),
    open: rec('open'),
    media: async (cmd, value) => {
      calls.push({ name: 'media', arg: value === undefined ? cmd : { cmd, value } });
      if (cmd === 'mute') audio.muted = value ?? !audio.muted;
      if (cmd === 'micmute') audio.micMuted = value ?? !audio.micMuted;
    },
    power: rec('power'),
    runScript: rec('runScript'),
    frontmostApp: async () => front,
    setFrontmost(name) { front = name; },
    audio: async () => ({ ...audio }),
    setAudio(next) { Object.assign(audio, next); },
    nowPlaying: async () => ({ app: 'Simulado', title: 'Canción', artist: 'Artista', album: 'Disco', duration: 232, position: 107, playing: true }),
    battery: async () => ({ percent: 80, charging: true }),
    diskRoot: process.platform === 'win32' ? 'C:\\' : '/',
    memory: async () => 62,
    // Tráfico y procesos inventados que cambian solos, para ver moverse la pestaña Monitoreo.
    async system() {
      const t = Date.now() / 1000;
      const wave = (a, b) => a + b * Math.sin(t / 7);
      return {
        net: { rx: Math.round(t * 2_400_000 + 9_000_000 * Math.sin(t / 7)), tx: Math.round(t * 380_000) },
        gpu: wave(35, 20),
        procs: [
          { name: 'Safari', cpu: wave(9, 3), mem: 1.4e9 }, { name: 'Safari', cpu: 2, mem: 4e8 }, { name: 'Spotify', cpu: 3.2, mem: 6.2e8 },
          { name: 'Slack', cpu: 1.8, mem: 9.1e8 }, { name: 'Finder', cpu: 0.4, mem: 1.8e8 }, { name: 'Mail', cpu: 0.2, mem: 3.1e8 }, { name: 'Notas', cpu: 0.1, mem: 1.2e8 }, { name: 'Reloj', cpu: 0, mem: 4e7 },
        ],
      };
    },
    phones: [{ id: 'aa-bb-cc-00-11-22', name: 'Audífonos de prueba', connected: false }, { id: 'aa-bb-cc-00-11-33', name: 'Bocina de prueba', connected: false }],
    async headphones() { return this.phones.map((p) => ({ ...p })); },
    async toggleHeadphones(id) {
      calls.push({ name: 'headphones', arg: id });
      const p = this.phones.find((x) => x.id === id);
      if (!p) throw new Error('Esos audífonos no están emparejados con esta Mac');
      p.connected = !p.connected;
      return { connected: p.connected };
    },
    // Un tono suave, para probar "Escuchar aquí" sin capturar nada.
    captureAudio({ onPacket, onClose }) {
      const rate = 48000, n = 960;
      let t = 0;
      const started = Date.now();
      const timer = setInterval(() => {
        for (; t / rate * 1000 < Date.now() - started; t += n) {
          const pcm = Buffer.alloc(n * 4);
          for (let i = 0; i < n; i++) { const v = Math.round(3000 * Math.sin(2 * Math.PI * 440 * (t + i) / rate)); pcm.writeInt16LE(v, i * 4); pcm.writeInt16LE(v, i * 4 + 2); }
          onPacket(rate, pcm);
        }
      }, 20);
      this.endCapture = (r) => { clearInterval(timer); onClose(r); };
      return { stop: () => { clearInterval(timer); calls.push({ name: 'captureStop' }); } };
    },
    pointer: (ev) => { calls.push({ name: 'pointer', arg: ev }); },
    windows: [
      { id: '101:0', app: 'Safari', title: 'Correo — Bandeja de entrada', active: true, minimized: false, tabs: [
        { id: 't:101:7:0', title: 'Correo — Bandeja de entrada', host: 'mail.ejemplo.com', active: true },
        { id: 't:101:7:1', title: 'Calendario', host: 'calendario.ejemplo.com', active: false },
      ] },
      { id: '202:0', app: 'Notas', title: 'Ideas', active: false, minimized: true },
    ],
    async listWindows() { return this.windows; },
    windowDo: async (arg) => { calls.push({ name: 'window', arg }); },
    // Notificaciones: las pruebas agregan con pushNotification; --dry-run inventa una de vez en cuando.
    pending: [],
    badgeList: [{ app: 'Slack', count: '3' }],
    pushNotification(n) { this.pending.push(n); },
    async notifications(cursor) { const items = this.pending.splice(0); return { cursor: (cursor ?? 0) + items.length, items }; },
    async badges() { return this.badgeList; },
    idleMs: async () => 0,
    readClipboard: async () => clipboard,
    writeClipboard: async (t) => { calls.push({ name: 'writeClipboard', arg: t }); clipboard = t; },
    close() {},
  };
}
