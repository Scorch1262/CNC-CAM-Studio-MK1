// CAM-Reiter: STEP laden, ausrichten, Rohteil, Material, Bearbeitungen, Berechnung, G-Code speichern
// (Grundlage: CNC-Dashboard-MK1, erweitert um Speichern, Senden ans Dashboard, Projekte und Simulation)
import { $, $$, api, calc, dialog, esc, fmtTime, MILL_TYPES, run, toast } from './api.js';
import { store } from './profiles.js';
import { Viewer } from './viewer.js';

const OPS = [
  { type: 'face', name: 'Planfräsen', tool: 'flat', fields: ['feed', 'plunge', 'rpm', 'doc', 'stepover'],
    help: 'Nimmt den Überstand oben ab, damit die Oberfläche plan ist.' },
  { type: 'rough', name: 'Schruppen', tool: 'flat', fields: ['feed', 'plunge', 'rpm', 'doc', 'stepover', 'allowance', 'maxDepth'],
    checks: [['contourPass', 'Konturgang je Ebene', true], ['ramp', 'Rampe beim Eintauchen ins Material', true]],
    help: 'Räumt das Material Ebene für Ebene aus und lässt das Aufmaß stehen.' },
  { type: 'finish', name: 'Schlichten', tool: 'ball', fields: ['feed', 'plunge', 'rpm', 'stepover', 'allowance', 'direction'],
    help: 'Fährt die Oberfläche zeilenweise ab (3D). Kugelfräser für Rundungen, Schaftfräser für ebene Flächen.' },
  { type: 'drill', name: 'Bohren', tool: 'drill', fields: ['rpm', 'plunge', 'peck', 'overcut', 'tol'],
    labels: { plunge: 'Bohrvorschub (mm/min)', overcut: 'Durchbohren (mm)' },
    checks: [['pilot', 'Größere Bohrungen mittig vorbohren', false], ['skipContour', 'Gebohrte Löcher beim Konturschnitt auslassen', true]],
    help: 'Erkennt runde Bohrungen im Teil und bohrt sie mit passenden Bohrern (Ø ± Toleranz), mit Spanbruch. „Automatisch“ nimmt alle Bohrer der Bibliothek – je Bohrer eine Datei.' },
  { type: 'contour', name: 'Kontur ausschneiden', tool: 'flat', fields: ['feed', 'plunge', 'rpm', 'doc', 'overcut', 'tabs_count', 'tabs_width', 'tabs_height'],
    checks: [['conventional', 'Gegenlauf statt Gleichlauf', false]],
    help: 'Schneidet das Teil inkl. Durchbrüchen aus. Haltestege halten es im Rohteil fest. Opferplatte unterlegen!' },
];
const LABEL = {
  feed: 'Vorschub (mm/min)', plunge: 'Eintauchen (mm/min)', rpm: 'Drehzahl (U/min)', doc: 'Zustellung (mm)',
  stepover: 'Bahnabstand (mm)', allowance: 'Aufmaß (mm)', maxDepth: 'Max. Tiefe (0 = alles)', overcut: 'Durchstich (mm)',
  tabs_count: 'Haltestege', tabs_width: 'Stegbreite (mm)', tabs_height: 'Steghöhe (mm)', direction: 'Richtung',
  peck: 'Spanbruch (× Ø, 0 = ohne)', tol: 'Ø-Toleranz (mm)',
};
const AUTO = '__auto';
const label = (o, f) => (o.labels && o.labels[f]) || LABEL[f];
const drills = () => store.tools.filter((t) => t.type === 'drill').sort((a, b) => a.diameter - b.diameter);
const toolsFor = (o) => (o.type === 'drill' ? drills() : store.tools.filter((t) => MILL_TYPES.includes(t.type) || !t.type));

const S = { file: null, bytes: null, part: null, positions: null, up: '+Z', rot: 0, result: null, busy: false, ops: {}, stale: false, partVisible: true };
let worker, viewer, ctx, seq = 0;
const pending = new Map();

export function call(cmd, data = {}, transfer = [], onProgress) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    worker.postMessage({ id, cmd, ...data }, transfer);
  });
}

function startWorker() {
  worker = new Worker('/static/js/cam-worker.js?v=' + document.body.dataset.version);
  worker.onmessage = (e) => {
    const m = e.data, p = pending.get(m.id);
    if (!p) return;
    if (m.progress !== undefined) { p.onProgress && p.onProgress(m.progress, m.text); return; }
    pending.delete(m.id);
    m.ok ? p.resolve(m) : p.reject(new Error(m.error));
  };
  worker.onerror = (e) => { for (const p of pending.values()) p.reject(new Error(e.message || 'Fehler im CAM-Rechenkern')); pending.clear(); };
}

const mat = () => store.materials.find((m) => m.id === $('#cam-mat').value);
const toolById = (id) => store.tools.find((t) => t.id === id);
const val = (id) => parseFloat($(id).value);

export function initCam(context) {
  ctx = context;
  startWorker();
  viewer = new Viewer($('#cam-view'));
  viewer.setGrid(300, 180);
  viewer.fit('iso', [0, 0, -20, 120, 80, 0]);

  const drop = $('#cam-drop');
  drop.addEventListener('click', () => $('#cam-file').click());
  $('#cam-file').addEventListener('change', (e) => { if (e.target.files[0]) loadFile(e.target.files[0]); e.target.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  // Datei auch irgendwo im CAM-Reiter fallen lassen
  $('#tab-cam').addEventListener('dragover', (e) => e.preventDefault());
  $('#tab-cam').addEventListener('drop', (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (!f) return;
    if (/\.camstudio$/i.test(f.name)) openProject(f); else loadFile(f);
  });
  $('#prj-open').addEventListener('click', () => $('#prj-file').click());
  $('#prj-file').addEventListener('change', (e) => { if (e.target.files[0]) openProject(e.target.files[0]); e.target.value = ''; });
  $('#prj-save').addEventListener('click', saveProject);

  $$('#cam-up [data-up]').forEach((b) => b.addEventListener('click', () => { S.up = b.dataset.up; chips('#cam-up', b); prepare(true); }));
  $$('#cam-rot [data-rot]').forEach((b) => b.addEventListener('click', () => { S.rot = +b.dataset.rot; chips('#cam-rot', b); prepare(true); }));
  ['#st-x', '#st-y', '#st-z', '#st-top', '#cam-origin', '#cam-res'].forEach((s) => $(s).addEventListener('change', () => { markStale(); drawScene(); }));
  $('#st-fit').addEventListener('click', () => { fitStock(); drawScene(); markStale(); });
  $('#cam-mat').addEventListener('change', () => { matNote(); for (const o of OPS) applyDefaults(o.type); markStale(); });
  $('#cam-calc').addEventListener('click', compute);
  $$('[data-cview]').forEach((b) => b.addEventListener('click', () => viewer.fit(b.dataset.cview)));
  $('#cam-toggle-part').addEventListener('click', () => { S.partVisible = !S.partVisible; viewer.setPartVisible(S.partVisible); });
  $('#cam-files').addEventListener('click', onFileAction);
  $('#cam-pathsel').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ps]');
    if (!b || !S.result) return;
    $$('#cam-pathsel .chip').forEach((c) => c.classList.toggle('on', c === b));
    const i = +b.dataset.ps;
    viewer.setPathRange(i < 0 ? null : S.result.files[i].range);
  });

  buildOps();
  window.addEventListener('profiles-changed', () => { fillMaterials(); refreshToolSelects(); });
}

function chips(sel, on) { $$(sel + ' .chip').forEach((c) => c.classList.toggle('on', c === on)); }

function fillMaterials() {
  const sel = $('#cam-mat');
  const cur = sel.value || localStorage.getItem('cam-mat') || 'm-mdf';
  const cats = [...new Set(store.materials.map((m) => m.category))];
  sel.innerHTML = cats.map((c) => `<optgroup label="${esc(c)}">${store.materials.filter((m) => m.category === c)
    .map((m) => `<option value="${m.id}">${esc(m.name)}${m.builtin ? '' : ' ★'}</option>`).join('')}</optgroup>`).join('');
  sel.value = store.materials.some((m) => m.id === cur) ? cur : (store.materials[0] || {}).id;
  matNote();
}

function matNote() {
  const m = mat();
  try { localStorage.setItem('cam-mat', $('#cam-mat').value); } catch (e) { /* ohne Speicher */ }
  $('#cam-mat-note').textContent = m ? (m.note || '') : '';
}

/* ---------------------------------------------------------- Bearbeitungen */
function buildOps() {
  $('#cam-ops').innerHTML = OPS.map((o, n) => `
    <div class="op" data-op="${o.type}">
      <div class="op-h"><input type="checkbox" data-en="${o.type}"><span class="n">${n + 1}</span><span class="t">${o.name}</span>
        <span class="grow"></span><span class="badge" data-tbadge="${o.type}"></span></div>
      <div class="op-b">
        <div class="help">${o.help}</div>
        <label class="f">Werkzeug<select data-tool="${o.type}"></select></label>
        <div class="grid2">${o.fields.map((f) => f === 'direction'
          ? `<label class="f">${label(o, f)}<select data-f="${f}"><option value="x">entlang X</option><option value="y">entlang Y</option><option value="xy">X und Y (kreuz)</option></select></label>`
          : `<label class="f">${label(o, f)}<input type="number" data-f="${f}" step="any" min="0"></label>`).join('')}</div>
        ${o.type === 'drill' ? '<div class="help" data-dauto></div>' : ''}
        ${(o.checks || []).map(([k, l, d]) => `<label class="chk"><input type="checkbox" data-c="${k}" ${d ? 'checked' : ''}>${l}</label>`).join('')}
        <div class="row"><button class="btn sm" data-reset="${o.type}">Werte aus Materialprofil</button></div>
      </div>
    </div>`).join('');
  for (const o of OPS) {
    const el = $(`[data-op="${o.type}"]`);
    const en = el.querySelector('[data-en]');
    en.checked = o.type !== 'face';   // Bohren ist aktiv: Bohrungen werden immer mit berücksichtigt
    el.classList.toggle('on', en.checked);
    en.addEventListener('change', () => { el.classList.toggle('on', en.checked); markStale(); });
    el.querySelector('.op-h').addEventListener('click', (e) => { if (e.target !== en) { en.checked = !en.checked; en.dispatchEvent(new Event('change')); } });
    el.querySelector('[data-tool]').addEventListener('change', () => { applyDefaults(o.type); markStale(); });
    el.querySelector('[data-reset]').addEventListener('click', () => { applyDefaults(o.type); markStale(); });
    el.querySelectorAll('[data-f],[data-c]').forEach((i) => i.addEventListener('change', markStale));
  }
}

function refreshToolSelects() {
  for (const o of OPS) {
    const sel = $(`[data-tool="${o.type}"]`);
    const cur = sel.value;
    const list = toolsFor(o);
    const opts = list.map((t) => `<option value="${t.id}">${esc(t.name)}${t.builtin ? '' : ' ★'}</option>`).join('');
    if (o.type === 'drill') {
      sel.innerHTML = list.length ? `<option value="${AUTO}">Automatisch – passende Bohrer aus der Bibliothek (${list.length})</option>${opts}`
        : `<option value="${AUTO}">– kein Bohrer: unter Profile anlegen (Typ „Bohrer“) –</option>`;
      sel.value = cur && (cur === AUTO || list.some((t) => t.id === cur)) ? cur : AUTO;
      applyDefaults(o.type);
      continue;
    }
    sel.innerHTML = list.length ? opts : '<option value="">– kein Werkzeug: unter Profile anlegen –</option>';
    if (list.some((t) => t.id === cur)) sel.value = cur;
    else {
      const pref = list.find((t) => t.type === o.tool && Math.abs(t.diameter - 3.175) < 0.01) || list.find((t) => t.type === o.tool) || list[0];
      if (pref) sel.value = pref.id;
    }
    applyDefaults(o.type);
  }
}

function applyDefaults(type) {
  const el = $(`[data-op="${type}"]`);
  const tsel = el.querySelector('[data-tool]').value;
  const m = mat();
  if (type === 'drill') return drillDefaults(el, tsel, m);
  const tool = toolById(tsel);
  el.querySelector('[data-tbadge]').textContent = tool ? `Ø${tool.diameter}${tool.type === 'router' ? ' Kontur' : ''}` : '';
  const v = calc(m, tool, store.settings);
  if (!v || !tool) return;
  const D = tool.diameter;
  const r2 = (x) => Math.round(x * 100) / 100;
  const set = {
    face: { feed: v.feed, plunge: v.plunge, rpm: v.rpm, doc: r2(Math.min(v.doc, 1)), stepover: r2(0.6 * D) },
    rough: { feed: v.feed, plunge: v.plunge, rpm: v.rpm, doc: v.doc, stepover: v.stepover, allowance: v.allowance, maxDepth: 0 },
    finish: { feed: v.feed, plunge: v.plunge, rpm: v.rpm, stepover: v.finish, allowance: 0, direction: 'x' },
    contour: { feed: Math.max(10, Math.round(v.feed * 0.8 / 10) * 10), plunge: v.plunge, rpm: v.rpm, doc: v.doc, overcut: 0.2,
      tabs_count: 4, tabs_width: r2(Math.max(3, D * 1.2)), tabs_height: r2(Math.min(1.5, Math.max(0.5, (val('#st-z') || 6) / 4))) },
  }[type];
  for (const [k, x] of Object.entries(set)) { const i = el.querySelector(`[data-f="${k}"]`); if (i) i.value = x; }
}

function drillDefaults(el, tsel, m) {
  const list = drills();
  const auto = tsel === AUTO;
  const tool = auto ? list[0] : toolById(tsel);
  el.querySelector('[data-tbadge]').textContent = auto ? (list.length ? `${drillSet(m).length} Ø` : 'kein Bohrer') : tool ? `Ø${tool.diameter}` : '';
  const v = calc(m, tool, store.settings) || {};
  const set = { rpm: v.rpm, plunge: v.plunge, peck: v.peck ?? 3, overcut: 0.3, tol: 0.1 };
  for (const [k, x] of Object.entries(set)) { const i = el.querySelector(`[data-f="${k}"]`); if (i && x !== undefined) i.value = x; }
  for (const k of ['rpm', 'plunge']) el.querySelector(`[data-f="${k}"]`).disabled = auto;
  el.querySelector('[data-dauto]').textContent = auto
    ? (list.length ? `Drehzahl und Bohrvorschub werden je Bohrer aus Material und Werkzeug berechnet: ${drillSet(m).map((d) => 'Ø' + String(d.tool.diameter).replace('.', ',')).join(' · ')} mm.` : 'Keine Bohrer in der Bibliothek – Bohrungen werden dann nicht gebohrt.')
    : (v.reduced ? `Herstellerdrehzahl ${tool.rpm} U/min wird nicht erreicht – Vorschub auf ${v.rpm} U/min umgerechnet.` : '');
}

/* je Durchmesser ein Bohrer: eigene Werkzeuge zuerst, bei Platinen VHM-Platinenbohrer (130°), sonst HSS (118°) */
function drillSet(m) {
  const pcb = /platine/i.test((m && m.category) || '');
  const by = new Map();
  for (const t of drills()) {
    const k = Math.round(t.diameter * 1000);
    const score = (x) => (x.builtin ? 0 : 4) + ((pcb ? x.angle >= 125 : x.angle < 125) ? 2 : 0);
    if (!by.has(k) || score(t) > score(by.get(k))) by.set(k, t);
  }
  return [...by.values()].map((t) => { const v = calc(m, t, store.settings) || {}; return { tool: t, rpm: v.rpm, plunge: v.plunge }; });
}

function opParams() {
  return OPS.map((o) => {
    const el = $(`[data-op="${o.type}"]`);
    const tsel = el.querySelector('[data-tool]').value;
    const p = { type: o.type, enabled: el.querySelector('[data-en]').checked, tool: toolById(tsel) };
    el.querySelectorAll('[data-f]').forEach((i) => { p[i.dataset.f] = i.tagName === 'SELECT' ? i.value : parseFloat(i.value); });
    el.querySelectorAll('[data-c]').forEach((i) => { p[i.dataset.c] = i.checked; });
    if (o.type === 'drill' && tsel === AUTO) { p.auto = true; p.tool = null; p.drills = drillSet(mat()); }
    if (o.type === 'contour') p.tabs = { count: p.tabs_count, width: p.tabs_width, height: p.tabs_height };
    return p;
  });
}

/* ---------------------------------------------------------- Datei + Ausrichtung */
async function loadFile(file, keepSetup = false) {
  if (S.busy) return false;
  const ext = file.name.split('.').pop().toLowerCase();
  if (!['stp', 'step', 'igs', 'iges', 'stl', 'brep'].includes(ext)) { toast('Bitte eine STEP-Datei (.stp/.step), IGES oder STL wählen', 'err'); return false; }
  S.busy = true;
  setProg(1, 'Lese ' + file.name + ' …');
  try {
    const buf = file.buffer || await file.arrayBuffer();
    S.bytes = buf.slice(0);
    const r = await call('load', { name: file.name, buffer: buf }, [buf], setProg);
    S.file = { name: file.name, size: S.bytes.byteLength, tris: r.triangles, bbox: r.bbox };
    const b = r.bbox;
    $('#cam-fileinfo').innerHTML = `<span class="k">Datei</span><span class="v">${esc(file.name)}</span>
      <span class="k">Dreiecke</span><span class="v">${r.triangles.toLocaleString('de-DE')}</span>
      <span class="k">Modellmaße</span><span class="v">${(b[3] - b[0]).toFixed(1)} × ${(b[4] - b[1]).toFixed(1)} × ${(b[5] - b[2]).toFixed(1)} mm</span>`;
    $('#cam-fileinfo').classList.remove('hidden');
    S.busy = false;
    await prepare(!keepSetup);
    setProg(null);
    $('#cam-empty').classList.add('hidden');
    $('#prj-save').disabled = false;
    window.dispatchEvent(new Event('cam-part-changed'));
    return true;
  } catch (e) {
    S.busy = false;
    setProg(null);
    toast(e.message, 'err');
    return false;
  }
}

async function prepare(refit) {
  if (!S.file) return;
  const r = await call('prepare', { up: S.up, rotZ: S.rot });
  S.part = { w: r.w, d: r.d, h: r.h };
  S.positions = r.positions;
  $('#cam-partdim').innerHTML = `<span class="k">Teil (ausgerichtet)</span><span class="v">${r.w.toFixed(2)} × ${r.d.toFixed(2)} × ${r.h.toFixed(2)} mm</span>`;
  if (refit) fitStock();
  clearResult();
  drawScene(true);
  $('#cam-calc').disabled = false;
  window.dispatchEvent(new Event('cam-part-changed'));
}

function fitStock() {
  if (!S.part) return;
  const m = Math.max(0, val('#st-margin') || 0);
  const top = Math.max(0, val('#st-top') || 0);
  $('#st-x').value = Math.ceil((S.part.w + 2 * m) * 2) / 2;
  $('#st-y').value = Math.ceil((S.part.d + 2 * m) * 2) / 2;
  $('#st-z').value = Math.ceil((S.part.h + top) * 10) / 10;
  applyDefaults('contour');
}

function stock() {
  return { x: val('#st-x'), y: val('#st-y'), z: val('#st-z'), top: Math.max(0, val('#st-top') || 0) };
}

function drawScene(refit) {
  const st = stock();
  if (!(st.x > 0 && st.y > 0 && st.z > 0)) return;
  viewer.setStock(st.x, st.y, st.z);
  if (S.part) viewer.setPart(S.positions, (st.x - S.part.w) / 2, (st.y - S.part.d) / 2, -st.top);
  const c = $('#cam-origin').value === 'center';
  viewer.setOrigin(c ? st.x / 2 : 0, c ? st.y / 2 : 0, 0);
  viewer.setPartVisible(S.partVisible);
  if (refit) viewer.fit('iso');
}

/* ---------------------------------------------------------- Berechnen */
function setProg(p, t) {
  const bar = $('#cam-prog');
  if (p === null) { bar.classList.add('hidden'); $('#cam-prog-t').textContent = ''; return; }
  bar.classList.remove('hidden');
  bar.firstElementChild.style.width = Math.max(1, Math.min(100, p)) + '%';
  if (t) $('#cam-prog-t').textContent = t;
}

function markStale() {
  if (S.result && !S.stale) {
    S.stale = true;
    $('#cam-files').insertAdjacentHTML('afterbegin', '<div class="warnbox" id="cam-stale">Einstellungen geändert – bitte neu berechnen.</div>');
    $$('#cam-files [data-fa]').forEach((b) => (b.disabled = true));
  }
}

function clearResult() {
  S.result = null; S.stale = false;
  $('#cam-files').innerHTML = ''; $('#cam-warn').innerHTML = ''; $('#cam-stats').textContent = ''; $('#cam-pathsel').innerHTML = '';
  viewer.setPaths(null, null);
  viewer.setHoles([]);
}

async function compute() {
  if (S.busy || !S.part) return;
  const st = stock();
  if (!(st.x > 0 && st.y > 0 && st.z > 0)) return toast('Bitte gültige Rohteilmaße eingeben', 'err');
  const ops = opParams();
  for (const o of ops.filter((x) => x.enabled)) {
    if (o.type === 'drill') {
      if (!o.auto && !(o.rpm > 0 && o.plunge > 0)) return toast('Bohren: Drehzahl und Bohrvorschub fehlen', 'err');
      if (!(o.tol > 0)) return toast('Bohren: Ø-Toleranz muss größer 0 sein', 'err');
      continue;
    }
    if (o.tool && o.tool.type === 'drill') return toast(`${OPS.find((x) => x.type === o.type).name}: Ein Bohrer kann nicht fräsen – bitte einen Fräser wählen`, 'err');
    if (!o.tool) return toast(`${OPS.find((x) => x.type === o.type).name}: kein Werkzeug gewählt – unter Profile → Werkzeuge eines anlegen`, 'err');
    for (const k of ['feed', 'plunge', 'rpm', 'stepover']) if (k in o && !(o[k] > 0)) return toast(`${OPS.find((x) => x.type === o.type).name}: ${LABEL[k]} fehlt`, 'err');
    if ('doc' in o && !(o.doc > 0)) return toast('Zustellung muss größer 0 sein', 'err');
  }
  const s = store.settings;
  const m = mat();
  const params = {
    generator: 'CNC-CAM-Studio-MK1', version: 'v' + document.body.dataset.version, partName: S.file.name, orient: `${S.up}/${S.rot}`, materialName: m ? m.name : '-',
    origin: $('#cam-origin').value, safeZ: s.safe_z || 5, res: val('#cam-res') || 0, stock: st, ops,
    machine: { max_feed_xy: s.max_feed_xy, max_rpm: s.max_rpm, s_max: s.s_max, spindle_delay: s.spindle_delay },
  };
  S.busy = true;
  $('#cam-calc').disabled = true;
  clearResult();
  setProg(1, 'Starte Berechnung …');
  try {
    const r = await call('cam', { params }, [], setProg);
    S.result = r.result;
    const ext = s.out_ext || '.nc';
    for (const f of S.result.files) f.name = f.name.replace(/\.nc$/, ext);
    S.result.meta = { material: m ? m.name : '', stock: st, origin: params.origin, up: S.up, rot: S.rot };
    showResult();
    window.dispatchEvent(new Event('cam-result'));
  } catch (e) {
    $('#cam-warn').innerHTML = `<div class="errbox">${esc(e.message)}</div>`;
  } finally {
    S.busy = false;
    $('#cam-calc').disabled = false;
    setProg(null);
  }
}

function showResult() {
  const r = S.result;
  viewer.setPaths(r.preview.cut, r.preview.rapid);
  $('#cam-pathsel').innerHTML = r.files.length > 1 ? `<button class="chip on" data-ps="-1">Alle Wege</button>` +
    r.files.map((f, i) => `<button class="chip" data-ps="${i}">${i + 1}: ${esc(f.ops.join(' + '))}</button>`).join('') : '';
  $('#cam-stats').textContent = `${r.files.length} Datei(en) · ≈ ${fmtTime(r.seconds)} · Raster ${r.res} mm · ${r.ms} ms`;
  $('#cam-warn').innerHTML = (r.warnings.length ? `<div class="warnbox"><ul>${r.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : '') +
    ((r.info || []).length ? `<div class="infobox"><ul>${r.info.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : '');
  viewer.setHoles(r.holes || []);
  const many = r.files.length > 1;
  $('#cam-files').innerHTML = (many ? `<div class="help">Mehrere Werkzeuge → je Werkzeug eine Datei. Nach jedem Werkzeugwechsel am Dashboard Z neu antasten.</div>` : '') +
    `<div class="row" style="margin:2px 0 8px"><button class="btn primary grow" data-fa="sim-all">▶ ${many ? 'ALLE SIMULIEREN' : 'SIMULIEREN'}</button></div>` +
    r.files.map((f, i) => `<div class="file">
      <div><div class="nm">${esc(f.name)}</div><div class="small muted">${esc(f.tool)} · ${f.ops.join(', ')}</div>
        <div class="small mono">≈ ${fmtTime(f.seconds)} · ${f.lines.toLocaleString('de-DE')} Zeilen · ${(f.cutLength / 1000).toFixed(1)} m Fräsweg</div></div>
      <div style="display:flex;flex-direction:column;gap:4px">
        <button class="btn sm teal" data-fa="save" data-i="${i}">Speichern …</button>
        <button class="btn sm" data-fa="dash" data-i="${i}" title="Auf dem Raspberry Pi im CNC-Dashboard speichern">An Dashboard</button>
        <button class="btn sm" data-fa="sim" data-i="${i}">Simulieren</button></div></div>`).join('') +
    (many ? `<div class="row" style="margin-top:8px"><button class="btn sm teal" data-fa="save-all">Alle speichern (Ordner) …</button>
      <button class="btn sm" data-fa="dash-all">Alle an Dashboard</button></div>` : '');
}

export function jobMeta(f) {
  return { tool: f.tool, material: S.result ? S.result.meta.material : '', ops: f.ops, seconds: f.seconds,
    stock: S.result ? S.result.meta.stock : null, source: S.file ? S.file.name : '', generator: 'CNC-CAM-Studio-MK1 v' + document.body.dataset.version };
}

export async function saveGcode(name, gcode) {
  const r = await run(() => api('/api/save', { body: { name, content: gcode, kind: 'gcode' } }));
  if (r && r.path) toast('Gespeichert: ' + r.path);
  return r && r.path;
}

export async function sendToDashboard(name, gcode, meta) {
  const load = await dialog('An CNC-Dashboard senden', `<div>„${esc(name)}“ wird auf dem Raspberry Pi im CNC-Dashboard gespeichert.</div>
    <label class="chk"><input type="checkbox" id="dash-load"> danach direkt als Job laden</label>
    <div class="help">Vor dem Start an der Fräse: Werkzeug einspannen, Nullpunkt setzen, Z antasten.</div>`,
  [{ label: 'Senden', cls: 'primary', value: () => $('#dash-load').checked }]);
  if (load === null) return false;
  const r = await run(() => api('/api/dashboard/send', { body: { name, gcode, meta, load } }));
  if (r) toast(`Im Dashboard gespeichert: ${r.name}${r.loaded ? ' (geladen)' : ''}`);
  return !!r;
}

async function onFileAction(e) {
  const b = e.target.closest('[data-fa]');
  if (!b || !S.result) return;
  const f = S.result.files[+b.dataset.i];
  const a = b.dataset.fa;
  if (a === 'save') await saveGcode(f.name, f.gcode);
  else if (a === 'dash') await sendToDashboard(f.name, f.gcode, jobMeta(f));
  else if (a === 'save-all') {
    const r = await run(() => api('/api/save-many', { body: { files: S.result.files.map((x) => ({ name: x.name, content: x.gcode })) } }));
    if (r && r.paths) toast(`${r.paths.length} Dateien gespeichert in ${r.folder}`);
  } else if (a === 'dash-all') {
    const ok = await dialog('An CNC-Dashboard senden', `<div>${S.result.files.length} Dateien werden auf dem Raspberry Pi gespeichert:</div>
      <ul class="checklist">${S.result.files.map((x) => `<li class="mono small">${esc(x.name)}</li>`).join('')}</ul>`, [{ label: 'Senden', cls: 'primary', value: true }]);
    if (!ok) return;
    for (const x of S.result.files) if (!(await run(() => api('/api/dashboard/send', { body: { name: x.name, gcode: x.gcode, meta: jobMeta(x) } })))) return;
    toast(`${S.result.files.length} Dateien im Dashboard gespeichert`);
  } else if (a === 'sim') ctx.simulate([f]);
  else if (a === 'sim-all') ctx.simulate(S.result.files);
}

/* ---------------------------------------------------------- für die Simulation */
export function camResult() { return S.result && !S.stale ? S.result : null; }
export function camPart() { return S.part ? { ...S.part, file: S.file && S.file.name, orient: `${S.up}/${S.rot}` } : null; }

/* ---------------------------------------------------------- Projekt-Datei (.camstudio) */
function b64(buf) {
  const u = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(str) {
  const s = atob(str), u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u.buffer;
}

async function saveProject() {
  if (!S.file || !S.bytes) return toast('Zuerst eine CAD-Datei laden', 'err');
  const prj = {
    app: 'CNC-CAM-Studio-MK1', format: 1, version: document.body.dataset.version, saved: new Date().toISOString(),
    model: { name: S.file.name, data: b64(S.bytes) },
    up: S.up, rot: S.rot,
    stock: { x: val('#st-x'), y: val('#st-y'), z: val('#st-z'), top: val('#st-top') || 0, margin: val('#st-margin') || 0 },
    origin: $('#cam-origin').value, res: val('#cam-res') || 0, material: $('#cam-mat').value,
    ops: opParams().map((o) => {
      const { tool, tabs, ...rest } = o;
      const { drills: _d, auto, ...keep } = rest;
      return { ...keep, tool: o.type === 'drill' && auto ? AUTO : tool ? tool.id : null };
    }),
  };
  const name = S.file.name.replace(/\.[^.]+$/, '') + '.camstudio';
  const r = await run(() => api('/api/save', { body: { name, content: JSON.stringify(prj), kind: 'project' } }));
  if (r && r.path) toast('Projekt gespeichert: ' + r.path);
}

async function openProject(file) {
  let prj;
  try { prj = JSON.parse(await file.text()); } catch (e) { return toast('Projektdatei ist beschädigt', 'err'); }
  if (!prj || prj.app !== 'CNC-CAM-Studio-MK1' || !prj.model) return toast('Keine CNC-CAM-Studio-Projektdatei', 'err');
  S.up = prj.up || '+Z'; S.rot = +prj.rot || 0;
  chips('#cam-up', $(`#cam-up [data-up="${S.up}"]`));
  chips('#cam-rot', $(`#cam-rot [data-rot="${S.rot}"]`));
  if (!(await loadFile({ name: prj.model.name, buffer: unb64(prj.model.data) }, true))) return;
  const st = prj.stock || {};
  $('#st-x').value = st.x; $('#st-y').value = st.y; $('#st-z').value = st.z; $('#st-top').value = st.top || 0; $('#st-margin').value = st.margin ?? 5;
  $('#cam-origin').value = prj.origin === 'center' ? 'center' : 'corner';
  $('#cam-res').value = prj.res || 0;
  if (store.materials.some((m) => m.id === prj.material)) { $('#cam-mat').value = prj.material; matNote(); }
  else toast('Material aus dem Projekt fehlt – bitte wählen', 'warn');
  for (const o of prj.ops || []) {
    const el = $(`[data-op="${o.type}"]`);
    if (!el) continue;
    const en = el.querySelector('[data-en]');
    en.checked = !!o.enabled; el.classList.toggle('on', en.checked);
    const sel = el.querySelector('[data-tool]');
    if (o.tool && (o.tool === AUTO ? o.type === 'drill' : store.tools.some((t) => t.id === o.tool))) sel.value = o.tool;
    else if (o.type === 'drill') sel.value = AUTO;
    else if (o.enabled) toast(`Werkzeug für ${OPS.find((x) => x.type === o.type).name} fehlt – bitte prüfen`, 'warn');
    applyDefaults(o.type);
    for (const [k, v] of Object.entries(o)) {
      const i = el.querySelector(`[data-f="${k}"]`);
      if (i && v !== null && v !== undefined && !(typeof v === 'number' && isNaN(v))) i.value = v;
      const c = el.querySelector(`[data-c="${k}"]`);
      if (c) c.checked = !!v;
    }
  }
  clearResult();
  drawScene(true);
  toast('Projekt geöffnet: ' + file.name);
}
export function camPositions() { return S.positions; }
