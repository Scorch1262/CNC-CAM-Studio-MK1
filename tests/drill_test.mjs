// Bohren und Konturfräser testen (Node, ohne Fenster): node tests/drill_test.mjs
// bohrteil.stp: Platte 50×40×5 mit 4× Ø1 und 2× Ø3 durch, Sackloch Ø5×3, Langloch 10×3
// → Bohrungen erkennen, Bohrer zuordnen, Spanbruch, Kontur mit Raspelfräser, Simulation + Soll-Ist.
import fs from 'fs';
import vm from 'vm';
import path from 'path';
import assert from 'assert';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { parseProgram, SimStock, toolProfile, parseHeader, STRIDE } from '../cam_studio/static/js/sim-engine.js';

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
const tools = JSON.parse(fs.readFileSync(path.join(ROOT, '..', 'defaults', 'tools.json'), 'utf8'));
const drills = tools.filter((t) => t.type === 'drill' && t.angle === 130).map((tool) => ({ tool, rpm: 10000, plunge: 60 }));
const router = tools.find((t) => t.type === 'router' && t.diameter === 2);
assert.ok(drills.length >= 5 && router, 'Bohrer/Konturfräser in den mitgelieferten Werkzeugen');
const machine = { max_feed_xy: 1000, max_feed_z: 500, max_rpm: 10000, s_max: 1000, spindle_delay: 3, work_x: 300, work_y: 180, work_z: 45 };

async function load(name, buffer) {
  let r = await call({ id: 1, cmd: 'load', name, buffer });
  assert.ok(r.ok, r.error);
  r = await call({ id: 2, cmd: 'prepare', up: '+Z', rotZ: 0 });
  assert.ok(Math.abs(r.w - 50) < 0.01 && Math.abs(r.d - 40) < 0.01 && Math.abs(r.h - 5) < 0.01, 'Teilmaße');
}
const stock = { x: 60, y: 50, z: 5, top: 0 };
const ops = (extra = {}) => [
  { type: 'drill', enabled: true, drills, peck: 1.5, overcut: 0.3, tol: 0.1, skipContour: true, ...extra },
  { type: 'contour', enabled: true, tool: router, feed: 400, plunge: 60, rpm: 10000, doc: 1.5, overcut: 0.2, tabs: { count: 4, width: 3, height: 1 } }];

const buf = fs.readFileSync(path.join(HERE, 'bohrteil.stp'));
await load('bohrteil.stp', buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
let r = await call({ id: 3, cmd: 'cam', params: { generator: 'CNC-CAM-Studio-MK1', version: 'test', partName: 'bohrteil.stp', origin: 'corner', safeZ: 5, res: 0.1, machine, stock, ops: ops() } });
assert.ok(r.ok, r.error);
let res = r.result;
const holes = res.holes;
const want = [[10, 10, 1], [50, 10, 1], [10, 40, 1], [50, 40, 1], [20, 25, 3], [40, 25, 3], [30, 35, 5]];
assert.strictEqual(holes.length, want.length, 'Anzahl Bohrungen: ' + JSON.stringify(holes));
for (const [x, y, d] of want) {
  const h = holes.find((q) => Math.hypot(q.x - x, q.y - y) < 0.01);
  assert.ok(h && Math.abs(h.d - d) < 0.005, `Bohrung ${x},${y} Ø${d}: ${JSON.stringify(h)}`);
  assert.strictEqual(h.through, d !== 5, 'Durchgang/Sackloch');
}
assert.ok(!holes.find((h) => Math.abs(h.d - 5) < 0.01).tool, 'Ø5 hat keinen Platinenbohrer');
assert.ok(res.warnings.some((w) => /Ø5 mm/.test(w)), 'Hinweis fehlender Bohrer');
assert.deepStrictEqual(res.files.map((f) => f.name), ['bohrteil_1_drill-D1.nc', 'bohrteil_2_drill-D3.nc', 'bohrteil_3_contour.nc'], 'Dateien je Bohrer');
const d1 = res.files[0].gcode;
assert.ok(/\(Werkzeugdaten: typ=drill d=1 .*winkel=130/.test(d1), 'Werkzeugdaten Bohrer');
for (const line of d1.split('\n')) if (/^G1/.test(line) || /^[XYZ]/.test(line)) assert.ok(!/[XY]/.test(line) || !/^G1/.test(line), 'Bohrer fährt nur senkrecht im Vorschub: ' + line);
const tip = 0.5 / Math.tan(65 * Math.PI / 180);
assert.ok(d1.includes('Z' + (Math.round((-5 - tip - 0.3) * 1000) / 1000)), 'Bohrtiefe = Unterkante + Spitze + Durchbohren');
assert.strictEqual((d1.match(/G1 Z-1\.5|^Z-1\.5/gm) || []).length >= 1, true, 'Spanbruch');
assert.ok(res.info.some((i) => /2 gebohrte Löcher/.test(i)), 'Kontur lässt gebohrte Ø3 aus: ' + res.info);

// Simulation: Bohrer + Raspelfräser, keine Kollision, Bohrungen auf Maß
const files = res.files.map((f) => ({ name: f.name, text: f.gcode, tool: toolProfile(parseHeader(f.gcode).tool) }));
assert.strictEqual(files[0].tool.kind, 'drill');
assert.strictEqual(files[2].tool.kind, 'router');
const P = parseProgram(files, machine);
assert.strictEqual(P.issues.list().filter((i) => i.level === 'err').length, 0, 'GRBL-Prüfung: ' + JSON.stringify(P.issues.list()));
const S = new SimStock([0, 0, 60, 50], 5, 0.05);
for (let k = 0; k < P.n; k++) S.apply(P, k, 0, 1, files[P.moves[k * STRIDE + 10]].tool);
assert.ok(!S.finalIssues().some((i) => i.level === 'err'), 'Kollisionen: ' + JSON.stringify(S.finalIssues()));
const hgt = (x, y) => S.H[Math.round((y - S.y0) / S.res) * S.nx + Math.round((x - S.x0) / S.res)];
assert.ok(hgt(10, 10) <= -5 + 1e-6 && hgt(10.4, 10) <= -5 + 1e-6, 'Ø1 durchgebohrt');
assert.ok(hgt(10.65, 10) > -0.01, 'Ø1 nicht zu groß');
assert.ok(hgt(21.4, 25) <= -5 + 1e-6 && hgt(21.65, 25) > -0.01, 'Ø3 auf Maß gebohrt');
assert.ok(hgt(30, 35) > -0.01, 'Sackloch ohne Bohrer bleibt stehen');

// Vorbohren: Ø5 mit dem größten kleineren Bohrer (Ø3) mittig anbohren – bis zum Grund des Sacklochs
r = await call({ id: 4, cmd: 'cam', params: { partName: 'bohrteil.stp', origin: 'corner', safeZ: 5, res: 0.1, machine, stock, ops: ops({ pilot: true }) } });
assert.ok(r.ok, r.error);
const d3 = r.result.files.find((f) => /drill-D3/.test(f.name)).gcode;
assert.ok(/X30 Y35/.test(d3) && /Z-3\n/.test(d3), 'Vorbohren Sackloch');

// Bohrer seitlich im Material wird in der Simulation erkannt
const bad = `(Rohteil: 20 x 20 x 5 mm, Nullpunkt: Oberkante Rohteil, vorne links)
(Werkzeugdaten: typ=drill d=1 schneiden=2 schneide=8 winkel=130 spitze=0)
G21 G90
M3 S1000
G0 X5 Y5 Z1
G1 Z-2 F60
G1 X10 F100
G0 Z5
M2`;
const T = toolProfile(parseHeader(bad).tool);
const PB = parseProgram([{ name: 'bad.nc', text: bad, tool: T }], machine);
const SB = new SimStock([0, 0, 20, 20], 5, 0.1);
for (let k = 0; k < PB.n; k++) SB.apply(PB, k, 0, 1, T);
assert.ok(SB.finalIssues().some((i) => i.key === 'drillside'), 'seitlicher Bohrer nicht erkannt');

// Ohne CAD-Flächen (STL): gleiche Bohrungen über die Netzpunkte der Bohrungswand
const tri = [];
{ // STL aus dem OCCT-Netz der STEP-Datei schreiben
  const o = await occt();
  const m = o.ReadStepFile(new Uint8Array(buf), { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0006, angularDeflection: 0.3 });
  for (const mesh of m.meshes) { const p = mesh.attributes.position.array, idx = mesh.index.array; for (const i of idx) tri.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]); }
}
const stl = Buffer.alloc(84 + tri.length / 9 * 50);
stl.writeUInt32LE(tri.length / 9, 80);
for (let t = 0; t < tri.length / 9; t++) for (let k = 0; k < 9; k++) stl.writeFloatLE(tri[t * 9 + k], 84 + t * 50 + 12 + k * 4);
await load('bohrteil.stl', stl.buffer.slice(stl.byteOffset, stl.byteOffset + stl.length));
r = await call({ id: 5, cmd: 'cam', params: { partName: 'bohrteil.stl', origin: 'corner', safeZ: 5, res: 0.1, machine, stock, ops: ops() } });
assert.ok(r.ok, r.error);
for (const [x, y, d] of want) assert.ok(r.result.holes.some((q) => Math.hypot(q.x - x, q.y - y) < 0.02 && Math.abs(q.d - d) < 0.02), `STL: Bohrung ${x},${y} Ø${d}`);

// Bohrer in einer Fräsbearbeitung wird abgelehnt
r = await call({ id: 6, cmd: 'cam', params: { partName: 'x', origin: 'corner', safeZ: 5, res: 0.1, machine, stock, ops: [{ type: 'contour', enabled: true, tool: drills[0].tool, feed: 100, plunge: 50, rpm: 10000, doc: 1, overcut: 0, tabs: {} }] } });
assert.ok(!r.ok && /Bohrer kann nicht fräsen/.test(r.error));
console.log(`Bohr-Test ok: ${holes.length} Bohrungen, ${res.files.length} Dateien, ${res.ms} ms`);
