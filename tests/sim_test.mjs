// Simulation testen (Node, ohne Fenster): node tests/sim_test.mjs
// CAM erzeugt G-Code aus testteil.stp → Simulation trägt Material ab → Vergleich mit dem Bauteil.
import fs from 'fs';
import vm from 'vm';
import path from 'path';
import assert from 'assert';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { parseProgram, SimStock, toolProfile, parseHeader, moveAtTime, STRIDE } from '../cam_studio/static/js/sim-engine.js';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', 'cam_studio', 'static');
const out = [];
globalThis.self = { location: { href: 'file://' + ROOT + '/js/cam-worker.js' }, postMessage: (m) => { if (m.progress === undefined) out.push(m); } };
globalThis.importScripts = () => {};
const occt = require(path.join(ROOT, 'vendor', 'occt-import-js.js'));
self.occtimportjs = () => occt();
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'js', 'cam-worker.js'), 'utf8'));
const call = async (m) => { out.length = 0; await self.onmessage({ data: m }); return out[0]; };

const buf = fs.readFileSync(path.join(HERE, 'testteil.stp'));
let r = await call({ id: 1, cmd: 'load', name: 'testteil.stp', buffer: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) });
assert.ok(r.ok, r.error);
r = await call({ id: 2, cmd: 'prepare', up: '+Z', rotZ: 0 });
const flat = { id: 'f', name: 'Schaft 3,175', type: 'flat', diameter: 3.175, flutes: 2, cut_length: 20 };
const ball = { id: 'b', name: 'Kugel 3,175', type: 'ball', diameter: 3.175, flutes: 2, cut_length: 20 };
const stock = { x: 70, y: 50, z: 14, top: 1 };
const machine = { max_feed_xy: 1000, max_feed_z: 500, max_rpm: 10000, s_max: 1000, spindle_delay: 3, work_x: 300, work_y: 180, work_z: 45 };
for (const origin of ['corner', 'center']) {
  const params = { generator: 'CNC-CAM-Studio-MK1', version: 'test', partName: 'testteil.stp', origin, safeZ: 5, res: 0.1, machine, stock,
    ops: [{ type: 'face', enabled: true, tool: flat, feed: 900, plunge: 300, rpm: 10000, doc: 0.5, stepover: 1.9 },
      { type: 'rough', enabled: true, tool: flat, feed: 900, plunge: 300, rpm: 10000, doc: 2, stepover: 1.4, allowance: 0.3, contourPass: true, ramp: true },
      { type: 'finish', enabled: true, tool: ball, feed: 1000, plunge: 300, rpm: 10000, stepover: 0.3, allowance: 0, direction: 'xy' }] };
  r = await call({ id: 3, cmd: 'cam', params });
  assert.ok(r.ok, r.error);
  const files = r.result.files.map((f) => ({ name: f.name, text: f.gcode, tool: toolProfile(parseHeader(f.gcode).tool) }));
  const h = parseHeader(files[0].text);
  assert.deepStrictEqual(h.stock, { x: 70, y: 50, z: 14, origin }, 'Rohteil aus Kopf');
  assert.strictEqual(parseHeader(files[1].text).tool.type, 'ball', 'Werkzeugtyp aus Kopf');
  assert.ok(h.part && Math.abs(h.part.w - 60) < 0.01, 'Teillage aus Kopf');

  const t0 = Date.now();
  const P = parseProgram(files, machine);
  const errs = P.issues.list().filter((i) => i.level === 'err');
  assert.strictEqual(errs.length, 0, 'GRBL-Prüfung: ' + JSON.stringify(errs));
  const ox = origin === 'center' ? -35 : 0, oy = origin === 'center' ? -25 : 0;
  const S = new SimStock([ox, oy, ox + 70, oy + 50], 14, 0.1);
  for (let k = 0; k < P.n; k++) S.apply(P, k, 0, 1, files[P.moves[k * STRIDE + 10]].tool);
  const ms = Date.now() - t0;
  const iss = S.finalIssues();
  assert.ok(!iss.some((i) => i.level === 'err'), 'Kollisionen: ' + JSON.stringify(iss));
  // Vergleich mit dem Bauteil
  r = await call({ id: 4, cmd: 'partmap', x0: S.x0, y0: S.y0, res: S.res, nx: S.nx, ny: S.ny, ox: h.part.x, oy: h.part.y, oz: h.part.top, floor: h.part.top - h.part.h });
  assert.ok(r.ok, r.error);
  const c = S.compare(r.H, h.part.top - h.part.h, 0.1);
  console.log(`  ${origin}: ${P.n} Bewegungen, abgetragen ${(S.removed / 1000).toFixed(1)} cm³, im Toleranzband ${c.okPct.toFixed(1)} %, Rest max ${c.maxRest.toFixed(2)} mm, Verletzung max ${c.maxGouge.toFixed(3)} mm, ${ms} ms`);
  assert.ok(c.maxGouge < 0.15, 'Bauteil verletzt');
  assert.ok(S.removed > 70 * 50 * 1 * 0.95, 'Planfräsen fehlt');
  assert.ok(Math.abs(moveAtTime(P, P.total) - (P.n - 1)) <= 1, 'Zeitachse');
}

// Absichtlich fehlerhafter G-Code: Eilgang ins Material, Spindel aus, Bohrzyklus
const bad = `(Rohteil: 40 x 30 x 10 mm, Nullpunkt: Oberkante Rohteil, vorne links)
(Werkzeugdaten: typ=flat d=3 schneiden=2 schneide=5 winkel=0 spitze=0)
G21 G90
G0 Z5
G0 X10 Y10
G0 Z-2
G1 X20 F500
M3 S1000
G1 Z-8 F100
G81 X5 Y5 Z-3 R1
M2`;
const P = parseProgram([{ name: 'bad.nc', text: bad, tool: toolProfile(parseHeader(bad).tool) }], machine);
const S = new SimStock([0, 0, 40, 30], 10, 0.1);
for (let k = 0; k < P.n; k++) S.apply(P, k, 0, 1, toolProfile(parseHeader(bad).tool));
const keys = [...P.issues.list(), ...S.finalIssues()].map((i) => i.key);
for (const k of ['rapid', 'spindle', 'shaft', 'cycle']) assert.ok(keys.includes(k), 'Prüfung erkennt ' + k + ' nicht: ' + keys);
console.log('Simulations-Test ok');
