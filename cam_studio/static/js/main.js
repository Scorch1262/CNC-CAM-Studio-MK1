// CNC-CAM-Studio-MK1 – Hauptlogik: Reiter, Einstellungen, Dashboard-Verbindung, Profil-Austausch
import { $, $$, api, esc, run, toast } from './api.js';
import { initProfiles, loadProfiles, store } from './profiles.js';
import { initCam } from './cam.js';
import { initSim, simulateFiles } from './sim.js';

/* ================================================================= Reiter */
function showTab(name) {
  $$('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
  if (name === 'settings') fillSettings();
  window.dispatchEvent(new Event('resize'));
}

export function setPill(sel, cls, text, title) {
  const p = $(sel);
  p.className = 'pill ' + cls + (p.classList.contains('click') ? ' click' : '');
  p.textContent = text;
  if (title !== undefined) p.title = title;
}

/* ================================================================= Einstellungen */
async function loadSettings() {
  store.settings = await api('/api/settings');
}

function fillSettings() {
  for (const el of $$('[data-set]')) {
    const v = store.settings[el.dataset.set];
    if (el.type === 'checkbox') el.checked = !!v; else el.value = v ?? '';
  }
}

async function saveSettings() {
  const o = {};
  for (const el of $$('[data-set]')) o[el.dataset.set] = el.type === 'checkbox' ? el.checked : (el.type === 'number' ? parseFloat(el.value) : el.value);
  const r = await run(() => api('/api/settings', { body: o }), 'Einstellungen gespeichert');
  if (r) {
    store.settings = r.settings;
    fillSettings();
    window.dispatchEvent(new Event('profiles-changed'));
    checkDashboard();
  }
}

async function loadSystem() {
  const s = await api('/api/system');
  $('#sys-info').innerHTML = `<span class="k">Version</span><span class="v">v${esc(s.version)}</span>
    <span class="k">Datenordner</span><span class="v" style="word-break:break-all">${esc(s.data_dir)}</span>`;
  $('#open-data').onclick = () => run(() => api('/api/open-folder', { body: { path: s.data_dir } }));
}

/* ================================================================= CNC-Dashboard */
async function checkDashboard(showResult = false) {
  const url = (showResult ? $('[data-set="dashboard_url"]').value : store.settings.dashboard_url || '').trim();
  if (!url) { setPill('#pill-dash', '', 'Dashboard –', 'Keine Dashboard-Adresse eingetragen'); if (showResult) toast('Bitte eine Adresse eintragen', 'err'); return; }
  try {
    const r = await api('/api/dashboard/info', { body: { url } });
    const m = r.info.machine;
    const st = m ? (m.connected ? `Fräse ${m.state || 'verbunden'}` : 'Fräse getrennt') : '';
    setPill('#pill-dash', 'ok', 'Dashboard', `CNC-Dashboard v${r.info.version} – ${r.info.url}${st ? ' · ' + st : ''}`);
    if (showResult) $('#dash-info').innerHTML = `<span style="color:var(--teal)">✔ verbunden</span> · CNC-Dashboard v${esc(r.info.version)}${st ? ' · ' + esc(st) : ''}`;
  } catch (e) {
    setPill('#pill-dash', 'bad', 'Dashboard offline', e.message);
    if (showResult) $('#dash-info').innerHTML = `<span style="color:var(--red)">✖ ${esc(e.message)}</span>`;
  }
}

async function takeMachine() {
  const url = $('[data-set="dashboard_url"]').value.trim();
  const r = await run(() => api('/api/dashboard/machine', { body: { url } }));
  if (!r) return;
  store.settings = r.settings;
  fillSettings();
  window.dispatchEvent(new Event('profiles-changed'));
  toast(`${Object.keys(r.values).length} Maschinenwerte vom Dashboard übernommen`);
}

/* ================================================================= Profil-Austausch */
const sum = (a) => `${a[0]} neu, ${a[1]} aktualisiert${a[2] ? `, ${a[2]} übersprungen` : ''}`;

function initProfileExchange() {
  $('#prof-export').addEventListener('click', async () => {
    const r = await run(() => api('/api/profiles/export', { body: {} }));
    if (r && r.path) toast(`${r.count} eigene Profile gespeichert: ${r.path}`);
  });
  $('#prof-import').addEventListener('click', () => $('#prof-import-file').click());
  $('#prof-import-file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    let data;
    try { data = JSON.parse(await f.text()); } catch (err) { return toast('Datei ist kein gültiges JSON', 'err'); }
    if (Array.isArray(data)) data = data.length && 'diameter' in data[0] ? { tools: data } : { materials: data };
    const r = await run(() => api('/api/profiles/import', { body: data }));
    if (r) { toast(`Materialien: ${sum(r.materials)} · Werkzeuge: ${sum(r.tools)}`); loadProfiles(); }
  });
  $('#prof-pull').addEventListener('click', async () => {
    const r = await run(() => api('/api/dashboard/pull-profiles', { body: {} }));
    if (r) { toast(`Vom Dashboard – Materialien: ${sum(r.materials)} · Werkzeuge: ${sum(r.tools)}`); loadProfiles(); }
  });
  $('#prof-push').addEventListener('click', async () => {
    const r = await run(() => api('/api/dashboard/push-profiles', { body: {} }));
    if (r) toast(`Zum Dashboard – Materialien: ${sum(r.materials)} · Werkzeuge: ${sum(r.tools)}`);
  });
}

/* ================================================================= Start */
async function init() {
  // Dateien, die neben eine Ablagefläche fallen, sollen das Fenster nicht „wegnavigieren“
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());
  $$('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  $('#pill-dash').addEventListener('click', () => showTab('settings'));
  $('#set-save').addEventListener('click', saveSettings);
  $('#dash-test').addEventListener('click', () => checkDashboard(true));
  $('#dash-machine').addEventListener('click', takeMachine);

  await loadSettings();
  initProfiles();
  initProfileExchange();
  initCam({ simulate: (files) => { showTab('sim'); simulateFiles(files, true); } });
  initSim({ showTab });
  await loadProfiles();
  fillSettings();
  loadSystem().catch(() => {});
  checkDashboard();
  setInterval(() => checkDashboard(), 60000);
}

init().catch((e) => toast('Start fehlgeschlagen: ' + e.message, 'err'));
