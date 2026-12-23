// Pestaña Monitoreo: lecturas del sistema y envío en vivo solo a quien mira.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMonitor, coresPercent, netSpeed, topApps } from '../agent/monitor.js';
import { createMockDriver } from '../agent/drivers/mock.js';
import { parseNetstat, parseGpu, parsePs } from '../agent/drivers/mac.js';
import { procUsage } from '../agent/drivers/windows.js';

const until = async (fn) => { for (let i = 0; i < 300; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 5)); } throw new Error('no llegó a tiempo'); };
const viewer = () => { const got = []; return { got, send: (p) => got.push(p) }; };

test('procesador por núcleo y velocidad de red', () => {
  const cpu = (user, idle) => ({ times: { user, nice: 0, sys: 0, idle, irq: 0 } });
  assert.deepEqual(coresPercent([cpu(0, 0), cpu(10, 10)], [cpu(25, 75), cpu(20, 10)]), [25, 100]);
  assert.deepEqual(netSpeed({ rx: 1000, tx: 500, at: 0 }, { rx: 5000, tx: 1500, at: 2000 }), { down: 2000, up: 500 });
  // El contador vuelve a cero al reconectar la red.
  assert.deepEqual(netSpeed({ rx: 9000, tx: 9000, at: 0 }, { rx: 10, tx: 20, at: 1000 }), { down: 0, up: 0 });
  assert.equal(netSpeed(null, { rx: 1, tx: 1, at: 1 }), null);
});

test('apps: junta sus procesos y ordena por uso', () => {
  assert.deepEqual(topApps([{ name: 'A', cpu: 1, mem: 5 }, { name: 'B', cpu: 2.5, mem: 1 }, { name: 'A', cpu: 3.04, mem: 5 }, { name: 'C', cpu: 0, mem: 9 }], 2),
    [{ name: 'A', cpu: 4, mem: 10 }, { name: 'B', cpu: 2.5, mem: 1 }]);
});

test('Mac: red física, gráficos y procesos', () => {
  const net = `Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll
lo0        16384 <Link#1>                      24256731     0 57573415916 24256731     0 57573415916     0
en0        1500  <Link#7>    1c:f6:4c:4a:6c:89 139851795     0 1000 27402066     0 200     0
en0        1500  192.168.1     192.168.1.20  139851795     - 1000 27402066     - 200     -
en1*       1500  <Link#16>   a2:e9:1c:45:54:81      184     0      30      394     0     4     0
utun1      1500  <Link#21>                            5     0          77        1     0         80     0`;
  assert.deepEqual(parseNetstat(net), { rx: 1030, tx: 204 });
  assert.equal(parseNetstat(''), null);
  assert.equal(parseGpu('"Device Utilization %"=21,"x"=3 "Device Utilization %"=4'), 21);
  assert.equal(parseGpu('nada'), null);
  assert.deepEqual(parsePs(' 40.0  1024 Claude Helper (Renderer)\n  5,0 2 Finder\n\n', 10), [{ name: 'Claude', cpu: 4, mem: 1048576 }, { name: 'Finder', cpu: 0.5, mem: 2048 }]);
});

test('Windows: el uso sale de comparar dos lecturas del mismo proceso', () => {
  const read = (at, procs) => ({ at, procs: new Map(Object.entries(procs)) });
  const a = read(0, { 1: { name: 'chrome', cpu: 1000, mem: 5 }, 2: { name: 'viejo', cpu: 9000, mem: 1 } });
  const b = read(2000, { 1: { name: 'chrome', cpu: 2000, mem: 6 }, 2: { name: 'otro', cpu: 9999, mem: 2 }, 3: { name: 'nuevo', cpu: 50, mem: 3 } });
  assert.deepEqual(procUsage(a, b, 4), [{ name: 'chrome', cpu: 12.5, mem: 6 }, { name: 'otro', cpu: 0, mem: 2 }, { name: 'nuevo', cpu: 0, mem: 3 }]);
  assert.equal(procUsage(null, b, 4)[0].cpu, 0);
});

test('solo lee mientras alguien mira y sigue si vuelven a mirar', async () => {
  const driver = createMockDriver();
  let reads = 0;
  const system = driver.system;
  driver.system = () => { reads++; return system(); };
  const m = createMonitor({ driver, gapMs: 10, warmupMs: 5 });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(reads, 0);
  const a = viewer();
  m.add(a);
  await until(() => a.got.length >= 2);
  const s = a.got.at(-1);
  assert.equal(s.k, 'monitor');
  assert.equal(s.ram.percent, 62);
  assert.equal(s.apps[0].name, 'Safari');
  assert.ok(s.disk.used > 0 && s.disk.used <= s.disk.total);
  assert.ok(s.net.down >= 0 && s.cores.length > 0);
  m.remove(a);
  await new Promise((r) => setTimeout(r, 40));
  const stopped = reads;
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(reads, stopped);
  const b = viewer();
  m.add(b);
  m.remove(b);
  m.add(b);
  await until(() => b.got.length >= 2);
  m.close();
});

test('si el sistema no deja leer algo, lo demás llega', async () => {
  const driver = { ...createMockDriver(), system: async () => { throw new Error('no'); }, battery: async () => { throw new Error('no'); }, memory: undefined, diskRoot: '/no/existe' };
  const m = createMonitor({ driver, gapMs: 10, warmupMs: 5 });
  const a = viewer();
  m.add(a);
  await until(() => a.got.length);
  m.close();
  const { net, gpu, apps, battery, disk, ram } = a.got[0];
  assert.deepEqual({ net, gpu, apps, battery, disk }, { net: null, gpu: null, apps: null, battery: null, disk: null });
  assert.ok(ram.percent >= 0 && ram.percent <= 100);
});
