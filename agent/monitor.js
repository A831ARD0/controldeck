// Monitoreo en vivo: mientras alguna tablet tiene abierta la pestaña Monitoreo, el agente lee cada
// dos segundos cómo va la computadora (procesador, memoria, disco, red, batería y las apps que más
// usan) y se lo manda. Sin nadie mirando no lee nada.

import os from 'node:os';
import fs from 'node:fs';
import { cpuPercent } from './activity.js';

const GAP_MS = 2000;
const WARMUP_MS = 600; // entre las dos primeras lecturas, para poder calcular porcentajes
const TOP = 6;

const pct = (n) => Math.min(100, Math.max(0, Math.round(n)));

export function coresPercent(prev, next) {
  return next.map((c, i) => cpuPercent(prev[i] ? [prev[i]] : [], [c]) ?? 0);
}

// Velocidad entre dos lecturas de los contadores de red, en bytes por segundo.
export function netSpeed(prev, next) {
  const secs = prev && next ? (next.at - prev.at) / 1000 : 0;
  if (!(secs > 0)) return null;
  // Al reconectarse una red su contador vuelve a cero: eso no es tráfico negativo.
  const rate = (k) => Math.max(0, Math.round((next[k] - prev[k]) / secs));
  return { down: rate('rx'), up: rate('tx') };
}

// Junta los procesos de una misma app y deja las que más procesador usan.
export function topApps(procs, limit = TOP) {
  const apps = new Map();
  for (const p of procs) {
    const a = apps.get(p.name) ?? { name: p.name, cpu: 0, mem: 0 };
    a.cpu += p.cpu;
    a.mem += p.mem;
    apps.set(p.name, a);
  }
  return [...apps.values()].sort((a, b) => b.cpu - a.cpu || b.mem - a.mem).slice(0, limit)
    .map((a) => ({ name: a.name.slice(0, 60), cpu: Math.round(a.cpu * 10) / 10, mem: a.mem }));
}

async function readDisk(root) {
  const s = await fs.promises.statfs(root);
  const total = s.blocks * s.bsize;
  return total > 0 ? { total, used: total - s.bavail * s.bsize } : null;
}

export function createMonitor({ driver, gapMs = GAP_MS, warmupMs = WARMUP_MS }) {
  const watchers = new Set();
  let running = false;
  let closed = false;
  let wake = null;
  let last = null;
  const quiet = (fn) => Promise.resolve().then(fn).catch(() => null);
  const pause = (ms) => new Promise((resolve) => { wake = resolve; setTimeout(resolve, ms).unref?.(); });
  const send = (s, m) => s.send({ k: 'monitor', ...m });

  async function counters() {
    const stats = driver.system ? await quiet(() => driver.system()) : null;
    return { cpus: os.cpus(), net: stats?.net ? { ...stats.net, at: Date.now() } : null, procs: stats?.procs ?? null, gpu: stats?.gpu ?? null };
  }

  async function loop() {
    if (running) return;
    running = true;
    try {
      let prev = await counters();
      let disk = null;
      let battery = null;
      await pause(warmupMs);
      for (let n = 0; watchers.size && !closed; n++) {
        // El disco y la batería cambian despacio.
        if (n % 15 === 0) [disk, battery] = await Promise.all([quiet(() => readDisk(driver.diskRoot ?? '/')), driver.battery ? quiet(() => driver.battery()) : null]);
        const [now, ram] = await Promise.all([counters(), driver.memory ? quiet(() => driver.memory()) : null]);
        const total = os.totalmem();
        const percent = ram ?? pct(100 * (1 - os.freemem() / total));
        last = {
          cpu: cpuPercent(prev.cpus, now.cpus), cores: coresPercent(prev.cpus, now.cpus), model: (now.cpus[0]?.model ?? '').trim().slice(0, 60),
          ram: { percent, total, used: Math.round((total * percent) / 100) },
          gpu: now.gpu === null ? null : pct(now.gpu),
          disk, battery, net: netSpeed(prev.net, now.net), uptime: Math.round(os.uptime()),
          apps: now.procs ? topApps(now.procs) : null,
        };
        prev = now;
        for (const s of watchers) send(s, last);
        await pause(gapMs);
      }
    } finally {
      running = false;
      last = null;
      // Alguien pudo llegar justo cuando se estaba deteniendo.
      if (watchers.size && !closed) loop();
    }
  }

  return {
    add(session) {
      watchers.add(session);
      if (last) send(session, last);
      loop();
    },
    remove(session) { if (watchers.delete(session) && !watchers.size) wake?.(); },
    close() { closed = true; watchers.clear(); wake?.(); },
  };
}
