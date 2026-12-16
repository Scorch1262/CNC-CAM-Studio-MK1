// Simulations-Reiter: G-Code laden (aus CAM oder Datei), Materialabtrag abspielen, prüfen, vergleichen, speichern
import * as THREE from 'three';
import { $, $$, api, esc, fmtTime, num, toast } from './api.js';
import { store } from './profiles.js';
import { Viewer } from './viewer.js';
import { call as camCall, camPart, camPositions, camResult, jobMeta, saveGcode, sendToDashboard } from './cam.js';
import { autoRes, FLAGS, moveAtLine, parseHeader, parseProgram, SimStock, STRIDE, toolProfile } from './sim-engine.js';

const S = {
  files: [],            // { name, text, tool: 'hdr' | Werkzeug-ID, header, fromCam, meta }
  P: null, stock: null, tools: [], box: null,
  k: 0, f: 0, t: 0,     // nächste Bewegung, davon schon abgetragener Anteil, Simulationszeit (s)
  playing: false, busy: false, speed: 20, color: 'material',
  show: { paths: true, tool: true, part: false, clip: true },
  partH: null, partFloor: 0, cmp: null, cmpNote: '', lastCmp: 0, lastUi: 0, stale: false,
};
let V, mesh = null, walls = null, ctx;
const svg = (d) => `<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor">${d}</svg>`;
const ICON = {
  play: svg('<path d="M4 2.5v11l9.5-5.5z"/>'), pause: svg('<rect x="3.5" y="2.5" width="3" height="11"/><rect x="9.5" y="2.5" width="3" height="11"/>'),
  reset: svg('<rect x="2.5" y="2.5" width="2" height="11"/><path d="M13.5 2.5v11L5.5 8z"/>'), step: svg('<path d="M2.5 2.5v11L10.5 8z"/><rect x="11.5" y="2.5" width="2" height="11"/>'),
  end: svg('<path d="M1.5 2.5v11L8 8z"/><path d="M8 2.5v11L14.5 8z"/>'),
};

/* ================================================================= Start */
export function initSim(context) {
  ctx = context;
  V = new Viewer($('#sim-view'));
  V.setGrid(300, 180);
  V.fit('iso', [0, 0, -20, 120, 80, 0]);

  $('#sim-open').addEventListener('click', () => $('#sim-file').click());
  $('#sim-file').addEventListener('change', (e) => { addFiles([...e.target.files]); e.target.value = ''; });
  const drop = $('#sim-drop');
  drop.addEventListener('click', () => $('#sim-file').click());
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
  $('#tab-sim').addEventListener('dragover', (e) => e.preventDefault());
  $('#tab-sim').addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer.files.length) addFiles([...e.dataTransfer.files]); });
  $('#sim-from-cam').addEventListener('click', fromCam);
  $('#sim-build').addEventListener('click', () => build(false));
  $('#sim-stock-auto').addEventListener('click', stockFromGcode);
  ['#sim-sx', '#sim-sy', '#sim-sz', '#sim-origin', '#sim-res', '#sim-cmp-en'].forEach((s) => $(s).addEventListener('change', markStale));
  $('#sim-files').addEventListener('click', onFileAction);
  $('#sim-files').addEventListener('change', (e) => {
    const sel = e.target.closest('[data-ftool]');
    if (sel) { S.files[+sel.dataset.ftool].tool = sel.value; markStale(); }
  });

  $('#sim-play').addEventListener('click', togglePlay);
  $('#sim-reset').addEventListener('click', () => seek(0));
  $('#sim-step').addEventListener('click', step);
  $('#sim-end').addEventListener('click', () => S.P && seek(S.P.total));
  const scrub = $('#sim-scrub');
  scrub.addEventListener('input', () => { if (S.P) { S.playing = false; updPlay(); } });
  scrub.addEventListener('change', () => S.P && seek(S.P.total * scrub.value / 1000));
  $('#sim-speed').addEventListener('input', () => setSpeed(+$('#sim-speed').value));
  $$('[data-sview]').forEach((b) => b.addEventListener('click', () => fitView(b.dataset.sview)));
  $$('#sim-color [data-col]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.col === 'compare' && !S.partH) return toast(S.cmpNote || 'Soll-Ist-Vergleich nicht verfügbar', 'warn');
    S.color = b.dataset.col;
    $$('#sim-color .chip').forEach((c) => c.classList.toggle('on', c === b));
    if (S.color === 'compare') runCompare();
    recolor(); legend();
  }));
  $$('[data-tog]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.tog;
    S.show[k] = !S.show[k];
    b.classList.toggle('on', S.show[k]);
    applyVisibility();
  }));
  $('#sim-code').addEventListener('click', (e) => { const d = e.target.closest('[data-gl]'); if (d) jumpToLine(+d.dataset.gl); });
  $('#sim-issues').addEventListener('click', (e) => { const b = e.target.closest('[data-gl]'); if (b) jumpToLine(+b.dataset.gl); });
  document.addEventListener('keydown', onKey);
  window.addEventListener('cam-part-changed', partPill);
  window.addEventListener('profiles-changed', () => { renderFiles(); if (!S.P) setSpeedFromSettings(); });
  $('#sim-reset').innerHTML = ICON.reset; $('#sim-step').innerHTML = ICON.step; $('#sim-end').innerHTML = ICON.end;
  updPlay();
  setSpeedFromSettings();
  legend();
  requestAnimationFrame(tick);
}

const SPEEDS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000];
function setSpeedFromSettings() {
  const sp = +store.settings.sim_speed || 20;
  let best = 0;
  SPEEDS.forEach((v, i) => { if (Math.abs(Math.log(v / sp)) < Math.abs(Math.log(SPEEDS[best] / sp))) best = i; });
  $('#sim-speed').value = best;
  setSpeed(best);
}

function setSpeed(v) {
  S.speed = SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, v | 0))];
  $('#sim-speed-t').textContent = S.speed + '×';
}

function partPill() {
  const p = camPart();
  const pill = $('#pill-part');
  pill.className = 'pill ' + (p ? 'ok' : '');
  pill.textContent = p ? `${p.w.toFixed(0)}×${p.d.toFixed(0)}×${p.h.toFixed(1)} mm` : 'Kein Modell';
  pill.title = p ? 'Bauteil im CAM: ' + p.file : '';
}

/* ================================================================= Dateien */
async function addFiles(list) {
  const ok = list.filter((f) => /\.(nc|gcode|ngc|tap|gc|txt|cnc)$/i.test(f.name));
  if (!ok.length) return toast('Bitte G-Code-Dateien wählen (.nc, .gcode, .ngc, .tap)', 'err');
  if (S.files.some((f) => f.fromCam)) S.files = [];
  const fresh = !S.files.length;
  for (const f of ok) {
    const text = await f.text();
    S.files.push(makeFile(f.name, text, false));
  }
  if (fresh) ['#sim-sx', '#sim-sy', '#sim-sz'].forEach((id) => { $(id).value = ''; }); // sonst bliebe das alte Rohteil stehen
  takeStockFromHeader(fresh);
  renderFiles();
  await build(true);
}

function makeFile(name, text, fromCam, meta) {
  const header = parseHeader(text);
  let tool = header.tool ? 'hdr' : null;
  if (!tool) {
    const d = header.toolHint ? header.toolHint.diameter : 3.175;
    const t = store.tools.find((x) => x.name.replace(/\(/g, '[').replace(/\)/g, ']') === header.toolName || x.name === header.toolName) || store.tools.find((x) => Math.abs(x.diameter - d) < 0.01 && x.type === 'flat') || store.tools[0];
    tool = t ? t.id : null;
  }
  return { name, text, tool, header, fromCam, meta };
}

export async function simulateFiles(files, fromCamFlag) {
  S.files = files.map((f) => makeFile(f.name, f.gcode, !!fromCamFlag, jobMeta(f)));
  takeStockFromHeader(true);
  renderFiles();
  await build(true, true);
}

function fromCam() {
  const r = camResult();
  if (!r) return toast('Im CAM-Reiter zuerst Werkzeugwege berechnen', 'warn');
  simulateFiles(r.files, true);
}

function takeStockFromHeader(force) {
  const h = S.files.map((f) => f.header.stock).find(Boolean);
  if (!h) return;
  if (force || !(+$('#sim-sx').value > 0)) {
    $('#sim-sx').value = h.x; $('#sim-sy').value = h.y; $('#sim-sz').value = h.z; $('#sim-origin').value = h.origin;
  }
}

function toolOf(f) {
  if (f.tool === 'hdr' && f.header.tool) return { name: f.header.toolName || 'aus G-Code', ...f.header.tool };
  return store.tools.find((t) => t.id === f.tool) || null;
}

function renderFiles() {
  const el = $('#sim-files');
  if (!S.files.length) { el.innerHTML = ''; $('#sim-build').disabled = true; return; }
  const cur = S.P && S.k < S.P.n ? S.P.moves[S.k * STRIDE + 10] : -1;
  el.innerHTML = S.files.map((f, i) => {
    const ht = f.header.tool;
    const opts = (ht ? `<option value="hdr">aus G-Code: ${ht.type === 'ball' ? 'Kugel' : ht.type === 'vbit' ? 'V-Fräser ' + ht.angle + '°' : ht.type === 'drill' ? 'Bohrer ' + (ht.angle || 118) + '°' : ht.type === 'router' ? 'Konturfräser' : 'Schaft'} Ø${ht.diameter}</option>` : '') +
      store.tools.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
    return `<div class="sf ${i === cur ? 'cur' : ''}">
      <div><div class="nm">${i + 1} · ${esc(f.name)}</div>
        <div class="small muted">${f.header.toolName ? esc(f.header.toolName) + ' · ' : ''}${f.text.split('\n').length.toLocaleString('de-DE')} Zeilen${f.fromCam ? ' · aus CAM' : ''}</div></div>
      <div></div>
      <label class="f" style="grid-column:1/-1">Werkzeug<select data-ftool="${i}">${opts}</select></label>
      <div class="acts">
        <button class="btn sm teal" data-sfa="save" data-i="${i}">Speichern …</button>
        <button class="btn sm" data-sfa="dash" data-i="${i}">An Dashboard</button>
        <button class="btn sm danger" data-sfa="del" data-i="${i}" title="Aus der Simulation entfernen">✕</button>
      </div></div>`;
  }).join('');
  S.files.forEach((f, i) => { const sel = el.querySelector(`[data-ftool="${i}"]`); if (f.tool) sel.value = f.tool; });
  $('#sim-build').disabled = false;
}

async function onFileAction(e) {
  const b = e.target.closest('[data-sfa]');
  if (!b) return;
  const i = +b.dataset.i, f = S.files[i];
  if (b.dataset.sfa === 'save') await saveGcode(f.name, f.text);
  else if (b.dataset.sfa === 'dash') {
    const t = toolOf(f);
    await sendToDashboard(f.name, f.text, f.meta || { tool: t ? t.name : '', material: f.header.material || '', source: f.name, generator: 'CNC-CAM-Studio-MK1 v' + document.body.dataset.version });
  } else if (b.dataset.sfa === 'del') {
    S.files.splice(i, 1);
    renderFiles();
    if (S.files.length) build(true); else clearSim();
  }
}

function markStale() {
  if (!S.P || S.stale) return;
  S.stale = true;
  $('#sim-build').textContent = 'SIMULATION NEU AUFBAUEN';
  $('#sim-build').classList.add('pulse');
}

function stockFromGcode() {
  if (!S.files.length) return toast('Zuerst G-Code laden', 'warn');
  const P = parseProgram(S.files.map((f) => ({ name: f.name, text: f.text, tool: null })), store.settings);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, z0 = 0;
  for (let k = 0; k < P.n; k++) {
    const o = k * STRIDE;
    for (const q of [0, 3]) {
      if (P.moves[o + q + 2] < -1e-6) {
        x0 = Math.min(x0, P.moves[o + q]); x1 = Math.max(x1, P.moves[o + q]);
        y0 = Math.min(y0, P.moves[o + q + 1]); y1 = Math.max(y1, P.moves[o + q + 1]);
        z0 = Math.min(z0, P.moves[o + q + 2]);
      }
    }
  }
  if (x0 === Infinity) return toast('Im G-Code wird nicht unter Z0 gefräst – Rohteil bitte von Hand eintragen', 'warn');
  const center = x0 < -1 || y0 < -1;
  const r2 = (v) => Math.ceil(v * 2) / 2;
  $('#sim-origin').value = center ? 'center' : 'corner';
  $('#sim-sx').value = r2(center ? 2 * Math.max(-x0, x1) : x1);
  $('#sim-sy').value = r2(center ? 2 * Math.max(-y0, y1) : y1);
  $('#sim-sz').value = Math.ceil(Math.max(1, -z0) * 10) / 10;
  toast('Rohteil aus dem Fräsbereich geschätzt – bitte prüfen');
  markStale();
}

/* ================================================================= Aufbau */
function clearSim() {
  S.P = null; S.stock = null; S.partH = null; S.cmp = null; S.playing = false;
  V.set('stock', null); V.set('walls', null); V.set('paths', null); V.set('done', null); V.set('tool', null); V.set('part', null);
  mesh = null; walls = null;
  $('#sim-empty').classList.remove('hidden');
  $('#sim-issues').innerHTML = '<div class="muted small">Noch keine Simulation.</div>';
  $('#sim-stats').innerHTML = ''; $('#sim-cmp-res').innerHTML = ''; $('#sim-status').innerHTML = ''; $('#sim-code').innerHTML = '';
  $('#pill-sim').className = 'pill'; $('#pill-sim').textContent = 'Simulation –';
  updPlay();
}

async function build(auto, autoplay) {
  if (S.busy || !S.files.length) return;
  for (const f of S.files) if (!toolOf(f)) return toast(`Bitte für ${f.name} ein Werkzeug wählen`, 'err');
  let sx = +$('#sim-sx').value, sy = +$('#sim-sy').value, sz = +$('#sim-sz').value;
  if (!(sx > 0 && sy > 0 && sz > 0)) {
    stockFromGcode();
    sx = +$('#sim-sx').value; sy = +$('#sim-sy').value; sz = +$('#sim-sz').value;
    if (!(sx > 0 && sy > 0 && sz > 0)) return toast('Bitte Rohteilmaße eintragen', 'err');
  }
  S.busy = true;
  S.playing = false;
  S.stale = false;
  $('#sim-build').textContent = 'SIMULATION AUFBAUEN';
  $('#sim-build').classList.remove('pulse');
  try {
    S.tools = S.files.map((f) => ({ ...toolProfile(toolOf(f)), name: toolOf(f).name }));
    S.P = parseProgram(S.files.map((f, i) => ({ name: f.name, text: f.text, tool: S.tools[i] })), store.settings);
    const center = $('#sim-origin').value === 'center';
    S.box = center ? [-sx / 2, -sy / 2, sx / 2, sy / 2] : [0, 0, sx, sy];
    const minD = Math.min(...S.tools.map((t) => t.D));
    const res = +$('#sim-res').value || +store.settings.sim_res || autoRes(sx, sy, minD);
    S.stock = new SimStock(S.box, sz, res);
    S.k = 0; S.f = 0; S.t = 0; S.cmp = null; S.partH = null;
    V.setGrid(Math.ceil(sx / 10) * 10 + 20, Math.ceil(sy / 10) * 10 + 20, S.box[0] - 10, S.box[1] - 10, -sz - 0.02);
    buildMesh();
    buildPaths();
    buildTool();
    V.setOrigin(0, 0, 0);
    V.box = [S.box[0], S.box[1], -sz, S.box[2], S.box[3], 5];
    $('#sim-empty').classList.add('hidden');
    $('#sim-info').textContent = `Raster ${res} mm · ${S.stock.nx}×${S.stock.ny} · ${S.P.n.toLocaleString('de-DE')} Bewegungen`;
    await preparePart();
    if (!auto || !V._fitted) { fitView('iso'); V._fitted = true; }
    renderIssues(); renderStats(); legend(); renderFiles();
    S.lastUi = 0;
    refresh(true);
    if (autoplay) S.playing = true;
    updPlay();
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    S.busy = false;
  }
}

/* Bauteil aus dem CAM für den Soll-Ist-Vergleich */
async function preparePart() {
  S.partH = null;
  V.set('part', null);
  const p = camPart(), hp = S.files.map((f) => f.header.part).find(Boolean);
  const note = (t) => { S.cmpNote = t; $('#sim-cmp-note').textContent = t; };
  if (!$('#sim-cmp-en').checked) return note('Soll-Ist-Vergleich ausgeschaltet.');
  if (!hp) return note('Kein Soll-Ist-Vergleich: G-Code enthält keine Teillage (nur bei G-Code aus CNC-CAM-Studio).');
  if (!p) return note('Kein Soll-Ist-Vergleich: Bauteil im CAM-Reiter laden (gleiche Ausrichtung).');
  if (hp.orient && p.orient && hp.orient !== p.orient)
    return note(`Kein Soll-Ist-Vergleich: Ausrichtung im CAM (${p.orient}) weicht vom G-Code (${hp.orient}) ab.`);
  if (Math.abs(p.w - hp.w) > 0.05 || Math.abs(p.d - hp.d) > 0.05 || Math.abs(p.h - hp.h) > 0.05)
    return note(`Kein Soll-Ist-Vergleich: Bauteil im CAM (${p.w.toFixed(1)}×${p.d.toFixed(1)}×${p.h.toFixed(1)}) passt nicht zum G-Code (${hp.w}×${hp.d}×${hp.h}).`);
  const st = S.stock;
  S.partFloor = Math.max(hp.top - hp.h, st.bottom);
  const r = await camCall('partmap', { x0: st.x0, y0: st.y0, res: st.res, nx: st.nx, ny: st.ny, ox: hp.x, oy: hp.y, oz: hp.top, floor: S.partFloor });
  S.partH = r.H;
  const pos = camPositions();
  if (pos) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0xc9d3da, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide }));
    m.position.set(hp.x, hp.y, hp.top);
    m.renderOrder = 4;
    V.set('part', m);
  }
  note(`Soll-Ist-Vergleich mit „${p.file}“ aktiv (Toleranz ±${tol()} mm).`);
  applyVisibility();
}

const tol = () => +store.settings.sim_tol || 0.05;

/* ================================================================= 3D: Rohteil */
const C_TOP = [0.62, 0.47, 0.27], C_CUT = [0.86, 0.72, 0.5], C_THRU = [0.1, 0.11, 0.12];

function buildMesh() {
  const st = S.stock, { nx, ny, res, x0, y0, H } = st;
  const N = nx * ny;
  const pos = new Float32Array(N * 3), nor = new Float32Array(N * 3), col = new Uint8Array(N * 3);
  for (let j = 0, c = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++, c++) { pos[c * 3] = x0 + i * res; pos[c * 3 + 1] = y0 + j * res; pos[c * 3 + 2] = H[c]; nor[c * 3 + 2] = 1; }
  }
  const idx = new Uint32Array((nx - 1) * (ny - 1) * 6);
  let q = 0;
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      idx[q++] = a; idx[q++] = b; idx[q++] = d; idx[q++] = a; idx[q++] = d; idx[q++] = c;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3).setUsage(THREE.DynamicDrawUsage));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3, true).setUsage(THREE.DynamicDrawUsage));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3((S.box[0] + S.box[2]) / 2, (S.box[1] + S.box[3]) / 2, st.bottom / 2),
    Math.hypot(st.sx, st.sy, -st.bottom) / 2 + 1);
  mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.02 }));
  V.set('stock', mesh);
  // Seitenwände + Boden
  const per = 2 * (nx + ny);
  const wp = new Float32Array(per * 2 * 3), wn = new Float32Array(per * 2 * 3);
  const widx = [];
  let v = 0;
  const side = (cells, nxv, nyv) => {
    const start = v;
    for (const c of cells) {
      const i = c % nx, j = (c - i) / nx;
      for (let t = 0; t < 2; t++) { wp[v * 3] = x0 + i * res; wp[v * 3 + 1] = y0 + j * res; wn[v * 3] = nxv; wn[v * 3 + 1] = nyv; v++; }
    }
    for (let s = 0; s < cells.length - 1; s++) {
      const a = start + s * 2, b = a + 1, c2 = a + 2, d = a + 3;
      widx.push(a, b, d, a, d, c2);
    }
    return cells;
  };
  const front = [], back = [], left = [], right = [];
  for (let i = 0; i < nx; i++) { front.push(i); back.push((ny - 1) * nx + i); }
  for (let j = 0; j < ny; j++) { left.push(j * nx); right.push(j * nx + nx - 1); }
  const sides = [side(front, 0, -1), side(back, 0, 1), side(left, -1, 0), side(right, 1, 0)];
  const wg = new THREE.BufferGeometry();
  wg.setAttribute('position', new THREE.BufferAttribute(wp, 3).setUsage(THREE.DynamicDrawUsage));
  wg.setAttribute('normal', new THREE.BufferAttribute(wn, 3));
  wg.setIndex(widx);
  wg.boundingSphere = g.boundingSphere.clone();
  const wm = new THREE.Mesh(wg, new THREE.MeshStandardMaterial({ color: 0x8a6a40, roughness: 0.9, side: THREE.DoubleSide }));
  const bottom = new THREE.Mesh(new THREE.PlaneGeometry(st.sx, st.sy), new THREE.MeshStandardMaterial({ color: 0x5c4529, side: THREE.DoubleSide }));
  bottom.position.set((S.box[0] + S.box[2]) / 2, (S.box[1] + S.box[3]) / 2, st.bottom);
  walls = new THREE.Group();
  walls.add(wm, bottom);
  walls.userData = { sides: sides.flat(), wg };
  V.set('walls', walls);
  updateRows(0, ny - 1);
  updateWalls();
  applyVisibility();
}

function updateRows(ja, jb) {
  const st = S.stock, { nx, ny, res, H, top, bottom } = st;
  const g = mesh.geometry, pos = g.attributes.position.array, nor = g.attributes.normal.array, col = g.attributes.color.array;
  const j0 = Math.max(0, ja - 1), j1 = Math.min(ny - 1, jb + 1);
  const inv = 1 / (2 * res), depth = top - bottom;
  const mode = S.color, dev = st.dev;
  const T = tol();
  for (let j = j0; j <= j1; j++) {
    for (let i = 0; i < nx; i++) {
      const c = j * nx + i, h = H[c];
      pos[c * 3 + 2] = h;
      const hx = (H[i < nx - 1 ? c + 1 : c] - H[i > 0 ? c - 1 : c]) * inv;
      const hy = (H[j < ny - 1 ? c + nx : c] - H[j > 0 ? c - nx : c]) * inv;
      const l = 1 / Math.sqrt(hx * hx + hy * hy + 1);
      nor[c * 3] = -hx * l; nor[c * 3 + 1] = -hy * l; nor[c * 3 + 2] = l;
      let r, gg, b;
      if (h <= bottom + 1e-4) { r = C_THRU[0]; gg = C_THRU[1]; b = C_THRU[2]; } else if (mode === 'compare' && dev && S.partH) {
        const d = dev[c];
        if (Number.isNaN(d)) { const u = h < top - 1e-4; r = u ? 0.36 : 0.3; gg = u ? 0.4 : 0.33; b = u ? 0.44 : 0.36; } else if (d === 0) { r = 0.29; gg = 0.87; b = 0.5; } else if (d > 0) {
          const t = Math.min(1, (d - T) / 1.5); r = 0.35 - 0.12 * t; gg = 0.62 - 0.11 * t; b = 0.95;
        } else { r = 1; gg = 0.3; b = 0.31; }
      } else if (mode === 'depth') {
        if (h >= top - 1e-4) { r = 0.35; gg = 0.4; b = 0.44; } else {
          const t = Math.min(1, (top - h) / depth);
          r = 0.18 + 0.82 * t; gg = 0.83 - 0.14 * t; b = 0.75 - 0.75 * t;
        }
      } else if (h >= top - 1e-4) { r = C_TOP[0]; gg = C_TOP[1]; b = C_TOP[2]; } else {
        const t = Math.min(1, (top - h) / depth) * 0.35;
        r = C_CUT[0] - t * 0.3; gg = C_CUT[1] - t * 0.3; b = C_CUT[2] - t * 0.25;
      }
      col[c * 3] = r * 255; col[c * 3 + 1] = gg * 255; col[c * 3 + 2] = b * 255;
    }
  }
  const start = j0 * nx * 3, count = (j1 - j0 + 1) * nx * 3;
  for (const a of [g.attributes.position, g.attributes.normal, g.attributes.color]) {
    if (a.clearUpdateRanges) { a.clearUpdateRanges(); a.addUpdateRange(start, count); } else a.updateRange = { offset: start, count };
    a.needsUpdate = true;
  }
}

function updateWalls() {
  if (!walls) return;
  const { sides, wg } = walls.userData, H = S.stock.H, bot = S.stock.bottom;
  const wp = wg.attributes.position.array;
  for (let s = 0; s < sides.length; s++) { wp[s * 6 + 2] = H[sides[s]]; wp[s * 6 + 5] = bot; }
  wg.attributes.position.needsUpdate = true;
}

function recolor() { if (mesh) { updateRows(0, S.stock.ny - 1); V.render(); } }

/* ================================================================= 3D: Wege + Fräser */
const TRAIL = 400; // so viele zuletzt gefräste Wegstücke werden orange hervorgehoben

function buildPaths() {
  const P = S.P, M = P.moves;
  let nc = 0, nr = 0;
  for (let k = 0; k < P.n; k++) { const fl = M[k * STRIDE + 8]; if (fl & FLAGS.F_DWELL) continue; if (fl & FLAGS.F_RAPID) nr++; else nc++; }
  const cut = new Float32Array(nc * 6), rapid = new Float32Array(nr * 6);
  const pre = new Uint32Array(P.n + 1), preR = new Uint32Array(P.n + 1);
  let ic = 0, ir = 0;
  for (let k = 0; k < P.n; k++) {
    pre[k] = ic; preR[k] = ir;
    const o = k * STRIDE, fl = M[o + 8];
    if (fl & FLAGS.F_DWELL) continue;
    const arr = fl & FLAGS.F_RAPID ? rapid : cut, p = fl & FLAGS.F_RAPID ? ir++ : ic++;
    for (let q = 0; q < 6; q++) arr[p * 6 + q] = M[o + q];
  }
  pre[P.n] = ic; preR[P.n] = ir;
  S.cutPre = pre; S.rapidPre = preR;
  V.setPaths(cut, rapid);
  if (V.objs.paths) for (const ch of V.objs.paths.children) { ch.material.opacity = 0.3; ch.material.transparent = true; }
  const done = V.lines(cut, 0xffb000, 1);
  done.material.transparent = true;
  done.material.depthTest = false;
  done.geometry.setDrawRange(0, 0);
  done.renderOrder = 5;
  V.set('done', done);
}

/** Bereits gefahrene Wege ausblenden, die letzten TRAIL Stücke orange zeigen */
function updatePaths() {
  const P = S.P, k = S.k >= P.n ? P.n : S.k;
  const cNow = S.cutPre[k], rNow = S.rapidPre[k];
  const g = V.objs.paths;
  if (g) {
    const [cut, rapid] = g.children;
    if (cut) cut.geometry.setDrawRange(cNow * 2, Infinity);
    if (rapid) rapid.geometry.setDrawRange(rNow * 2, Infinity);
  }
  const partial = S.k < P.n && S.f > 0 && !(P.moves[S.k * STRIDE + 8] & FLAGS.F_RAPID) ? 1 : 0;
  const end = cNow + partial, start = Math.max(0, end - TRAIL);
  if (V.objs.done) V.objs.done.geometry.setDrawRange(start * 2, (end - start) * 2);
}

function buildTool() {
  V.set('tool', null);
  const grp = new THREE.Group();
  S.toolMeshes = S.tools.map((T) => {
    const g = new THREE.Group();
    const cutM = new THREE.MeshStandardMaterial({ color: 0x2dd4bf, metalness: 0.6, roughness: 0.35, transparent: true, opacity: 0.9 });
    const shM = new THREE.MeshStandardMaterial({ color: 0x9aa7b0, metalness: 0.7, roughness: 0.3 });
    const r = T.r, L = Math.max(T.cut || 0, 2 * r, 3);
    const add = (geo, m, z, rotate = true) => { const o = new THREE.Mesh(geo, m); if (rotate) o.rotation.x = Math.PI / 2; o.position.z = z; g.add(o); };
    if (T.kind === 'drill') {
      // Spiralbohrer: Kegelspitze + Spirale (dunkle Wendel angedeutet)
      const hTip = Math.max(0.05, T.tipLen || r * 0.6);
      add(new THREE.CylinderGeometry(r, 0.01, hTip, 24), cutM, hTip / 2);
      const Lb = Math.max(L, 3 * r + hTip);
      add(new THREE.CylinderGeometry(r, r, Lb - hTip, 24), cutM, hTip + (Lb - hTip) / 2);
      const helM = new THREE.MeshStandardMaterial({ color: 0x0f766e, metalness: 0.5, roughness: 0.5 });
      const turns = Math.max(2, Math.round((Lb - hTip) / (Math.PI * 2 * r * 0.55)));
      for (let k = 0; k < turns; k++) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(r * 1.005, Math.max(0.03, r * 0.12), 6, 24), helM);
        ring.position.z = hTip + (k + 0.5) * (Lb - hTip) / turns;
        ring.rotation.x = 0.45;
        g.add(ring);
      }
    } else if (T.kind === 'router') {
      // Kontur-/Raspelfräser: Zylinder mit Kreuzverzahnung (Ringe angedeutet)
      add(new THREE.CylinderGeometry(r, r, L, 24), cutM, L / 2);
      const rasM = new THREE.MeshStandardMaterial({ color: 0x115e59, metalness: 0.5, roughness: 0.6 });
      const n = Math.max(3, Math.round(L / Math.max(0.3, r * 0.7)));
      for (let k = 0; k < n; k++) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(r * 1.005, Math.max(0.02, r * 0.08), 4, 20), rasM);
        ring.position.z = (k + 0.5) * L / n;
        ring.rotation.x = k % 2 ? 0.35 : -0.35;
        g.add(ring);
      }
    } else if (T.type === 'ball') {
      add(new THREE.SphereGeometry(r, 24, 12, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), cutM, r, true);
      add(new THREE.CylinderGeometry(r, r, Math.max(0.01, L - r), 24), cutM, r + (L - r) / 2);
    } else if (T.type === 'vbit') {
      const hCone = Math.max(0.2, (r - (T.tip || 0)) / Math.tan(T.half || Math.PI / 6));
      add(new THREE.CylinderGeometry(r, Math.max(0.01, T.tip || 0.01), hCone, 24), cutM, hCone / 2);
      if (L > hCone) add(new THREE.CylinderGeometry(r, r, L - hCone, 24), cutM, hCone + (L - hCone) / 2);
    } else {
      add(new THREE.CylinderGeometry(r, r, L, 24), cutM, L / 2);
    }
    const shank = Math.max(r, 1.5875);
    add(new THREE.CylinderGeometry(shank, shank, 18, 24), shM, Math.max(L, 2 * r) + 9);
    g.visible = false;
    grp.add(g);
    return g;
  });
  grp.renderOrder = 6;
  V.set('tool', grp);
}

function applyVisibility() {
  const o = V.objs;
  if (o.paths) o.paths.visible = S.show.paths;
  if (o.done) o.done.visible = S.show.paths;
  if (o.tool) o.tool.visible = S.show.tool;
  if (o.part) o.part.visible = S.show.part;
  if (o.walls) o.walls.visible = S.show.clip;
  V.render();
}

function fitView(view) {
  if (!S.stock) return V.fit(view === 'front' ? 'iso' : view);
  const bb = [S.box[0], S.box[1], S.stock.bottom, S.box[2], S.box[3], 0];
  if (view === 'front') {
    const c = new THREE.Vector3((bb[0] + bb[3]) / 2, (bb[1] + bb[4]) / 2, bb[2] / 2);
    const size = Math.max(bb[3] - bb[0], (bb[5] - bb[2]) * 2, 20);
    const dist = size / (2 * Math.tan(V.camera.fov * Math.PI / 360)) * 1.2;
    V.camera.position.set(c.x, c.y - dist, c.z + dist * 0.25);
    V.camera.near = dist / 100; V.camera.far = dist * 20; V.camera.updateProjectionMatrix();
    V.controls.target.copy(c); V.controls.update(); V.render();
  } else V.fit(view, bb);
}

/* ================================================================= Abspielen */
const tBeg = (k) => (k > 0 ? S.P.moves[(k - 1) * STRIDE + 9] : 0);

/** Material bis zur Zeit T abtragen (höchstens budget ms). Gibt true zurück, wenn T erreicht ist. */
function advance(T, budget) {
  const P = S.P, M = P.moves, st = S.stock, t0 = performance.now();
  let n = 0;
  while (S.k < P.n) {
    const k = S.k, o = k * STRIDE, te = M[o + 9], tb = tBeg(k);
    const tool = S.tools[M[o + 10]];
    if (te <= T + 1e-9) {
      if (S.f < 1) st.apply(P, k, S.f, 1, tool);
      S.k++; S.f = 0;
    } else {
      const fr = te > tb ? Math.max(0, Math.min(1, (T - tb) / (te - tb))) : 0;
      if (fr > S.f) { st.apply(P, k, S.f, fr, tool); S.f = fr; }
      break;
    }
    if ((++n & 63) === 0 && performance.now() - t0 > budget) break;
  }
  S.t = S.k >= P.n ? P.total : tBeg(S.k) + S.f * (M[S.k * STRIDE + 9] - tBeg(S.k));
  return S.t >= T - 1e-9 || S.k >= P.n;
}

async function seek(T) {
  if (!S.P || S.busy) return;
  S.playing = false; updPlay();
  T = Math.max(0, Math.min(S.P.total, T));
  if (T < S.t - 1e-9) { S.stock.reset(); S.k = 0; S.f = 0; S.t = 0; }
  S.busy = true;
  const prog = $('#sim-prog');
  const big = T - S.t > 0;
  try {
    while (!advance(T, 40)) {
      if (big) { prog.classList.remove('hidden'); prog.firstElementChild.style.width = (S.t / Math.max(1e-9, T) * 100) + '%'; }
      refresh(true);
      await new Promise((r) => requestAnimationFrame(r));
    }
  } finally {
    S.busy = false;
    prog.classList.add('hidden');
  }
  refresh(true, true);
}

function step() {
  if (!S.P || S.busy || S.k >= S.P.n) return;
  S.playing = false; updPlay();
  let k = S.k;
  while (k < S.P.n - 1 && S.P.moves[k * STRIDE + 9] - tBeg(k) < 1e-9) k++; // Nullbewegungen überspringen
  advance(S.P.moves[k * STRIDE + 9], 1e9);
  refresh(true, true);
}

function jumpToLine(gl) {
  if (!S.P) return;
  const k = moveAtLine(S.P, gl);
  if (k >= S.P.n) return;
  seek(S.P.moves[k * STRIDE + 9]);
}

function togglePlay() {
  if (!S.P) return;
  if (S.k >= S.P.n && !S.playing) { seek(0).then(() => { S.playing = true; updPlay(); }); return; }
  S.playing = !S.playing;
  updPlay();
  if (!S.playing) refresh(true, true);
}

function updPlay() {
  const b = $('#sim-play');
  b.innerHTML = S.playing ? ICON.pause : ICON.play;
}

let lastFrame = performance.now();
function tick(now) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  if (S.playing && S.P && !S.busy) {
    const done = advance(S.t + dt * S.speed, 14);
    if (S.k >= S.P.n) { S.playing = false; updPlay(); refresh(true, true); }
    else refresh(false);
    void done;
  }
  requestAnimationFrame(tick);
}

/** Anzeige nachziehen. full = alles inkl. Prüfung/Auswertung; final = Vergleich neu rechnen */
function refresh(full, final) {
  if (!S.P || !mesh) return;
  const st = S.stock;
  if (final && S.color === 'compare') runCompare();
  const d = st.takeDirty();
  if (d) { updateRows(d[0], d[1]); updateWalls(); }
  // Fräserposition
  const P = S.P, M = P.moves;
  const k = Math.min(S.k, P.n - 1), o = k * STRIDE, f = S.k >= P.n ? 1 : S.f;
  const x = M[o] + (M[o + 3] - M[o]) * f, y = M[o + 1] + (M[o + 4] - M[o + 1]) * f, z = M[o + 2] + (M[o + 5] - M[o + 2]) * f;
  const fi = M[o + 10];
  S.toolMeshes.forEach((m, i) => { m.visible = i === fi; if (i === fi) m.position.set(x, y, z); });
  updatePaths();
  V.render();
  const now = performance.now();
  if (!full && now - S.lastUi < 120) return;
  S.lastUi = now;
  $('#sim-scrub').value = Math.round(S.t / Math.max(1e-9, P.total) * 1000);
  $('#sim-time').textContent = `${fmtTime(S.t)} / ${fmtTime(P.total)}`;
  renderStatus(k, x, y, z);
  if (full || now - (S.lastIss || 0) > 700) { S.lastIss = now; renderIssues(); renderStats(); }
  if (S.color === 'compare' && !final && now - S.lastCmp > 800) { runCompare(); updateRows(0, st.ny - 1); }
}

/* ================================================================= Anzeige-Texte */
function renderStatus(k, x, y, z) {
  const P = S.P, o = k * STRIDE, M = P.moves;
  const gl = M[o + 7], fi = M[o + 10], file = P.files[fi];
  const fl = M[o + 8];
  const T = S.tools[fi];
  const pct = P.total ? S.t / P.total * 100 : 100;
  $('#sim-status').innerHTML = `
    <span class="k">Datei</span><span class="v">${fi + 1}/${P.files.length} · ${esc(file.name)}</span>
    <span class="k">Zeile</span><span class="v">${(gl - file.lineOffset + 1).toLocaleString('de-DE')} / ${file.lineCount.toLocaleString('de-DE')}</span>
    <span class="k">Position</span><span class="v">X ${num(x, 2)}  Y ${num(y, 2)}  Z ${num(z, 2)}</span>
    <span class="k">Bewegung</span><span class="v">${fl & FLAGS.F_DWELL ? 'Warten (G4)' : fl & FLAGS.F_RAPID ? 'Eilgang G0' : (fl & FLAGS.F_ARC ? 'Bogen ' : 'G1 ') + Math.round(M[o + 6]) + ' mm/min'}</span>
    <span class="k">Spindel</span><span class="v" style="color:${fl & FLAGS.F_SPINDLE ? 'var(--teal)' : 'var(--muted)'}">${fl & FLAGS.F_SPINDLE ? 'an' : 'aus'}</span>
    <span class="k">Werkzeug</span><span class="v">${esc(T.name)}</span>
    <span class="k">Fortschritt</span><span class="v">${pct.toFixed(1)} %</span>`;
  // G-Code-Ausschnitt
  const a = Math.max(file.lineOffset, gl - 8), b = Math.min(file.lineOffset + file.lineCount - 1, a + 19);
  const out = [];
  for (let l = a; l <= b; l++) {
    const t = P.lines[l] || '';
    out.push(`<div data-gl="${l}" class="${l === gl ? 'cur' : ''}${/^\s*[(;]/.test(t) ? ' cmt' : ''}"><span>${l - file.lineOffset + 1}</span>${esc(t)}</div>`);
  }
  $('#sim-code').innerHTML = out.join('');
  const pill = $('#pill-sim');
  const errs = allIssues().filter((i) => i.level === 'err').length;
  pill.className = 'pill ' + (errs ? 'bad' : S.k >= P.n ? 'ok' : 'warn');
  pill.textContent = S.k >= P.n ? (errs ? `Simulation: ${errs} Fehler` : 'Simulation ✔') : `Simulation ${pct.toFixed(0)} %`;
  $$('#sim-files .sf').forEach((el, i) => el.classList.toggle('cur', i === fi));
}

function allIssues() {
  if (!S.P) return [];
  const st = S.stock;
  const dyn = S.k >= S.P.n ? st.finalIssues() : st.issues.list();
  return [...dyn, ...S.P.issues.list()].sort((a, b) => ({ err: 0, warn: 1, info: 2 }[a.level] - { err: 0, warn: 1, info: 2 }[b.level]));
}

function renderIssues() {
  if (!S.P) return;
  const list = allIssues();
  const P = S.P;
  const errs = list.filter((i) => i.level === 'err').length, warns = list.filter((i) => i.level === 'warn').length;
  const badge = $('#sim-iss-badge');
  badge.className = 'badge ' + (errs ? 'red' : warns ? 'amber' : 'teal');
  badge.textContent = errs ? `${errs} Fehler` : warns ? `${warns} Hinweise` : (S.k >= P.n ? 'alles ok' : 'läuft …');
  const lineBtn = (gl) => {
    if (gl === undefined || gl < 0) return '';
    const fi = P.files.findIndex((f) => gl >= f.lineOffset && gl < f.lineOffset + f.lineCount);
    const f = P.files[fi];
    return `<button data-gl="${gl}" title="Bis zu dieser Zeile simulieren">${P.files.length > 1 ? (fi + 1) + ':' : ''}${f ? gl - f.lineOffset + 1 : gl + 1}</button>`;
  };
  const head = S.k < P.n ? '<div class="help">Kollisionen werden während des Abspielens erkannt – für das vollständige Ergebnis bis zum Ende (Taste „Ende“) simulieren.</div>' : '';
  $('#sim-issues').innerHTML = head + (list.length ? list.map((i) => `<div class="issue ${i.level}">
      <span class="cnt">${i.count > 1 ? i.count + '×' : ''}</span>${esc(i.text)}
      ${i.lines && i.lines.length ? `<div class="lns">${i.lines.slice(0, 12).map(lineBtn).join('')}${i.lines.length > 12 ? `<span class="small muted">+${i.lines.length - 12}</span>` : ''}</div>` : ''}</div>`).join('')
    : `<div class="issue info">${S.k >= P.n ? 'Keine Probleme gefunden. Der G-Code passt zum CNC-Dashboard (GRBL 1.1).' : 'Bisher keine Probleme.'}</div>`);
}

function renderStats() {
  if (!S.P) return;
  const P = S.P, st = S.stock;
  $('#sim-stats').innerHTML = `
    <span class="k">Laufzeit (geschätzt)</span><span class="v">${fmtTime(P.total)}</span>
    <span class="k">Fräsweg</span><span class="v">${(P.cutLen / 1000).toFixed(2)} m</span>
    <span class="k">Eilgangweg</span><span class="v">${(P.rapidLen / 1000).toFixed(2)} m</span>
    <span class="k">Abgetragen</span><span class="v">${(st.removed / 1000).toFixed(2)} cm³</span>
    <span class="k">Tiefster Punkt</span><span class="v">${Number.isFinite(st.minTip) ? 'Z ' + num(st.minTip, 2) : '–'}</span>
    <span class="k">Rohteil</span><span class="v">${num(st.sx, 1)} × ${num(st.sy, 1)} × ${num(-st.bottom, 1)} mm</span>`;
  const c = S.cmp;
  if (!S.partH) { $('#sim-cmp-res').innerHTML = `<div class="help">${esc(S.cmpNote || '')}</div>`; return; }
  if (!c) { $('#sim-cmp-res').innerHTML = '<div class="help">Soll-Ist-Vergleich: Farbmodus „Soll-Ist“ wählen oder bis zum Ende simulieren.</div>'; return; }
  const pr = (n) => (c.cells ? n / c.cells * 100 : 0);
  $('#sim-cmp-res').innerHTML = `<div class="sep" style="margin:4px 0 8px"></div>
    <div class="small muted mono" style="margin-bottom:6px">SOLL-IST (±${tol()} mm Höhe, ±${num(c.lateral, 2)} mm seitlich)</div>
    <div class="cmpbar"><i style="width:${pr(c.ok)}%;background:#4ade80"></i><i style="width:${pr(c.rest)}%;background:#3b82f6"></i><i style="width:${pr(c.gouge)}%;background:#ff4d4f"></i></div>
    <div class="kv small" style="margin-top:6px">
      <span class="k" style="color:#4ade80">im Toleranzband</span><span class="v">${pr(c.ok).toFixed(1)} %</span>
      <span class="k" style="color:#60a5fa">Restmaterial</span><span class="v">${pr(c.rest).toFixed(1)} % · max ${num(c.maxRest, 2)} mm</span>
      <span class="k" style="color:#ff6b6d">Bauteil verletzt</span><span class="v">${pr(c.gouge).toFixed(1)} % · max ${num(c.maxGouge, 2)} mm</span></div>
    ${c.gouge && c.maxGouge > 0.2 ? '<div class="errbox" style="margin-top:6px">Der Fräser schneidet ins Bauteil – Werkzeug/Werkzeugwahl oder G-Code prüfen.</div>' : ''}
    ${S.k >= S.P.n && c.rest && c.maxRest > 0.5 ? '<div class="help" style="margin-top:6px">Restmaterial bleibt meist in Innenecken (Fräserradius), engen Taschen oder wenn Schlichten fehlt.</div>' : ''}`;
}

function runCompare() {
  if (!S.partH || !S.stock) return;
  S.cmp = S.stock.compare(S.partH, S.partFloor, tol());
  S.lastCmp = performance.now();
  renderStats();
}

function legend() {
  const L = {
    material: [['#9e7845', 'unbearbeitet'], ['#dbb87f', 'gefräst'], ['#1a1c1f', 'durchgefräst'], ['#ffb000', 'zuletzt gefahren'], ['#2dd4bf', 'noch zu fräsen']],
    depth: [['#2dd4bf', 'flach'], ['#ffb000', 'tief'], ['#5a666f', 'unbearbeitet']],
    compare: [['#4ade80', 'im Toleranzband'], ['#3b82f6', 'Restmaterial'], ['#ff4d4f', 'Bauteil verletzt'], ['#5a666f', 'außerhalb Teil']],
  }[S.color];
  $('#sim-legend').innerHTML = L.map(([c, t]) => `<span><i style="background:${c}"></i>${t}</span>`).join('');
}

function onKey(e) {
  if (!$('#tab-sim').classList.contains('active') || !S.P) return;
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName) && document.activeElement.type !== 'range') return;
  if (!$('#modal').classList.contains('hidden')) return;
  if (e.code === 'Space') { e.preventDefault(); if (document.activeElement.tagName === 'BUTTON') document.activeElement.blur(); togglePlay(); } else if (e.key === 'ArrowRight') { e.preventDefault(); step(); } else if (e.key === 'Home') { e.preventDefault(); seek(0); } else if (e.key === 'End') { e.preventDefault(); seek(S.P.total); }
}
