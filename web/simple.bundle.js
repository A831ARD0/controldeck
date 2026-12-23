/* Generado con "npm run build:simple" a partir de web-simple/main.js. No editar a mano. */
(() => {
  var __defProp = Object.defineProperty;
  var __defProps = Object.defineProperties;
  var __getOwnPropDescs = Object.getOwnPropertyDescriptors;
  var __getOwnPropSymbols = Object.getOwnPropertySymbols;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __propIsEnum = Object.prototype.propertyIsEnumerable;
  var __pow = Math.pow;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __spreadValues = (a, b) => {
    for (var prop in b || (b = {}))
      if (__hasOwnProp.call(b, prop))
        __defNormalProp(a, prop, b[prop]);
    if (__getOwnPropSymbols)
      for (var prop of __getOwnPropSymbols(b)) {
        if (__propIsEnum.call(b, prop))
          __defNormalProp(a, prop, b[prop]);
      }
    return a;
  };
  var __spreadProps = (a, b) => __defProps(a, __getOwnPropDescs(b));
  var __async = (__this, __arguments, generator) => {
    return new Promise((resolve, reject) => {
      var fulfilled = (value) => {
        try {
          step(generator.next(value));
        } catch (e) {
          reject(e);
        }
      };
      var rejected = (value) => {
        try {
          step(generator.throw(value));
        } catch (e) {
          reject(e);
        }
      };
      var step = (x) => x.done ? resolve(x.value) : Promise.resolve(x.value).then(fulfilled, rejected);
      step((generator = generator.apply(__this, __arguments)).next());
    });
  };

  // shared/protocol.js
  var TAGS = {
    commit: "controldeck/v1/pair-commit",
    sas: "controldeck/v1/pair-sas",
    session: "controldeck/v1/session",
    fingerprint: "controldeck/v1/fingerprint"
  };
  function createProtocol(nacl) {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    function concat(...parts) {
      let len = 0;
      for (const p of parts) len += p.length;
      const out = new Uint8Array(len);
      let off = 0;
      for (const p of parts) {
        out.set(p, off);
        off += p.length;
      }
      return out;
    }
    function toB64(bytes) {
      let s = "";
      for (let i = 0; i < bytes.length; i += 32768) {
        s += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
      }
      return btoa(s);
    }
    function fromB64(str, expectedLen) {
      if (typeof str !== "string" || str.length > 8e6) throw new Error("base64 inválido");
      let bin;
      try {
        bin = atob(str);
      } catch (e) {
        throw new Error("base64 inválido");
      }
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      if (expectedLen !== void 0 && out.length !== expectedLen) throw new Error("longitud inválida");
      return out;
    }
    const tag = (name) => encoder.encode(TAGS[name]);
    const hash = (...parts) => nacl.hash(concat(...parts));
    function equal(a, b) {
      return a.length === b.length && a.length > 0 && nacl.verify(a, b);
    }
    function pairCommit(devicePub, rD) {
      return hash(tag("commit"), devicePub, rD).subarray(0, 32);
    }
    function pairSas(agentPub, devicePub, rA, rD) {
      const h = hash(tag("sas"), agentPub, devicePub, rA, rD);
      const n = (h[0] << 24 | h[1] << 16 | h[2] << 8 | h[3]) >>> 0;
      return String(n % 1e6).padStart(6, "0");
    }
    function fingerprint(pub) {
      const h = hash(tag("fingerprint"), pub);
      return Array.from(h.subarray(0, 6), (b) => b.toString(16).padStart(2, "0")).join("").replace(/(.{4})(?!$)/g, "$1-");
    }
    function deriveSessionKeys({ staticShared, ephShared, nS, nC }) {
      const h = hash(tag("session"), staticShared, ephShared, nS, nC);
      return { c2s: h.slice(0, 32), s2c: h.slice(32, 64) };
    }
    function seal(key, obj) {
      const nonce = nacl.randomBytes(24);
      const box = nacl.secretbox(encoder.encode(JSON.stringify(obj)), nonce, key);
      return { t: "m", n: toB64(nonce), c: toB64(box) };
    }
    function open(key, frame) {
      if (!frame || frame.t !== "m" || typeof frame.n !== "string" || typeof frame.c !== "string") return null;
      let nonce, box;
      try {
        nonce = fromB64(frame.n, 24);
        box = fromB64(frame.c);
      } catch (e) {
        return null;
      }
      const plain = nacl.secretbox.open(box, nonce, key);
      if (!plain) return null;
      try {
        return JSON.parse(decoder.decode(plain));
      } catch (e) {
        return null;
      }
    }
    function createChannel({ sendKey, recvKey }) {
      let sendSeq = 0;
      let recvSeq = 0;
      return {
        wrap(payload) {
          sendSeq += 1;
          return seal(sendKey, { s: sendSeq, p: payload });
        },
        unwrap(frame) {
          const inner = open(recvKey, frame);
          if (!inner || !Number.isSafeInteger(inner.s) || inner.s !== recvSeq + 1) return null;
          recvSeq = inner.s;
          return inner.p;
        },
        // Lo mismo para datos binarios (el sonido), sin pasarlos por texto: nonce y caja cifrada, con
        // el número de secuencia en los primeros 8 bytes. Comparten la secuencia con los demás.
        wrapBytes(bytes) {
          sendSeq += 1;
          const plain = new Uint8Array(8 + bytes.length);
          new DataView(plain.buffer).setFloat64(0, sendSeq, true);
          plain.set(bytes, 8);
          const nonce = nacl.randomBytes(24);
          return concat(nonce, nacl.secretbox(plain, nonce, sendKey));
        },
        unwrapBytes(frame) {
          if (frame.length < 24 + 16 + 8) return null;
          const plain = nacl.secretbox.open(frame.subarray(24), frame.subarray(0, 24), recvKey);
          if (!plain || new DataView(plain.buffer, plain.byteOffset, 8).getFloat64(0, true) !== recvSeq + 1) return null;
          recvSeq += 1;
          return plain.subarray(8);
        }
      };
    }
    return {
      concat,
      toB64,
      fromB64,
      equal,
      hash,
      randomBytes: (n) => nacl.randomBytes(n),
      boxKeyPair: () => nacl.box.keyPair(),
      sharedKey: (peerPub, mySecret) => nacl.box.before(peerPub, mySecret),
      pairCommit,
      pairSas,
      fingerprint,
      deriveSessionKeys,
      seal,
      open,
      createChannel
    };
  }

  // shared/client.js
  var REQUEST_TIMEOUT_MS = 15e3;
  function createAgentClient({ proto: proto2, WebSocketImpl, url, device, pinnedAgentPub = null, deviceName = "Tablet", onEvent = () => {
  } }) {
    let ws = null;
    let channel = null;
    let authed = false;
    let agentInfo = null;
    let pairingState = null;
    let closedByUser = false;
    let nextReq = 1;
    const pending = /* @__PURE__ */ new Map();
    const emit = (e) => {
      try {
        onEvent(e);
      } catch (err) {
        console.error(err);
      }
    };
    const sendClear = (obj) => ws && ws.readyState === 1 && ws.send(JSON.stringify(obj));
    function fail(code, message) {
      emit({ type: "status", status: "error", code, message });
      shutdown();
    }
    function shutdown() {
      channel = null;
      for (const { reject, timer } of pending.values()) {
        clearTimeout(timer);
        reject(new Error("Conexión cerrada"));
      }
      pending.clear();
      if (ws) {
        try {
          ws.close();
        } catch (e) {
        }
      }
    }
    function startAuth(hello, agentPub) {
      const eph = proto2.boxKeyPair();
      const nC = proto2.randomBytes(32);
      const nS = proto2.fromB64(hello.nS, 32);
      const ePubS = proto2.fromB64(hello.ePub, 32);
      const keys = proto2.deriveSessionKeys({
        staticShared: proto2.sharedKey(agentPub, device.sec),
        ephShared: proto2.sharedKey(ePubS, eph.secretKey),
        nS,
        nC
      });
      channel = proto2.createChannel({ sendKey: keys.c2s, recvKey: keys.s2c });
      sendClear({
        t: "auth",
        devicePub: proto2.toB64(device.pub),
        ePub: proto2.toB64(eph.publicKey),
        nC: proto2.toB64(nC),
        proof: channel.wrap({ k: "auth", nS: hello.nS })
      });
      emit({ type: "status", status: "authenticating" });
    }
    function onHello(hello) {
      let agentPub;
      try {
        agentPub = proto2.fromB64(hello.agentPub, 32);
        proto2.fromB64(hello.nS, 32);
        proto2.fromB64(hello.ePub, 32);
      } catch (e) {
        return fail("bad-hello", "Respuesta inválida del agente");
      }
      agentInfo = { id: hello.agentId, name: hello.name, os: hello.os, agentPub: hello.agentPub, fingerprint: proto2.fingerprint(agentPub) };
      emit({ type: "hello", info: agentInfo });
      if (pinnedAgentPub) {
        if (!proto2.equal(pinnedAgentPub, agentPub)) {
          return fail("identity-changed", "La identidad de la computadora cambió. Si no reinstalaste el agente, alguien podría estar suplantándola.");
        }
        return startAuth(hello, agentPub);
      }
      const rD = proto2.randomBytes(32);
      const state = { hello, agentPub, rD };
      pairingState = state;
      sendClear({ t: "pair-commit", cD: proto2.toB64(proto2.pairCommit(device.pub, rD)), name: String(deviceName).slice(0, 40) });
      emit({ type: "status", status: "pairing" });
    }
    function onClear(msg) {
      var _a, _b;
      switch (msg.t) {
        case "hello":
          return channel || agentInfo ? fail("protocol", "Saludo repetido") : onHello(msg);
        case "pair-reveal": {
          if (!pairingState || pairingState.rA) return fail("protocol", "Mensaje fuera de orden");
          let rA;
          try {
            rA = proto2.fromB64(msg.rA, 32);
          } catch (e) {
            return fail("protocol", "Mensaje inválido");
          }
          pairingState.rA = rA;
          sendClear({ t: "pair-open", devicePub: proto2.toB64(device.pub), rD: proto2.toB64(pairingState.rD) });
          const sas = proto2.pairSas(pairingState.agentPub, device.pub, rA, pairingState.rD);
          emit({ type: "status", status: "sas", sas });
          return;
        }
        case "pair-ok": {
          if (!pairingState || !pairingState.rA) return fail("protocol", "Mensaje fuera de orden");
          const { hello, agentPub } = pairingState;
          pairingState = null;
          emit({ type: "paired", agentPub: proto2.toB64(agentPub), info: agentInfo });
          return startAuth(hello, agentPub);
        }
        case "error":
          return fail(String((_a = msg.code) != null ? _a : "error"), String((_b = msg.message) != null ? _b : "Error del agente").slice(0, 300));
        default:
          return fail("protocol", "Mensaje desconocido");
      }
    }
    function onSealed(frame) {
      const payload = channel.unwrap(frame);
      if (!payload) return fail("tampered", "Mensaje alterado o repetido; conexión cerrada por seguridad");
      if (payload.k === "ready") {
        authed = true;
        emit({ type: "status", status: "ready", info: __spreadValues(__spreadValues({}, agentInfo), payload.agent) });
        return;
      }
      if (payload.k === "result" && pending.has(payload.reqId)) {
        const { resolve, timer } = pending.get(payload.reqId);
        clearTimeout(timer);
        pending.delete(payload.reqId);
        resolve(payload);
        return;
      }
      emit({ type: "message", payload });
    }
    return {
      get info() {
        return agentInfo;
      },
      get ready() {
        return authed && channel !== null && (ws == null ? void 0 : ws.readyState) === 1;
      },
      connect() {
        closedByUser = false;
        authed = false;
        agentInfo = null;
        pairingState = null;
        channel = null;
        emit({ type: "status", status: "connecting" });
        ws = new WebSocketImpl(url);
        ws.binaryType = "arraybuffer";
        ws.onmessage = (ev) => {
          if (ev.data instanceof ArrayBuffer) {
            const bytes = authed && (channel == null ? void 0 : channel.unwrapBytes(new Uint8Array(ev.data)));
            return bytes ? emit({ type: "message", payload: { k: "audio", bytes } }) : fail("tampered", "Mensaje alterado o repetido; conexión cerrada por seguridad");
          }
          let msg;
          try {
            msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
          } catch (e) {
            return fail("protocol", "Mensaje inválido");
          }
          if (msg && msg.t === "m") {
            if (!channel) return fail("protocol", "Mensaje cifrado antes de autenticar");
            return onSealed(msg);
          }
          onClear(msg != null ? msg : {});
        };
        ws.onclose = () => {
          channel = null;
          authed = false;
          for (const { reject, timer } of pending.values()) {
            clearTimeout(timer);
            reject(new Error("Conexión cerrada"));
          }
          pending.clear();
          emit({ type: "status", status: "closed", byUser: closedByUser });
        };
        ws.onerror = () => {
        };
      },
      close() {
        closedByUser = true;
        shutdown();
      },
      send(payload) {
        if (!authed || (ws == null ? void 0 : ws.readyState) !== 1) throw new Error("No conectado");
        ws.send(JSON.stringify(channel.wrap(payload)));
      },
      // timeoutMs: algunas peticiones tardan más (el asistente de IA puede tardar en cargar su modelo).
      request(payload, { timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
        if (!authed || (ws == null ? void 0 : ws.readyState) !== 1) return Promise.reject(new Error("No conectado"));
        const reqId = nextReq++;
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            pending.delete(reqId);
            reject(new Error("La computadora no respondió a tiempo"));
          }, timeoutMs);
          pending.set(reqId, { resolve, reject, timer });
          ws.send(JSON.stringify(channel.wrap(__spreadProps(__spreadValues({}, payload), { reqId }))));
        });
      }
    };
  }

  // shared/actions.js
  var LIMITS = {
    label: 40,
    text: 2e3,
    target: 2048,
    pages: 50,
    buttonsPerPage: 64,
    multiSteps: 32,
    delayMs: 1e4,
    imageBytes: 96 * 1024,
    deckBytes: 4 * 1024 * 1024
  };
  var HA_ONE_SHOT = ["scene", "script", "button", "input_button"];
  var MUTE_STATE = { mute: "muted", micmute: "micMuted" };
  var PUNCTUATION = [
    "minus",
    "equal",
    "comma",
    "period",
    "slash",
    "semicolon",
    "quote",
    "bracketleft",
    "bracketright",
    "backslash",
    "grave"
  ];
  var NAMED_KEYS = [
    "enter",
    "tab",
    "space",
    "escape",
    "backspace",
    "delete",
    "insert",
    "home",
    "end",
    "pageup",
    "pagedown",
    "up",
    "down",
    "left",
    "right",
    "printscreen",
    ...PUNCTUATION
  ];
  var haDomain = (entity) => String(entity != null ? entity : "").split(".")[0];
  function actionTypes(a) {
    if (a.type === "multi") return [...new Set(a.steps.map((s) => s.type))];
    if (a.type === "cycle") return [...new Set(a.steps.flatMap((s) => actionTypes(s.action)))];
    return [a.type];
  }
  function isDangerous(a) {
    return actionTypes(a).some((t) => t === "power" || t === "script");
  }

  // web/integrations.js
  var NAMES = { http: "HTTP", ha: "Home Assistant", obs: "OBS", twitch: "Twitch", discord: "Discord", calendar: "Calendario" };
  function integrationOf(a) {
    if (!a) return null;
    if (a.type === "stat") return ["ha", "twitch", "calendar"].includes(a.metric) ? a.metric : null;
    return ["http", "ha", "obs", "twitch", "discord"].includes(a.type) ? a.type : null;
  }
  function hasState(a) {
    if ((a == null ? void 0 : a.type) === "ha") return !HA_ONE_SHOT.includes(haDomain(a.entity));
    if ((a == null ? void 0 : a.type) === "obs") return a.op !== "replay";
    return (a == null ? void 0 : a.type) === "discord" || (a == null ? void 0 : a.type) === "headphones";
  }
  function keyState(a, data) {
    var _a;
    const off = (text = "Sin conexión") => ({ on: null, bad: false, text });
    if (a.type === "headphones") return data ? { on: data.connected, bad: false, text: data.connected ? "En la Mac" : "Toca para conectar" } : off("…");
    if (!data) return off();
    if (a.type === "ha") {
      const s = data[a.entity];
      if (!s) return off("…");
      if (s.on === null) return off("No disponible");
      const d = haDomain(a.entity);
      return { on: s.on, bad: false, text: d === "cover" ? s.on ? "Abierta" : "Cerrada" : d === "media_player" && s.state === "playing" ? "Reproduciendo" : s.on ? "Encendido" : "Apagado" };
    }
    if (!data.ready) return off(`${NAMES[a.type]} sin conexión`);
    if (a.type === "discord") {
      return a.op === "mute" ? { on: data.mute || data.deaf, bad: true, text: data.mute || data.deaf ? "Silenciado" : "Micrófono activo" } : { on: data.deaf, bad: true, text: data.deaf ? "Ensordecido" : "Con audio" };
    }
    switch (a.op) {
      case "scene":
        return { on: data.scene === a.name, bad: false, text: data.scene === a.name ? "Al aire" : "Escena" };
      case "stream":
        return { on: data.streaming, bad: true, text: data.streaming ? "En vivo" : "Sin transmitir" };
      case "record":
        return { on: data.recording, bad: true, text: data.paused ? "En pausa" : data.recording ? "Grabando" : "Sin grabar" };
      case "pause":
        return { on: data.paused, bad: false, text: data.paused ? "En pausa" : data.recording ? "Grabando" : "Sin grabar" };
      case "vcam":
        return { on: data.vcam, bad: false, text: data.vcam ? "Encendida" : "Apagada" };
      case "mute": {
        const m = (_a = data.mutes) == null ? void 0 : _a[a.name];
        return typeof m === "boolean" ? { on: m, bad: true, text: m ? "Silenciado" : "Con sonido" } : off("No existe en OBS");
      }
      default:
        return off("");
    }
  }
  var hour = (iso) => new Date(iso).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", hour12: false });
  function dayName(iso, now = /* @__PURE__ */ new Date()) {
    const d = new Date(iso);
    const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5);
    if (days <= 0) return "Hoy";
    return days === 1 ? "Mañana" : d.toLocaleDateString("es-MX", { weekday: "long" }).replace(/^./, (c) => c.toUpperCase());
  }
  var upcoming = (events, now = Date.now()) => (events != null ? events : []).filter((e) => new Date(e.end) > now || e.start === e.end && new Date(e.start) >= now);
  function eventTime(e, now = Date.now()) {
    if (e.allDay) return "Todo el día";
    return new Date(e.start) <= now ? `Ahora, hasta ${hour(e.end)}` : hour(e.start);
  }
  function statValue(a, data) {
    var _a, _b;
    if (!data) return "—";
    if (a.metric === "twitch") return data.live ? `${data.viewers}` : "Fuera del aire";
    if (a.metric === "ha") {
      const s = data[a.entity];
      return !s ? "—" : (_a = { on: "Encendido", off: "Apagado", unavailable: "No disponible", unknown: "—" }[s.state]) != null ? _a : [s.state, s.unit].filter(Boolean).join(" ");
    }
    const next = (_b = upcoming(data).find((e) => !e.allDay)) != null ? _b : upcoming(data)[0];
    if (!next) return "Nada próximo";
    const day = dayName(next.start);
    return `${day === "Hoy" ? "" : `${day} `}${eventTime(next).split(",")[0]} · ${next.title}`;
  }

  // web/connections.js
  var proto = createProtocol(window.nacl);
  var STORE = { device: "cd.device", agents: "cd.agents", name: "cd.name", cycle: "cd.cycle" };
  var STOP_CODES = /* @__PURE__ */ new Set(["identity-changed", "pair-rejected", "pair-expired", "pair-busy", "rate-limited", "not-paired", "pair-commit"]);
  function load(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch (e) {
      return fallback;
    }
  }
  function save(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
    }
  }
  function loadDevice() {
    const stored = load(STORE.device, null);
    if ((stored == null ? void 0 : stored.pub) && (stored == null ? void 0 : stored.sec)) {
      try {
        return { pub: proto.fromB64(stored.pub, 32), sec: proto.fromB64(stored.sec, 32) };
      } catch (e) {
      }
    }
    const kp = proto.boxKeyPair();
    save(STORE.device, { pub: proto.toB64(kp.publicKey), sec: proto.toB64(kp.secretKey) });
    return { pub: kp.publicKey, sec: kp.secretKey };
  }
  function createConnections({ onChange, onDeck, onToast, onNotifs = () => {
  }, onWindows = () => {
  }, onMonitor = () => {
  }, onAudio = () => {
  } }) {
    var _a;
    const device = loadDevice();
    const homeUrl = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
    let deviceName = (_a = load(STORE.name, null)) != null ? _a : defaultName();
    let agents = load(STORE.agents, []).filter((a) => a && typeof a.url === "string");
    if (!agents.some((a) => a.url === homeUrl)) agents.unshift({ key: "home", url: homeUrl, name: location.hostname, home: true, agentPub: null });
    for (const a of agents) a.home = a.url === homeUrl;
    const live = /* @__PURE__ */ new Map();
    const cycleState = load(STORE.cycle, {});
    let wantsNow = { music: false, audio: false, ha: [], twitch: false, calendar: false };
    const persist = () => save(STORE.agents, agents.map(({ key, url, name, os, id, agentPub, macs }) => ({ key, url, name, os, id, agentPub, macs })));
    persist();
    function defaultName() {
      const ua = navigator.userAgent;
      if (/iPad/.test(ua) || /Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return "iPad";
      if (/Android/.test(ua)) return /Mobile/.test(ua) ? "Celular Android" : "Tablet Android";
      if (/iPhone/.test(ua)) return "iPhone";
      return "Tablet";
    }
    function homeLive() {
      const h = agents.find((a) => a.home);
      return h ? live.get(h.key) : void 0;
    }
    function keyFor(a) {
      var _a2;
      return (_a2 = a.key) != null ? _a2 : a.key = Math.random().toString(36).slice(2, 10);
    }
    function connect(a) {
      var _a2;
      const key = keyFor(a);
      const prev = live.get(key);
      if (prev == null ? void 0 : prev.client) prev.client.close();
      clearTimeout(prev == null ? void 0 : prev.timer);
      const entry = { client: null, status: "connecting", sas: null, error: null, state: null, retry: (_a2 = prev == null ? void 0 : prev.retry) != null ? _a2 : 0, timer: null };
      live.set(key, entry);
      entry.client = createAgentClient({
        proto,
        WebSocketImpl: WebSocket,
        url: a.url,
        device,
        deviceName,
        pinnedAgentPub: a.agentPub ? proto.fromB64(a.agentPub, 32) : null,
        onEvent: (e) => handleEvent(a, entry, e)
      });
      entry.client.connect();
      onChange();
    }
    function handleEvent(a, entry, e) {
      var _a2, _b2, _c, _d, _e, _f;
      if (live.get(a.key) !== entry) return;
      if (e.type === "hello") {
        a.id = e.info.id;
        a.name = e.info.name;
        a.os = e.info.os;
        a.fingerprint = e.info.fingerprint;
        persist();
      } else if (e.type === "paired") {
        a.agentPub = e.agentPub;
        persist();
        onToast(`Emparejada con ${a.name}`);
      } else if (e.type === "status") {
        entry.status = e.status;
        if (e.status === "sas") entry.sas = e.sas;
        if (e.status === "ready") {
          entry.sas = null;
          entry.error = null;
          entry.retry = 0;
          const twin = agents.find((x) => {
            var _a3;
            return x !== a && x.id && x.id === a.id && ((_a3 = live.get(x.key)) == null ? void 0 : _a3.status) === "ready";
          });
          if (twin) {
            const drop = a.home ? twin : a;
            setTimeout(() => api.remove(drop.key), 0);
            if (drop === a) return;
          }
          if (Array.isArray((_a2 = e.info) == null ? void 0 : _a2.macs) && e.info.macs.length) {
            a.macs = e.info.macs.slice(0, 4);
            persist();
          }
          a.ai = ((_b2 = e.info) == null ? void 0 : _b2.ai) === true;
          entry.client.send(__spreadValues({ k: "state.want" }, wantsNow));
          if (a.home) refreshDeck();
          entry.notifs = ((_c = e.info) == null ? void 0 : _c.notifs) === true;
          if (entry.notifs) entry.client.request({ k: "notifs.get" }).then((r) => {
            if (r.ok) onNotifs(a.key, r.items, r.badges, true);
          }).catch(() => {
          });
        }
        if (e.status === "error") entry.error = { code: e.code, message: e.message };
        if (e.status === "closed" && !e.byUser) {
          const stop = entry.error && STOP_CODES.has(entry.error.code);
          if (!stop) {
            entry.retry = Math.min(entry.retry + 1, 6);
            const delay = ((_d = entry.error) == null ? void 0 : _d.code) === "pair-closed" ? 3e3 : Math.min(15e3, 500 * __pow(2, entry.retry));
            entry.timer = setTimeout(() => {
              if (live.get(a.key) === entry) connect(a);
            }, delay);
          }
        }
      } else if (e.type === "message") {
        const p = e.payload;
        if (p.k === "state") entry.state = { app: p.app, idleMs: p.idleMs, cpu: p.cpu, ram: p.ram, volume: p.volume, muted: p.muted, micMuted: p.micMuted, battery: p.battery, music: p.music, track: p.track, at: Date.now() };
        if (p.k === "state") {
          (_e = entry.history) != null ? _e : entry.history = { cpu: [], ram: [] };
          for (const m of ["cpu", "ram"]) if (typeof p[m] === "number") {
            entry.history[m].push(p[m]);
            if (entry.history[m].length > 60) entry.history[m].shift();
          }
        }
        if (p.k === "audio") return void onAudio(a.key, p);
        if (p.k === "phones" && Array.isArray(p.list)) entry.phones = p.list;
        if (p.k === "integ" && Array.isArray(p.list)) entry.integ = { list: p.list, data: (_f = p.data) != null ? _f : {} };
        if (p.k === "deck" && a.home) onDeck(p.deck);
        if (p.k === "notifs" && Array.isArray(p.items)) onNotifs(a.key, p.items, null, false);
        if (p.k === "badges" && Array.isArray(p.badges)) onNotifs(a.key, null, p.badges, false);
        if (p.k === "windows") return void onWindows(a.key, p);
        if (p.k === "monitor") return void onMonitor(a.key, p);
      }
      onChange();
    }
    function refreshDeck() {
      return __async(this, null, function* () {
        const home = homeLive();
        try {
          const r = yield home.client.request({ k: "deck.get" });
          if (r.ok) onDeck(r.deck);
        } catch (err) {
          onToast(err.message, true);
        }
      });
    }
    function focusAgent() {
      var _a2, _b2;
      let best = null;
      for (const a of agents) {
        const l = live.get(a.key);
        if ((l == null ? void 0 : l.status) !== "ready") continue;
        const idle = ((_a2 = l.state) == null ? void 0 : _a2.idleMs) == null ? Number.POSITIVE_INFINITY : l.state.idleMs + (Date.now() - l.state.at);
        if (!best || idle < best.idle) best = { a, idle };
      }
      return (_b2 = best == null ? void 0 : best.a) != null ? _b2 : null;
    }
    function resolveTargets(target) {
      var _a2;
      if (target === "all") return agents.filter((a2) => {
        var _a3;
        return ((_a3 = live.get(a2.key)) == null ? void 0 : _a3.status) === "ready";
      });
      if (target === "focus") {
        const f = focusAgent();
        return f ? [f] : [];
      }
      const a = agents.find((x) => x.id === target);
      return a && ((_a2 = live.get(a.key)) == null ? void 0 : _a2.status) === "ready" ? [a] : [];
    }
    function integrationAgent(kind, target) {
      var _a2, _b2;
      const ready = agents.filter((a) => {
        var _a3;
        return ((_a3 = live.get(a.key)) == null ? void 0 : _a3.status) === "ready";
      });
      if (target && target !== "focus" && target !== "all") return (_a2 = ready.find((a) => a.id === target)) != null ? _a2 : null;
      const focus = focusAgent();
      const rank = (a) => (a === focus && kind !== "http" ? 2 : 0) + (a.home ? 1 : 0);
      return (_b2 = ready.filter((a) => {
        var _a3;
        return kind === "http" || ((_a3 = live.get(a.key).integ) == null ? void 0 : _a3.list.includes(kind));
      }).sort((x, y) => rank(y) - rank(x))[0]) != null ? _b2 : null;
    }
    function phonesAgent(id, target) {
      var _a2, _b2;
      const macs = agents.filter((a) => {
        var _a3;
        return ((_a3 = live.get(a.key)) == null ? void 0 : _a3.status) === "ready" && a.os === "mac";
      });
      if (target && target !== "focus" && target !== "all") return (_a2 = macs.find((a) => a.id === target)) != null ? _a2 : null;
      const focus = focusAgent();
      const rank = (a) => {
        var _a3;
        return (id && ((_a3 = live.get(a.key).phones) == null ? void 0 : _a3.some((p) => p.id === id)) ? 4 : 0) + (a === focus ? 2 : 0) + (a.home ? 1 : 0);
      };
      return (_b2 = macs.sort((x, y) => rank(y) - rank(x))[0]) != null ? _b2 : null;
    }
    queueMicrotask(() => {
      for (const a of agents) connect(a);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      for (const a of agents) {
        const l = live.get(a.key);
        if (l && l.status === "closed" && !(l.error && STOP_CODES.has(l.error.code))) {
          l.retry = 0;
          connect(a);
        }
      }
    });
    const api = {
      get deviceName() {
        return deviceName;
      },
      setDeviceName(n) {
        deviceName = String(n).trim().slice(0, 40) || defaultName();
        save(STORE.name, deviceName);
      },
      get deviceFingerprint() {
        return proto.fingerprint(device.pub);
      },
      list: () => agents.map((a) => {
        var _a2;
        return __spreadProps(__spreadValues({}, a), { live: (_a2 = live.get(a.key)) != null ? _a2 : { status: "closed" } });
      }),
      focusAgent,
      reconnect(key) {
        const a = agents.find((x) => x.key === key);
        if (a) {
          const l = live.get(key);
          if (l) {
            l.retry = 0;
            l.error = null;
          }
          connect(a);
        }
      },
      repair(key) {
        const a = agents.find((x) => x.key === key);
        if (a) {
          a.agentPub = null;
          persist();
          const l = live.get(key);
          if (l) l.error = null;
          connect(a);
        }
      },
      remove(key) {
        var _a2, _b2;
        const a = agents.find((x) => x.key === key);
        if (!a || a.home) return;
        (_a2 = live.get(key)) == null ? void 0 : _a2.client.close();
        clearTimeout((_b2 = live.get(key)) == null ? void 0 : _b2.timer);
        live.delete(key);
        agents = agents.filter((x) => x.key !== key);
        persist();
        onChange();
      },
      // Acepta "192.168.1.20", "192.168.1.20:4455", "mi-pc.tail123.ts.net" o una URL completa.
      // Si esta página se abrió por HTTPS (Tailscale), las demás computadoras también deben ir por wss.
      addressToUrl(input) {
        const v = String(input).trim();
        const secure = location.protocol === "https:";
        if (/^wss?:\/\//i.test(v) || /^https?:\/\//i.test(v)) {
          const u = new URL(v.replace(/^http/i, "ws"));
          return `${u.protocol}//${u.host}/ws`;
        }
        if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(v)) throw new Error("Escribe la dirección como 192.168.1.20 o mi-pc.tailnet.ts.net");
        if (secure || /\.ts\.net(:|$)/i.test(v)) return `wss://${v.includes(":") ? v : `${v}:4443`}/ws`;
        return `ws://${v.includes(":") ? v : `${v}:4455`}/ws`;
      },
      add(url) {
        if (agents.some((a2) => a2.url === url)) return onToast("Esa computadora ya está agregada", true);
        const a = { url, name: new URL(url.replace(/^ws/, "http")).hostname, home: false, agentPub: null };
        keyFor(a);
        agents.push(a);
        persist();
        connect(a);
      },
      discover() {
        return __async(this, null, function* () {
          var _a2;
          const home = homeLive();
          if ((home == null ? void 0 : home.status) !== "ready") throw new Error("Primero conecta con esta computadora");
          const r = yield home.client.request({ k: "agents.list" });
          const secure = location.protocol === "https:";
          return ((_a2 = r.agents) != null ? _a2 : []).filter((p) => !agents.some((a) => p.id && a.id === p.id || a.url === p.url) && (!secure || p.url.startsWith("wss://")));
        });
      },
      saveDeck(deck2) {
        return __async(this, null, function* () {
          const home = homeLive();
          if ((home == null ? void 0 : home.status) !== "ready") throw new Error("No hay conexión con la computadora principal");
          const r = yield home.client.request({ k: "deck.save", deck: deck2 });
          if (!r.ok) throw new Error(r.error);
          onDeck(r.deck);
        });
      },
      // Despierta una computadora dormida pidiéndoselo a otra que esté conectada.
      wake(agentId) {
        return __async(this, null, function* () {
          var _a2;
          const target = agents.find((a) => a.id === agentId || a.key === agentId);
          if (!target) throw new Error("Esa computadora ya no está en la lista");
          if (!((_a2 = target.macs) == null ? void 0 : _a2.length)) throw new Error(`Conecta ${target.name} al menos una vez para poder encenderla después`);
          const helpers = agents.filter((a) => {
            var _a3;
            return a !== target && ((_a3 = live.get(a.key)) == null ? void 0 : _a3.status) === "ready";
          }).sort((a, b) => Number(b.home) - Number(a.home));
          if (helpers.length === 0) throw new Error("Necesito otra computadora encendida en la misma red para mandar la señal");
          const r = yield live.get(helpers[0].key).client.request({ k: "wake", macs: target.macs });
          if (!r.ok) throw new Error(r.error);
          return [{ agent: target, ok: true }];
        });
      },
      // Pasa lo copiado de una computadora a otra(s) y, si se pide, lo pega.
      transferClipboard(action) {
        return __async(this, null, function* () {
          const ready = agents.filter((a) => {
            var _a2;
            return ((_a2 = live.get(a.key)) == null ? void 0 : _a2.status) === "ready";
          });
          const source = action.from === "focus" ? focusAgent() : ready.find((a) => a.id === action.from);
          if (!source) throw new Error("La computadora de origen no está conectada");
          const targets = action.to === "others" || action.to === "all" ? ready.filter((a) => a !== source) : ready.filter((a) => a.id === action.to && a !== source);
          if (targets.length === 0) throw new Error("Conecta otra computadora para recibir lo copiado");
          const got = yield live.get(source.key).client.request({ k: "clipboard.get" });
          if (!got.ok) throw new Error(`${source.name}: ${got.error}`);
          return Promise.all(targets.map((a) => __async(null, null, function* () {
            try {
              return __spreadValues({ agent: a }, yield live.get(a.key).client.request({ k: "clipboard.set", text: got.text, paste: action.paste }));
            } catch (err) {
              return { agent: a, ok: false, error: err.message };
            }
          })));
        });
      },
      // Ejecuta un botón en su destino. Devuelve el resultado por computadora.
      // Teclas de varios estados: el paso que toca se recuerda en esta tablet.
      cycleIndex(button) {
        var _a2, _b2, _c, _d;
        const n = (_c = (_b2 = (_a2 = button.action) == null ? void 0 : _a2.steps) == null ? void 0 : _b2.length) != null ? _c : 0;
        const i = (_d = cycleState[button.id]) != null ? _d : 0;
        return n ? i % n : 0;
      },
      // Volumen exacto en la(s) computadora(s) de destino.
      setVolume(button, value) {
        return __async(this, null, function* () {
          const targets = resolveTargets(button.target);
          if (targets.length === 0) throw new Error("No hay ninguna computadora conectada");
          return Promise.all(targets.map((a) => __async(null, null, function* () {
            return __spreadValues({ agent: a }, yield live.get(a.key).client.request({ k: "action.run", action: { type: "media", cmd: "setvolume", value } }));
          })));
        });
      },
      // Movimiento del touchpad: se manda sin esperar respuesta, a la primera computadora de destino.
      pointer(button, ev) {
        const a = resolveTargets(button.target)[0];
        const l = a && live.get(a.key);
        if (!(l == null ? void 0 : l.client.ready)) return false;
        l.client.send(__spreadValues({ k: "pointer" }, ev));
        return true;
      },
      // Le dice a cada computadora qué datos opcionales necesita esta tablet (por ahora, la música).
      setWants(wants) {
        wantsNow = wants;
        for (const a of agents) {
          const l = live.get(a.key);
          if ((l == null ? void 0 : l.status) === "ready") l.client.send(__spreadValues({ k: "state.want" }, wants));
        }
      },
      // Petición a una computadora concreta (por ejemplo, sus automatizaciones).
      homeReady: () => {
        var _a2;
        return ((_a2 = homeLive()) == null ? void 0 : _a2.status) === "ready";
      },
      ask(key, payload) {
        return __async(this, null, function* () {
          var _a2;
          const l = live.get(key);
          if ((l == null ? void 0 : l.status) !== "ready") throw new Error("Esa computadora no está conectada");
          const r = yield l.client.request(payload);
          if (!r.ok) throw new Error((_a2 = r.error) != null ? _a2 : "La computadora no respondió");
          return r;
        });
      },
      // Lo que no depende de una computadora concreta (el clima) se pide a la principal.
      askHome: (payload) => {
        var _a2;
        return api.ask((_a2 = agents.find((a) => a.home)) == null ? void 0 : _a2.key, payload);
      },
      // Mensaje sin respuesta (por ejemplo, empezar o dejar de seguir las ventanas en vivo).
      sendTo(key, payload) {
        const l = live.get(key);
        if ((l == null ? void 0 : l.status) === "ready") {
          try {
            l.client.send(payload);
          } catch (e) {
          }
        }
      },
      requestTo(key, payload) {
        return __async(this, null, function* () {
          const l = live.get(key);
          if ((l == null ? void 0 : l.status) !== "ready") throw new Error("Esa computadora no está conectada");
          const r = yield l.client.request(payload);
          if (!r.ok) throw new Error(r.error);
          return r;
        });
      },
      // Computadora con el asistente de IA configurado (de preferencia la principal).
      aiAgent() {
        var _a2;
        return (_a2 = agents.filter((a) => {
          var _a3;
          return a.ai && ((_a3 = live.get(a.key)) == null ? void 0 : _a3.status) === "ready";
        }).sort((x, y) => Number(y.home) - Number(x.home))[0]) != null ? _a2 : null;
      },
      suggest(prompt) {
        return __async(this, null, function* () {
          var _a2, _b2;
          const a = this.aiAgent();
          if (!a) throw new Error("Ninguna computadora conectada tiene el asistente de IA configurado");
          const os = (_b2 = (_a2 = focusAgent()) == null ? void 0 : _a2.os) != null ? _b2 : a.os;
          const r = yield live.get(a.key).client.request({ k: "ai.suggest", prompt, os }, { timeoutMs: 15e4 });
          if (!r.ok) throw new Error(r.error);
          return r.button;
        });
      },
      // Datos en vivo de una integración para una tecla (null si nadie la tiene configurada).
      integFor(kind, target) {
        var _a2, _b2, _c;
        const a = integrationAgent(kind, target);
        return (_c = a && ((_b2 = (_a2 = live.get(a.key).integ) == null ? void 0 : _a2.data) == null ? void 0 : _b2[kind])) != null ? _c : null;
      },
      // Listas para elegir en el editor: dispositivos, escenas, credenciales…
      integOptions(list, target) {
        return __async(this, null, function* () {
          var _a2;
          if (list === "phones") {
            const mac = phonesAgent(null, target);
            if (!mac) throw new Error("Conecta una Mac (o elígela arriba, en “Dónde se ejecuta”) para ver sus audífonos");
            return (yield api.ask(mac.key, { k: "phones.list" })).list;
          }
          const kind = (_a2 = { sensor: "ha", scene: "obs", mute: "obs" }[list]) != null ? _a2 : list;
          const a = integrationAgent(kind, target);
          if (!a) throw new Error(`${NAMES[kind]} no está configurado. Hazlo en el panel de tu computadora, en Integraciones.`);
          return (yield api.ask(a.key, { k: "integ.options", kind: list })).options;
        });
      },
      // Datos que esta tablet necesita seguir de cerca, según las teclas que tiene.
      wantsOf(d) {
        const actions = d.pages.flatMap ? d.pages.flatMap((p) => p.buttons.map((b) => b.action)) : [].concat(...d.pages.map((p) => p.buttons.map((b) => b.action)));
        const stat = (m) => actions.some((x) => x.type === "stat" && x.metric === m);
        return {
          music: stat("music"),
          phones: actions.some((x) => x.type === "headphones"),
          audio: actions.some((x) => x.type === "volume" || x.type === "media" && MUTE_STATE[x.cmd]),
          ha: actions.filter((x) => x.type === "ha" || x.type === "stat" && x.metric === "ha").map((x) => x.entity),
          twitch: stat("twitch"),
          calendar: stat("calendar")
        };
      },
      // Estado de una tecla que depende de otro servicio: una integración o unos audífonos.
      dataFor(button) {
        var _a2, _b2;
        const a = button.action;
        if (a.type !== "headphones") return api.integFor(a.type, button.target);
        const mac = phonesAgent(a.device, button.target);
        return (_b2 = mac && ((_a2 = live.get(mac.key).phones) == null ? void 0 : _a2.find((p) => p.id === a.device))) != null ? _b2 : null;
      },
      // Computadora cuyo sonido se escucha con una tecla.
      listenAgent: (target) => {
        var _a2;
        return target === "focus" || target === "all" ? phonesAgent(null, target) : (_a2 = resolveTargets(target)[0]) != null ? _a2 : null;
      },
      stateFor(target) {
        var _a2, _b2;
        const a = resolveTargets(target)[0];
        const l = a && live.get(a.key);
        return a ? { agent: a, state: (_a2 = l == null ? void 0 : l.state) != null ? _a2 : null, history: (_b2 = l == null ? void 0 : l.history) != null ? _b2 : null } : null;
      },
      // Estado real del silencio (cmd: "mute" o "micmute"): true, false, o null si no se sabe. Con
      // varias computadoras solo cuenta como silenciado si lo están todas.
      mutedFor(target, cmd) {
        const known = resolveTargets(target).map((a) => {
          var _a2, _b2;
          return (_b2 = (_a2 = live.get(a.key)) == null ? void 0 : _a2.state) == null ? void 0 : _b2[MUTE_STATE[cmd]];
        }).filter((v) => typeof v === "boolean");
        return known.length ? known.every(Boolean) : null;
      },
      // ask(texto, tipo): pregunta de una secuencia; devuelve la respuesta, o false para cancelar.
      run(_0, _1) {
        return __async(this, arguments, function* (button, { confirm, ask = () => __async(null, null, function* () {
          return false;
        }) }) {
          var _a2, _b2, _c, _d;
          const type = (_a2 = button.action) == null ? void 0 : _a2.type;
          if (type === "clipboard") return this.transferClipboard(button.action);
          if (type === "wake") return this.wake(button.action.agent);
          if (type === "stat" || type === "volume" || type === "touchpad" || type === "windows" || type === "listen") return [];
          if (type === "cycle") {
            const i = this.cycleIndex(button);
            const results = yield this.run(__spreadProps(__spreadValues({}, button), { action: button.action.steps[i].action }), { confirm, ask });
            if (results.length && results.every((r) => r.ok)) {
              cycleState[button.id] = (i + 1) % button.action.steps.length;
              save(STORE.cycle, cycleState);
            }
            return results;
          }
          const integ = integrationOf(button.action);
          let targets;
          if (integ) {
            const a = integrationAgent(integ, button.target);
            if (!a) throw new Error(`${NAMES[integ]} no está configurado en ninguna computadora conectada. Hazlo en su panel, en Integraciones.`);
            targets = [a];
          } else if (type === "headphones") {
            const mac = phonesAgent(button.action.device, button.target);
            if (!mac) throw new Error("Los audífonos se conectan a una Mac y no hay ninguna conectada");
            targets = [mac];
          } else targets = resolveTargets(button.target);
          if (targets.length === 0) throw new Error(button.target === "focus" || button.target === "all" ? "No hay ninguna computadora conectada" : "La computadora de este botón no está conectada");
          let confirmed = false;
          if (isDangerous(button.action)) {
            confirmed = yield confirm(`¿Ejecutar "${button.label || "esta acción"}" en ${targets.map((t) => t.name).join(", ")}?`);
            if (!confirmed) return [];
          }
          let action = button.action;
          if (type === "obs" && action.op === "stream" && ((_d = (_c = (_b2 = live.get(targets[0].key).integ) == null ? void 0 : _b2.data) == null ? void 0 : _c.obs) == null ? void 0 : _d.streaming) && !(yield confirm("Vas a terminar la transmisión en vivo. ¿Continuar?"))) return [];
          if (type === "multi" && action.steps.some((s) => s.type === "ask")) {
            const steps = [];
            for (const s of action.steps) {
              if (s.type !== "ask") {
                steps.push(s);
                continue;
              }
              const answer = yield ask(s.text, s.kind);
              if (answer === false || answer === "" || answer == null) return [];
              steps.push(__spreadProps(__spreadValues({}, s), { answer }));
            }
            action = __spreadProps(__spreadValues({}, action), { steps });
          }
          if (type === "media" && MUTE_STATE[action.cmd] && targets.length > 1) action = __spreadProps(__spreadValues({}, action), { value: this.mutedFor(button.target, action.cmd) !== true });
          return Promise.all(targets.map((a) => __async(this, null, function* () {
            try {
              let r = yield live.get(a.key).client.request({ k: "action.run", action, confirmed }, { timeoutMs: type === "multi" || type === "headphones" || integ ? 6e4 : 15e3 });
              if (!r.ok && r.needsConfirm && !confirmed) {
                if (yield confirm(`${a.name} pide confirmar "${button.label || "esta acción"}". ¿Continuar?`)) {
                  r = yield live.get(a.key).client.request({ k: "action.run", action, confirmed: true });
                } else return { agent: a, ok: false, error: "Cancelado" };
              }
              return __spreadValues({ agent: a }, r);
            } catch (err) {
              return { agent: a, ok: false, error: err.message };
            }
          })));
        });
      }
    };
    return api;
  }

  // web-simple/main.js
  var $ = (id) => document.getElementById(id);
  var LINE = { mic: "🎙️", camera: "📹", volume: "🔊", voloff: "🔇", phones: "🎧", music: "🎵", play: "▶️", pause: "⏸️", prev: "⏮️", next: "⏭️", live: "📡", film: "🎬", record: "⏺️", image: "🖼️", moon: "🌙", sun: "☀️", power: "⏻", lock: "🔒", bolt: "⚡", bell: "🔔", globe: "🌐", mail: "📧", chat: "💬", date: "📅", clock: "🕒", home: "🏠", folder: "📁", search: "🔎", edit: "✏️", check: "✅", close: "✖️", plus: "➕", trash: "🗑️", repeat: "🔁", star: "⭐", code: "💻", layers: "🗂️", laptop: "💻", grid: "🔲" };
  var UNSUPPORTED = { touchpad: 1, windows: 1, listen: 1 };
  var deck = null;
  var pageId = null;
  var cells = [];
  var shownSas = null;
  try {
    pageId = localStorage.getItem("cd.page");
  } catch (e) {
  }
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }
  function clear(n) {
    while (n.firstChild) n.removeChild(n.firstChild);
  }
  var toastTimer;
  function toast(m, bad) {
    const t = $("toast");
    t.textContent = m;
    t.style.background = bad ? "#c62828" : "#2e7d32";
    t.style.display = "block";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      t.style.display = "none";
    }, 3500);
  }
  function dialog(message, { input, ok = "Sí", cancel = "No", big } = {}) {
    const d = $("dialog");
    clear(d);
    d.appendChild(el("div", "", message));
    if (big) d.appendChild(el("b", "", big));
    let field = null;
    if (input) {
      field = el("input");
      field.type = "text";
      field.maxLength = 500;
      d.appendChild(field);
    }
    d.style.display = "block";
    if (field) field.focus();
    return new Promise((resolve) => {
      const end = (v) => {
        d.style.display = "none";
        resolve(v);
      };
      if (big) return;
      const no = el("button", "", cancel);
      no.onclick = () => end(false);
      const yes = el("button", "main", ok);
      yes.onclick = () => end(field ? field.value.trim() || false : true);
      d.appendChild(no);
      d.appendChild(yes);
    });
  }
  var page = () => deck ? deck.pages.filter((p) => p.id === pageId)[0] || deck.pages[0] : null;
  function ink(hex) {
    const n = parseInt((hex || "#3e63dd").slice(1), 16);
    return ((n >> 16) * 299 + (n >> 8 & 255) * 587 + (n & 255) * 114) / 1e3 > 165 ? "#111" : "#fff";
  }
  function look(b) {
    const a = b.action;
    if (a.type === "media" && MUTE_STATE[a.cmd]) {
      const m = conns.mutedFor(b.target, a.cmd);
      return [m, true, m === null ? "" : m ? "Silenciado" : "Activo"];
    }
    if (hasState(a)) {
      const s2 = keyState(a, conns.dataFor(b));
      return [s2.on, s2.bad, s2.text];
    }
    if (a.type === "cycle") {
      const s2 = a.steps[conns.cycleIndex(b)];
      return [null, false, s2.label || ""];
    }
    if (a.type === "volume") {
      const v2 = conns.stateFor(b.target);
      return [null, false, v2 && v2.state && v2.state.volume != null ? `${v2.state.volume} %` : ""];
    }
    if (a.type !== "stat") return [null, false, UNSUPPORTED[a.type] ? "En la app completa" : ""];
    if (integrationOf(a)) return [null, false, statValue(a, conns.integFor(a.metric, b.target))];
    if (a.metric === "clock") {
      const d = /* @__PURE__ */ new Date();
      return [null, false, `${d.getHours()}:${`0${d.getMinutes()}`.slice(-2)}`];
    }
    const v = conns.stateFor(b.target);
    const s = v && v.state;
    if (!s) return [null, false, "—"];
    return [null, false, a.metric === "cpu" || a.metric === "ram" ? `${s[a.metric]} %` : a.metric === "battery" ? s.battery ? `${s.battery.percent} %` : "Sin batería" : a.metric === "app" ? s.app || "—" : a.metric === "music" ? s.music || "Nada sonando" : "En la app completa"];
  }
  function update() {
    cells.forEach(({ b, cell, sub }) => {
      const [on, bad, text] = look(b);
      cell.className = `k${on ? bad ? " bad" : " on" : ""}`;
      if (sub.textContent !== text) sub.textContent = text;
    });
    const list = conns.list();
    const ready = list.filter((a) => a.live.status === "ready");
    $("status").textContent = ready.length ? ready.map((a) => a.name).join(" · ") : "Sin conexión. Se reconecta solo.";
    const pairing = list.filter((a) => a.live.status === "sas" && a.live.sas)[0];
    const sas = pairing ? pairing.live.sas : null;
    if (sas !== shownSas) {
      if (sas) dialog("En la computadora, revisa que el código sea este y aprueba:", { big: sas });
      else if (shownSas) $("dialog").style.display = "none";
      shownSas = sas;
    }
  }
  function press(b, cell) {
    const type = b.action.type;
    if (type === "stat" || UNSUPPORTED[type]) return;
    const done = (ok) => {
      cell.className += ok ? " ok" : " err";
      setTimeout(update, 700);
    };
    if (type === "volume") {
      dialog("Volumen (0 a 100)", { input: true, ok: "Poner", cancel: "Cancelar" }).then((v) => {
        const n = Math.round(Number(v));
        if (v === false || !(n >= 0 && n <= 100)) return;
        conns.setVolume(b, n).then((rs) => rs.forEach((r) => {
          if (!r.ok) toast(r.error, true);
        }), (e) => toast(e.message, true));
      });
      return;
    }
    conns.run(b, { confirm: (m) => dialog(m), ask: (m, kind) => kind === "text" ? dialog(m, { input: true, ok: "Seguir", cancel: "Cancelar" }) : dialog(m) }).then((rs) => {
      if (!rs.length) return;
      const bad = rs.filter((r) => !r.ok);
      done(!bad.length);
      bad.forEach((r) => toast(`${r.agent.name}: ${r.error}`, true));
    }).catch((e) => {
      done(false);
      toast(e.message, true);
    });
  }
  function render() {
    const p = page();
    const grid = $("grid");
    const bar = $("pages");
    clear(grid);
    clear(bar);
    cells = [];
    if (!p) return;
    p.buttons.forEach((b) => {
      const cell = el("div", "k");
      const btn = el("button");
      btn.style.background = b.color || "#3e63dd";
      btn.style.color = ink(b.color);
      const icon = el("span", "i");
      if (b.image && /^data:image\//.test(b.image)) {
        const img = el("img");
        img.src = b.image;
        img.alt = "";
        icon.appendChild(img);
      } else icon.textContent = /^i:/.test(b.icon || "") ? LINE[b.icon.slice(2)] || "●" : b.icon || "●";
      const sub = el("span", "s");
      btn.appendChild(icon);
      btn.appendChild(el("span", "l", b.label));
      btn.appendChild(sub);
      btn.onclick = () => press(b, cell);
      cell.appendChild(btn);
      grid.appendChild(cell);
      cells.push({ b, cell, sub });
    });
    deck.pages.forEach((q) => {
      const t = el("button", q === p ? "now" : "", q.name);
      t.onclick = () => {
        pageId = q.id;
        try {
          localStorage.setItem("cd.page", pageId);
        } catch (e) {
        }
        render();
      };
      bar.appendChild(t);
    });
    if (Element.prototype.replaceChildren) {
      const full = el("a", "", "App completa");
      full.href = "/";
      bar.appendChild(full);
    }
    update();
  }
  var conns = createConnections({
    onChange: () => update(),
    onDeck: (d) => {
      deck = d;
      conns.setWants(conns.wantsOf(d));
      render();
    },
    onToast: toast
  });
  setInterval(update, 15e3);
  update();
})();
