// Material- und Werkzeugprofile (mitgelieferte + eigene)
import { $, $$, api, calc, dialog, esc, run, toast, TOOL_TYPES } from './api.js';

export const store = { materials: [], tools: [], hiddenTools: [], settings: {} };

export async function loadProfiles() {
  const [m, t, h] = await Promise.all([api('/api/materials'), api('/api/tools'), api('/api/tools/hidden')]);
  store.materials = m;
  store.tools = t;
  store.hiddenTools = h;
  window.dispatchEvent(new Event('profiles-changed'));
}

let ptab = 'materials';

const MAT_FIELDS = [
  ['name', 'Name', 'text'], ['category', 'Kategorie', 'text'], ['rpm', 'Drehzahl (U/min)', 'number', 100],
  ['chipload', 'Zahnvorschub bei Ø3,175 (mm/Zahn)', 'number', 0.001], ['feed_max', 'Max. Vorschub (mm/min)', 'number', 10],
  ['doc_factor', 'Zustellung (× Fräser-Ø)', 'number', 0.01], ['doc_max', 'Max. Zustellung (mm)', 'number', 0.05],
  ['stepover', 'Bahnabstand Schruppen (× Ø)', 'number', 0.01], ['finish_stepover', 'Bahnabstand Schlichten (× Ø)', 'number', 0.01],
  ['plunge_factor', 'Eintauchvorschub (× Vorschub)', 'number', 0.01], ['allowance', 'Aufmaß Schruppen (mm)', 'number', 0.05],
  ['feed_engrave', 'Vorschub V-Fräser (mm/min)', 'number', 10], ['doc_engrave', 'Zustellung V-Fräser (mm)', 'number', 0.01],
  ['note', 'Hinweis', 'textarea'],
];
const TOOL_FIELDS = [
  ['name', 'Name', 'text'], ['type', 'Typ', 'select'], ['diameter', 'Durchmesser (mm)', 'number', 0.001],
  ['flutes', 'Anzahl Schneiden', 'number', 1], ['cut_length', 'Schneidenlänge (mm)', 'number', 0.5],
  ['angle', 'Spitzenwinkel (° – V-Fräser, Bohrer)', 'number', 1], ['tip', 'Spitzen-Ø (mm – nur V-Fräser)', 'number', 0.01],
  ['rpm', 'Herstellerdrehzahl (U/min, 0 = Material)', 'number', 100], ['feed', 'Vorschub bei dieser Drehzahl (mm/min, 0 = Material)', 'number', 10],
  ['plunge', 'Eintauch-/Bohrvorschub (mm/min, 0 = Material)', 'number', 1],
];
const TOOL_HELP = {
  flat: 'Schaftfräser: flache Stirn, für Planfräsen, Schruppen, Schlichten und Kontur.',
  ball: 'Kugelfräser: runde Spitze, für 3D-Schlichten.',
  vbit: 'V-Fräser/Stichel: Gravieren; Spitzenwinkel und Spitzen-Ø angeben.',
  router: 'Kontur-/Raspelfräser (z. B. LPKF Contour Router): Kreuz- bzw. Raspelverzahnung, wird wie ein Schaftfräser gerechnet – für Kontur ausschneiden, Durchbrüche und Taschen. Die Anzahl der Schneiden ist hier ohne Bedeutung.',
  drill: 'Bohrer: nur für die Bearbeitung „Bohren“ (senkrecht). Spitzenwinkel meist 118° (HSS) oder 130° (Platinenbohrer), Schneidenlänge = Spirallänge.',
};

export function initProfiles() {
  $$('[data-ptab]').forEach((b) => b.addEventListener('click', () => {
    $$('[data-ptab]').forEach((x) => x.classList.toggle('on', x === b));
    ptab = b.dataset.ptab;
    $('#prof-tool-wrap').classList.toggle('hidden', ptab !== 'materials');
    $('#prof-builtin-wrap').classList.toggle('hidden', ptab !== 'tools');
    render();
  }));
  $('#prof-search').addEventListener('input', render);
  $('#prof-tool').addEventListener('change', render);
  $('#prof-new').addEventListener('click', () => edit(null));
  $('#prof-list').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-pact]');
    if (!b) return;
    const kind = b.dataset.kind, id = b.dataset.id;
    const item = store[kind].find((x) => x.id === id);
    if (b.dataset.pact === 'edit') edit(item, kind);
    else if (b.dataset.pact === 'copy') edit({ ...item, name: item.name + ' (Kopie)', builtin: false, id: null }, kind, true);
    else if (b.dataset.pact === 'del') {
      const html = item.builtin
        ? `<div>Mitgeliefertes Werkzeug „${esc(item.name)}“ aus der Bibliothek löschen?</div>
           <div class="help">Es wird nur ausgeblendet und lässt sich über „Wiederherstellen“ jederzeit zurückholen.</div>`
        : `<div>„${esc(item.name)}“ wirklich löschen?</div>`;
      const ok = await dialog('Profil löschen', html, [{ label: 'Löschen', cls: 'danger', value: true }]);
      if (ok && await run(() => api(`/api/${kind}/${id}`, { method: 'DELETE' }), 'Profil gelöscht')) await loadProfiles();
    } else if (b.dataset.pact === 'restore') {
      if (await run(() => api('/api/tools/restore', { body: { ids: [id] } }), 'Werkzeug wiederhergestellt')) await loadProfiles();
    }
  });
  $('#prof-hide-builtin').addEventListener('click', async () => {
    const n = store.tools.filter((t) => t.builtin).length;
    if (!n) return toast('Es sind keine mitgelieferten Werkzeuge mehr in der Bibliothek', 'warn');
    const own = store.tools.filter((t) => !t.builtin).length;
    const ok = await dialog('Mitgelieferte Werkzeuge löschen', `<div>Alle ${n} mitgelieferten Werkzeuge aus der Bibliothek löschen und nur mit eigenen Werkzeugen arbeiten?</div>
      ${own ? '' : '<div class="warnbox">Du hast noch keine eigenen Werkzeuge. Lege danach mit „+ Neues Profil“ eines an – ohne Werkzeug kann das CAM nicht rechnen.</div>'}
      <div class="help">Die Werkzeuge werden nur ausgeblendet und lassen sich jederzeit wiederherstellen. Tipp: Vorher die passenden mit „Kopieren“ als eigene übernehmen.</div>`,
    [{ label: `${n} Werkzeuge löschen`, cls: 'danger', value: true }]);
    if (ok && await run(() => api('/api/tools/hide-builtin', { body: {} }), `${n} mitgelieferte Werkzeuge gelöscht`)) await loadProfiles();
  });
  $('#prof-restore').addEventListener('click', async () => {
    if (!store.hiddenTools.length) return;
    const ok = await dialog('Mitgelieferte Werkzeuge wiederherstellen', `<div>Diese gelöschten Werkzeuge wieder in die Bibliothek aufnehmen:</div>
      <ul class="checklist">${store.hiddenTools.map((t) => `<li>${esc(t.name)}</li>`).join('')}</ul>`,
    [{ label: 'Alle wiederherstellen', cls: 'primary', value: true }]);
    if (ok && await run(() => api('/api/tools/restore', { body: {} }), 'Mitgelieferte Werkzeuge wiederhergestellt')) await loadProfiles();
  });
  window.addEventListener('profiles-changed', () => {
    const n = store.hiddenTools.length;
    $('#prof-restore').disabled = !n;
    $('#prof-restore').textContent = n ? `Wiederherstellen (${n})` : 'Wiederherstellen';
    $('#prof-hide-builtin').disabled = !store.tools.some((t) => t.builtin);
    fillToolSelect(); render();
  });
}

function fillToolSelect() {
  const sel = $('#prof-tool');
  const cur = sel.value || (store.tools[0] && store.tools[0].id);
  sel.innerHTML = store.tools.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
  sel.value = store.tools.some((t) => t.id === cur) ? cur : (store.tools[0] && store.tools[0].id);
}

function render() {
  const q = $('#prof-search').value.trim().toLowerCase();
  const items = store[ptab].filter((x) => !q || JSON.stringify(x).toLowerCase().includes(q));
  const out = [];
  if (ptab === 'materials') {
    const tool = store.tools.find((t) => t.id === $('#prof-tool').value);
    const cats = [...new Set(items.map((m) => m.category || 'Sonstiges'))];
    for (const c of cats) {
      out.push(`<div class="prof-cat">${esc(c)}</div><div class="prof-grid">`);
      for (const m of items.filter((x) => (x.category || 'Sonstiges') === c)) {
        const v = calc(m, tool, store.settings) || {};
        out.push(`<div class="panel prof">
          <div class="t">${esc(m.name)} ${m.builtin ? '<span class="badge">mitgeliefert</span>' : '<span class="badge teal">eigenes</span>'}</div>
          <div class="vals">
            <div><b>${v.rpm ?? '–'}</b><span>U/min</span></div>
            <div><b>${v.feed ?? '–'}</b><span>mm/min</span></div>
            <div><b>${v.doc ?? '–'}</b><span>Zustellung</span></div>
            <div><b>${v.plunge ?? '–'}</b><span>Eintauchen</span></div>
          </div>
          <div class="hint">${esc(m.note || '')}</div>
          <div class="acts">${actions('materials', m)}</div></div>`);
      }
      out.push('</div>');
    }
  } else {
    out.push('<div class="prof-grid" style="margin-top:6px">');
    for (const t of items) {
      out.push(`<div class="panel prof">
        <div class="t">${esc(t.name)} ${t.builtin ? '<span class="badge">mitgeliefert</span>' : '<span class="badge teal">eigenes</span>'}</div>
        <div class="vals">
          <div><b>${t.diameter}</b><span>Ø mm</span></div>
          <div><b>${t.type === 'router' ? 'Raspel' : t.flutes}</b><span>${t.type === 'router' ? 'Verzahnung' : 'Schneiden'}</span></div>
          <div><b>${t.cut_length}</b><span>Länge</span></div>
          <div><b>${t.type === 'vbit' || t.type === 'drill' ? t.angle + '°' : '–'}</b><span>Winkel</span></div>
        </div>
        <div class="hint">${TOOL_TYPES[t.type] || t.type}${+t.rpm > 0 ? ` · Hersteller: ${(+t.rpm).toLocaleString('de-DE')} U/min${+t.feed > 0 ? ', ' + t.feed + ' mm/min' : ''}` : ''}</div>
        <div class="acts">${actions('tools', t)}</div></div>`);
    }
    out.push('</div>');
    if (!store.tools.length) out.push(`<div class="warnbox" style="margin-top:10px">Die Werkzeugbibliothek ist leer. Lege mit <b>+ Neues Profil</b> deine eigenen Werkzeuge an oder hole die mitgelieferten über <b>Wiederherstellen</b> zurück.</div>`);
    const hid = store.hiddenTools.filter((x) => !q || JSON.stringify(x).toLowerCase().includes(q));
    if (hid.length) {
      out.push(`<div class="prof-cat" style="color:var(--muted)">Gelöschte mitgelieferte Werkzeuge (${hid.length})</div><div class="prof-grid">`);
      for (const t of hid) {
        out.push(`<div class="panel prof" style="opacity:.55">
          <div class="t">${esc(t.name)} <span class="badge red">gelöscht</span></div>
          <div class="hint">${TOOL_TYPES[t.type] || t.type} · Ø ${t.diameter} mm · ${t.flutes} Schneiden</div>
          <div class="acts"><button class="btn sm teal" data-pact="restore" data-kind="tools" data-id="${t.id}">Wiederherstellen</button></div></div>`);
      }
      out.push('</div>');
    }
  }
  if (!items.length && (ptab === 'materials' || store.tools.length)) out.push('<div class="muted">Keine Profile gefunden.</div>');
  $('#prof-list').innerHTML = out.join('');
}

function actions(kind, it) {
  const b = (a, l, c = '') => `<button class="btn sm ${c}" data-pact="${a}" data-kind="${kind}" data-id="${it.id}">${l}</button>`;
  if (it.builtin) return b('copy', 'Kopieren') + (kind === 'tools' ? b('del', 'Löschen', 'danger') : '');
  return b('copy', 'Kopieren') + b('edit', 'Bearbeiten') + b('del', 'Löschen', 'danger');
}

async function edit(item, kind = ptab, isCopy = false) {
  const fields = kind === 'materials' ? MAT_FIELDS : TOOL_FIELDS;
  const base = item || (kind === 'materials'
    ? { name: '', category: 'Eigene', rpm: 10000, chipload: 0.03, feed_max: 900, doc_factor: 0.5, doc_max: 1.5, stepover: 0.4,
      finish_stepover: 0.1, plunge_factor: 0.25, allowance: 0.2, feed_engrave: 300, doc_engrave: 0.3, note: '' }
    : { name: '', type: 'flat', diameter: 3.175, flutes: 2, cut_length: 12, angle: 0, tip: 0, rpm: 0, feed: 0, plunge: 0 });
  const cats = [...new Set(store.materials.map((m) => m.category))];
  const html = `<div class="grid2">${fields.map(([k, l, t, step]) => {
    const v = base[k] ?? (t === 'number' ? 0 : '');
    if (t === 'textarea') return `<label class="f" style="grid-column:1/-1">${l}<textarea data-k="${k}">${esc(v)}</textarea></label>`;
    if (t === 'select') return `<label class="f">${l}<select data-k="${k}">${Object.entries(TOOL_TYPES).map(([a, b]) => `<option value="${a}" ${a === v ? 'selected' : ''}>${b}</option>`).join('')}</select></label>`;
    const list = k === 'category' ? ' list="cat-list"' : '';
    return `<label class="f" ${k === 'name' ? 'style="grid-column:1/-1"' : ''}>${l}<input type="${t}" data-k="${k}" value="${esc(v)}" ${step ? `step="${step}"` : ''}${list}></label>`;
  }).join('')}</div><datalist id="cat-list">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
  ${kind === 'materials' ? '<div class="help">Vorschub = Drehzahl × Schneiden × Zahnvorschub (skaliert mit dem Fräser-Ø), begrenzt durch max. Vorschub und Maschine.</div>'
    : `<div class="help" id="tool-help">${TOOL_HELP[base.type] || ''}</div><div class="help">Herstellerwerte (z. B. für Hochfrequenzspindeln) werden auf die Maximaldrehzahl der Maschine umgerechnet – gleicher Vorschub je Umdrehung.</div>`}`;
  const title = (item && item.id && !isCopy ? 'Profil bearbeiten' : 'Neues Profil') + (kind === 'materials' ? ' – Material' : ' – Werkzeug');
  const onOpen = (body) => {
    const sel = body.querySelector('[data-k="type"]');
    if (!sel) return;
    const upd = () => {
      $('#tool-help').textContent = TOOL_HELP[sel.value] || '';
      const ang = body.querySelector('[data-k="angle"]');
      if (sel.value === 'drill' && !(+ang.value > 0)) ang.value = 118;
      if (sel.value === 'router' && !String(body.querySelector('[data-k="name"]').value).trim()) body.querySelector('[data-k="name"]').value = 'Konturfräser ';
    };
    sel.addEventListener('change', upd);
  };
  const data = await dialog(title, html, [{ label: 'Speichern', cls: 'primary', value: () => {
    const o = {};
    for (const el of $$('#modal-body [data-k]')) o[el.dataset.k] = el.type === 'number' ? parseFloat(el.value) : el.value;
    if (!String(o.name || '').trim()) { toast('Bitte einen Namen eingeben', 'err'); return undefined; }
    for (const [k, , t] of fields) if (t === 'number' && !Number.isFinite(o[k])) { toast('Ungültiger Wert: ' + k, 'err'); return undefined; }
    if (o.type === 'drill' && !(o.angle >= 60 && o.angle <= 180)) { toast('Bohrer: Spitzenwinkel zwischen 60° und 180° angeben (meist 118°)', 'err'); return undefined; }
    return o;
  } }], onOpen);
  if (!data) return;
  const editing = item && item.id && !item.builtin && !isCopy;
  const r = await run(() => api(editing ? `/api/${kind}/${item.id}` : `/api/${kind}`, { method: editing ? 'PUT' : 'POST', body: data }), 'Profil gespeichert');
  if (r) await loadProfiles();
}
