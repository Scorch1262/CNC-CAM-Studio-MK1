/* CNC-CAM-Studio-MK1 – Simulationskern (ohne Oberfläche, auch in Node testbar).
 *
 *  parseProgram()  G-Code (GRBL 1.1, wie ihn das CNC-Dashboard abarbeitet) → Bewegungsliste
 *                  mit Zeitachse, Kopfdaten (Rohteil, Werkzeug, Teillage) und GRBL-Prüfung
 *  SimStock        Rohteil als Höhenkarte (Z-Map). Jede Bewegung „überstreicht“ das
 *                  Werkzeugprofil (Schaft-, Kugel-, V-Fräser, Bohrer, Konturfräser) und trägt Material ab.
 *                  Dabei werden Kollisionen erkannt: Eilgang im Material, Spindel aus,
 *                  Schaft im Material, Fräsen unter das Rohteil, senkrechtes Eintauchen,
 *                  Bohrer fährt seitlich im Material.
 *
 * Koordinaten: Werkstückkoordinaten des G-Codes (mm), Z0 = Oberkante Rohteil.
 */

/* ============================================================ Werkzeug */
export function toolProfile(tool) {
  const D = Math.max(0.01, +tool.diameter || 3.175);
  const r = D / 2;
  // kind = Werkzeugart für Anzeige/Prüfung; type = Schnittform (flat, ball, vbit, drill)
  const kind = ['ball', 'vbit', 'drill', 'router'].includes(tool.type) ? tool.type : 'flat';
  if (kind === 'drill') {
    const half = Math.min(179, Math.max(60, +tool.angle || 118)) / 2 * Math.PI / 180;
    const tan = Math.tan(half);
    return { type: 'drill', kind, r, D, half, tipLen: r / tan, cut: +tool.cut_length || 0, prof: (d) => d / tan };
  }
  if (kind === 'router') return { type: 'flat', kind, r, D, cut: +tool.cut_length || 0, prof: () => 0 };
  const type = kind;
  if (type === 'ball') return { type, kind, r, D, cut: +tool.cut_length || 0, prof: (d) => r - Math.sqrt(Math.max(0, r * r - d * d)) };
  if (type === 'vbit') {
    const half = Math.max(1, +tool.angle || 60) / 2 * Math.PI / 180;
    const tip = Math.max(0, +tool.tip || 0) / 2;
    const tan = Math.tan(half);
    return { type, kind, r, D, tip, half, cut: +tool.cut_length || 0, prof: (d) => (d <= tip ? 0 : (d - tip) / tan) };
  }
  return { type, kind, r, D, cut: +tool.cut_length || 0, prof: () => 0 };
}

/* ============================================================ Kopfdaten */
export function parseHeader(text) {
  const h = {};
  const head = text.slice(0, 4000);
  let m = head.match(/\(Rohteil:\s*([\d.]+)\s*x\s*([\d.]+)\s*x\s*([\d.]+)\s*mm[^)]*?(Mitte|vorne links)?\)/i);
  if (m) h.stock = { x: +m[1], y: +m[2], z: +m[3], origin: /Mitte/i.test(m[4] || '') ? 'center' : 'corner' };
  m = head.match(/\(Werkzeugdaten:([^)]*)\)/i);
  if (m) {
    const kv = Object.fromEntries([...m[1].matchAll(/(\w+)=([^\s)]+)/g)].map((x) => [x[1], x[2]]));
    h.tool = { type: kv.typ || 'flat', diameter: +kv.d || 3.175, flutes: +kv.schneiden || 2, cut_length: +kv.schneide || 0,
      angle: +kv.winkel || 0, tip: +kv.spitze || 0 };
  } else {
    m = head.match(/Werkzeug:\s*([^)]+?),\s*D=([\d.]+)/i);
    if (m) h.toolHint = { name: m[1].trim(), diameter: +m[2] };
  }
  m = head.match(/Werkzeug:\s*([^)]+?),\s*D=[\d.]+\s*mm\)/i) || head.match(/Werkzeug:\s*([^,)]+)/i);
  if (m) h.toolName = m[1].trim();
  m = head.match(/\(Teillage:\s*x=(-?[\d.]+)\s+y=(-?[\d.]+)\s+oben=(-?[\d.]+)\s+masse=([\d.]+)x([\d.]+)x([\d.]+)(?:\s+lage=(\S+))?\)/i);
  if (m) h.part = { x: +m[1], y: +m[2], top: +m[3], w: +m[4], d: +m[5], h: +m[6], orient: m[7] || null };
  m = head.match(/\(Material:\s*([^)]*)\)/i);
  if (m) h.material = m[1].trim();
  m = head.match(/^\(([^)]*?)\s+v?[\d.]+\s+–/m);
  if (m) h.generator = m[1];
  return h;
}

/* ============================================================ G-Code lesen */
const F_RAPID = 1, F_SPINDLE = 2, F_DWELL = 4, F_ARC = 8;
export const FLAGS = { F_RAPID, F_SPINDLE, F_DWELL, F_ARC };
export const STRIDE = 11; // x0 y0 z0 x1 y1 z1 feed line flags tEnd file

class Issues {
  constructor() { this.map = new Map(); }
  add(key, level, text, line) {
    let it = this.map.get(key);
    if (!it) { it = { key, level, text, count: 0, lines: [] }; this.map.set(key, it); }
    it.count++;
    if (line !== undefined && it.lines.length < 200 && it.lines[it.lines.length - 1] !== line) it.lines.push(line);
    return it;
  }
  list() {
    const ord = { err: 0, warn: 1, info: 2 };
    return [...this.map.values()].sort((a, b) => ord[a.level] - ord[b.level]);
  }
}

/** Mehrere Dateien (je Werkzeug) zu einem Programm zusammenfassen.
 *  files: [{ name, text, tool }]   machine: { max_feed_xy, max_feed_z, s_max, max_rpm, work_x, work_y, work_z } */
export function parseProgram(files, machine = {}) {
  const issues = new Issues();
  const rapidXY = +machine.max_feed_xy || 1000, rapidZ = +machine.max_feed_z || 500;
  const sMax = +machine.s_max || 1000;
  let cap = 4096, n = 0;
  let M = new Float64Array(cap * STRIDE);
  const push = (x0, y0, z0, x1, y1, z1, f, line, flags, dt, file) => {
    if (n >= cap) { cap *= 2; const nm = new Float64Array(cap * STRIDE); nm.set(M); M = nm; }
    const o = n * STRIDE;
    T += dt;
    M[o] = x0; M[o + 1] = y0; M[o + 2] = z0; M[o + 3] = x1; M[o + 4] = y1; M[o + 5] = z1;
    M[o + 6] = f; M[o + 7] = line; M[o + 8] = flags; M[o + 9] = T; M[o + 10] = file;
    n++;
  };
  let T = 0;
  const lines = [];           // alle Zeilen aller Dateien (global nummeriert)
  const fileTab = [];
  const bb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  let cutLen = 0, rapidLen = 0, maxFeedSeen = 0, maxS = 0;

  files.forEach((file, fi) => {
    const src = file.text.split(/\r?\n/);
    const lineOffset = lines.length;
    for (const l of src) lines.push(l);
    const header = parseHeader(file.text);
    const firstMove = n;
    // Modalzustand – bei jeder Datei neu (wie nach dem Laden eines neuen Jobs)
    let x = 0, y = 0, z = 0, posKnown = false;
    let abs = true, inch = false, mo = 0, feed = 0, spindle = false, sVal = 0, plane = 17;
    let ended = false;
    for (let li = 0; li < src.length; li++) {
      const gl = lineOffset + li;
      let ln = src[li];
      if (ln.includes('(')) ln = ln.replace(/\(.*?\)/g, '');
      const sc = ln.indexOf(';');
      if (sc >= 0) ln = ln.slice(0, sc);
      ln = ln.trim().toUpperCase();
      if (!ln || ln === '%') continue;
      if (ln[0] === '$') { issues.add('dollar', 'info', 'GRBL-Systembefehl ($…) im Programm', gl); continue; }
      if (ended) { issues.add('after-end', 'warn', 'Befehle nach Programmende (M2/M30) werden nicht ausgeführt', gl); continue; }
      const words = ln.replace(/\s+/g, '').match(/[A-Z][-+]?(\d+\.?\d*|\.\d+)/g);
      if (!words || words.join('') !== ln.replace(/\s+/g, '')) {
        issues.add('syntax', 'err', 'Zeile kann von GRBL nicht gelesen werden', gl);
        if (!words) continue;
      }
      const w = {};
      let motion = null, dwell = false, skip = false, g53 = false;
      for (const wd of words) {
        const L = wd[0], v = parseFloat(wd.slice(1));
        if (L === 'G') {
          if (v === 0 || v === 1 || v === 2 || v === 3) motion = v;
          else if (v === 90) abs = true;
          else if (v === 91) abs = false;
          else if (v === 20) { inch = true; issues.add('inch', 'info', 'Programm in Zoll (G20)', gl); }
          else if (v === 21) inch = false;
          else if (v === 17) plane = 17;
          else if (v === 18 || v === 19) { plane = v; issues.add('plane', 'warn', `Bogenebene G${v}: Bögen werden in der Simulation nicht dargestellt`, gl); }
          else if (v === 4) dwell = true;
          else if (v === 94 || v === 54 || v === 40 || v === 49 || v === 80 || v === 61 || v === 64) { /* ok */ }
          else if (v >= 55 && v <= 59) issues.add('wcs', 'warn', `Koordinatensystem G${v}: das Dashboard setzt den Nullpunkt in G54`, gl);
          else if (v === 53) { g53 = true; issues.add('g53', 'info', 'G53 (Maschinenkoordinaten): Bewegung wird nicht simuliert', gl); }
          else if (v === 28 || v === 30) { skip = true; issues.add('g28', 'warn', `G${v} (Referenzposition) wird nicht simuliert`, gl); }
          else if (v === 92 || v === 10) { skip = true; issues.add('g92', 'warn', `G${v} verschiebt den Nullpunkt – wird nicht simuliert`, gl); }
          else if (v === 41 || v === 42) issues.add('g41', 'err', 'Radiuskorrektur (G41/G42) kann GRBL nicht', gl);
          else if (v >= 81 && v <= 89) { skip = true; issues.add('cycle', 'err', `Bohrzyklus G${v} kann GRBL nicht`, gl); }
          else if (v === 43 || v === 43.1) issues.add('g43', 'warn', 'Werkzeuglängenkorrektur (G43) – Länge nach Wechsel neu antasten', gl);
          else if (v === 38.2 || v === 38.3 || v === 38.4 || v === 38.5) { skip = true; issues.add('probe', 'info', 'Antasten (G38.x) wird nicht simuliert', gl); }
          else if (v === 93) issues.add('g93', 'warn', 'Inverse Zeit (G93) wird nicht simuliert', gl);
          else issues.add('g-unknown', 'warn', `Unbekannter Befehl G${v}`, gl);
        } else if (L === 'M') {
          if (v === 3 || v === 4) spindle = true;
          else if (v === 5) spindle = false;
          else if (v === 2 || v === 30) { ended = true; spindle = false; }
          else if (v === 0 || v === 1) issues.add('pause', 'info', 'Programm-Halt (M0/M1): Fräse wartet auf Fortsetzen', gl);
          else if (v === 6) issues.add('m6', 'warn', 'Werkzeugwechsel M6: GRBL wechselt nicht – das Dashboard entfernt M6/T', gl);
          else if (v === 7 || v === 8 || v === 9) { /* Kühlung */ }
          else issues.add('m-unknown', 'warn', `Unbekannter Befehl M${v}`, gl);
        } else if (L === 'N' || L === 'T') {
          if (L === 'T') issues.add('m6', 'warn', 'Werkzeugwechsel M6: GRBL wechselt nicht – das Dashboard entfernt M6/T', gl);
        } else w[L] = v;
      }
      const k = inch ? 25.4 : 1;
      if ('F' in w) { feed = w.F * k; maxFeedSeen = Math.max(maxFeedSeen, feed); }
      if ('S' in w) { sVal = w.S; maxS = Math.max(maxS, sVal); }
      if (dwell) {
        const p = +w.P || 0;
        push(x, y, z, x, y, z, 0, gl, F_DWELL | (spindle ? F_SPINDLE : 0), p, fi);
        continue;
      }
      if (motion !== null) mo = motion;
      if (skip || g53 || !('X' in w || 'Y' in w || 'Z' in w)) continue;
      const nx = 'X' in w ? (abs ? w.X * k : x + w.X * k) : x;
      const ny = 'Y' in w ? (abs ? w.Y * k : y + w.Y * k) : y;
      const nz = 'Z' in w ? (abs ? w.Z * k : z + w.Z * k) : z;
      if (!posKnown && (!('X' in w) || !('Y' in w) || !('Z' in w)) && mo !== 0) {
        issues.add('startpos', 'info', 'Startposition unbekannt – Simulation beginnt bei X0 Y0 Z0', gl);
      }
      posKnown = true;
      const sf = spindle ? F_SPINDLE : 0;
      if (mo !== 0 && !(feed > 0)) issues.add('nofeed', 'err', 'Kein Vorschub (F) gesetzt – GRBL meldet Fehler 22', gl);
      if (mo === 0) {
        const d = Math.hypot(nx - x, ny - y, nz - z);
        const rate = (Math.abs(nx - x) < 1e-9 && Math.abs(ny - y) < 1e-9) ? rapidZ : rapidXY;
        push(x, y, z, nx, ny, nz, rate, gl, F_RAPID | sf, d / rate * 60, fi);
        rapidLen += d;
      } else if ((mo === 2 || mo === 3) && plane === 17) {
        let cx, cy;
        if ('R' in w) {
          const r = w.R * k, dx = nx - x, dy = ny - y, d = Math.hypot(dx, dy);
          if (d < 1e-9 || Math.abs(r) * 2 < d - 1e-3) { issues.add('arc', 'err', 'Ungültiger Bogen (Radius zu klein)', gl); x = nx; y = ny; z = nz; continue; }
          const hh = Math.sqrt(Math.max(0, r * r - d * d / 4)) * ((mo === 2) === (r > 0) ? -1 : 1);
          cx = x + dx / 2 - hh * dy / d; cy = y + dy / 2 + hh * dx / d;
        } else {
          if (!('I' in w) && !('J' in w)) { issues.add('arc', 'err', 'Bogen ohne I/J bzw. R', gl); }
          cx = x + (w.I || 0) * k; cy = y + (w.J || 0) * k;
        }
        const r0 = Math.hypot(x - cx, y - cy), r1 = Math.hypot(nx - cx, ny - cy);
        if (Math.abs(r0 - r1) > 0.005 + r0 * 0.001) issues.add('arcr', 'err', 'Bogen: Start- und Endradius unterschiedlich (GRBL Fehler 33)', gl);
        let a0 = Math.atan2(y - cy, x - cx), a1 = Math.atan2(ny - cy, nx - cx);
        if (mo === 2) { while (a1 >= a0 - 1e-9) a1 -= Math.PI * 2; } else { while (a1 <= a0 + 1e-9) a1 += Math.PI * 2; }
        const sweep = Math.abs(a1 - a0);
        const seg = Math.max(4, Math.ceil(sweep * Math.max(r0, 0.1) / 0.25), Math.ceil(sweep / (Math.PI / 36)));
        let px = x, py = y, pz = z;
        for (let s = 1; s <= seg; s++) {
          const a = a0 + (a1 - a0) * s / seg;
          const rr = r0 + (r1 - r0) * s / seg;
          const qx = s === seg ? nx : cx + rr * Math.cos(a), qy = s === seg ? ny : cy + rr * Math.sin(a), qz = z + (nz - z) * s / seg;
          const d = Math.hypot(qx - px, qy - py, qz - pz);
          push(px, py, pz, qx, qy, qz, feed, gl, F_ARC | sf, d / Math.max(1, feed) * 60, fi);
          cutLen += d;
          px = qx; py = qy; pz = qz;
        }
      } else {
        const d = Math.hypot(nx - x, ny - y, nz - z);
        push(x, y, z, nx, ny, nz, feed, gl, sf, d / Math.max(1, feed) * 60, fi);
        cutLen += d;
      }
      for (const [px, py, pz] of [[x, y, z], [nx, ny, nz]]) {
        if (px < bb[0]) bb[0] = px; if (py < bb[1]) bb[1] = py; if (pz < bb[2]) bb[2] = pz;
        if (px > bb[3]) bb[3] = px; if (py > bb[4]) bb[4] = py; if (pz > bb[5]) bb[5] = pz;
      }
      x = nx; y = ny; z = nz;
    }
    if (!ended) issues.add('noend', 'info', `${file.name}: kein Programmende (M2/M30)`, lineOffset + src.length - 1);
    fileTab.push({ name: file.name, lineOffset, lineCount: src.length, firstMove, lastMove: n, header, tool: file.tool,
      tStart: firstMove > 0 ? M[(firstMove - 1) * STRIDE + 9] : 0, tEnd: T });
  });

  if (maxFeedSeen > rapidXY + 1) issues.add('feedmax', 'info', `Vorschub bis ${Math.round(maxFeedSeen)} mm/min – GRBL begrenzt auf ${rapidXY} mm/min ($110/$111)`);
  if (maxS > sMax + 0.5) issues.add('smax', 'warn', `Spindeldrehzahl S${maxS} größer als S-Maximum ${sMax} ($30)`);
  if (bb[0] !== Infinity) {
    const wx = +machine.work_x || 300, wy = +machine.work_y || 180, wz = +machine.work_z || 45;
    if (bb[3] - bb[0] > wx + 0.01 || bb[4] - bb[1] > wy + 0.01) issues.add('travel', 'err', `Verfahrweg ${(bb[3] - bb[0]).toFixed(1)} × ${(bb[4] - bb[1]).toFixed(1)} mm ist größer als der Arbeitsbereich (${wx} × ${wy} mm)`);
    if (bb[5] - bb[2] > wz + 0.01) issues.add('travelz', 'err', `Z-Weg ${(bb[5] - bb[2]).toFixed(1)} mm ist größer als der Z-Hub (${wz} mm)`);
  }
  if (!n) issues.add('empty', 'err', 'Keine Bewegungen im Programm gefunden');
  return {
    moves: M.subarray(0, n * STRIDE), n, lines, files: fileTab, total: T, issues,
    bbox: bb[0] === Infinity ? null : bb, cutLen, rapidLen,
  };
}

/** Kleinster Index k mit tEnd(k) >= t (binäre Suche) */
export function moveAtTime(P, t) {
  let lo = 0, hi = P.n - 1;
  if (hi < 0) return 0;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (P.moves[mid * STRIDE + 9] < t) lo = mid + 1; else hi = mid; }
  return lo;
}

/** Erste Bewegung der globalen Zeile gl (oder danach) */
export function moveAtLine(P, gl) {
  let lo = 0, hi = P.n - 1;
  if (hi < 0) return 0;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (P.moves[mid * STRIDE + 7] < gl) lo = mid + 1; else hi = mid; }
  return lo;
}

/* ============================================================ Rohteil (Z-Map) */
export class SimStock {
  /** box: [xmin, ymin, xmax, ymax] in Werkstückkoordinaten, depth: Rohteildicke (Z0 → -depth) */
  constructor(box, depth, res) {
    const sx = box[2] - box[0], sy = box[3] - box[1];
    if (!(sx > 0 && sy > 0 && depth > 0)) throw new Error('Ungültige Rohteilmaße');
    this.res = res;
    this.x0 = box[0]; this.y0 = box[1];
    this.sx = sx; this.sy = sy;
    this.nx = Math.max(2, Math.round(sx / res) + 1);
    this.ny = Math.max(2, Math.round(sy / res) + 1);
    this.top = 0; this.bottom = -depth;
    this.H = new Float32Array(this.nx * this.ny);
    this.reset();
  }

  reset() {
    this.H.fill(this.top);
    this.removed = 0;          // mm³
    this.minTip = Infinity;    // tiefster Punkt im Material
    this.below = 0;            // tiefste Fahrt unter das Rohteil (mm)
    this.belowLine = -1;
    this.issues = new Issues();
    this.dirty = [0, this.ny - 1];
    this._lastKey = new Map();
  }

  takeDirty() { const d = this.dirty; this.dirty = null; return d; }
  _markDirty(j0, j1) {
    if (!this.dirty) this.dirty = [j0, j1];
    else { if (j0 < this.dirty[0]) this.dirty[0] = j0; if (j1 > this.dirty[1]) this.dirty[1] = j1; }
  }

  _issue(key, level, text, line, moveIdx) {
    if (this._lastKey.get(key) === moveIdx) return;
    this._lastKey.set(key, moveIdx);
    this.issues.add(key, level, text, line);
  }

  /** Teilstück [f0, f1] der Bewegung k von Programm P mit Werkzeugprofil T abtragen. */
  apply(P, k, f0, f1, T) {
    const o = k * STRIDE, M = P.moves;
    const flags = M[o + 8];
    if (flags & F_DWELL) return 0;
    const X0 = M[o], Y0 = M[o + 1], Z0 = M[o + 2], dX = M[o + 3] - X0, dY = M[o + 4] - Y0, dZ = M[o + 5] - Z0;
    const x0 = X0 + dX * f0, y0 = Y0 + dY * f0, z0 = Z0 + dZ * f0;
    const x1 = X0 + dX * f1, y1 = Y0 + dY * f1, z1 = Z0 + dZ * f1;
    const r = T.r, r2 = r * r;
    if (Math.min(z0, z1) >= this.top + 1e-6) return 0;               // komplett über dem Rohteil
    const { res, nx, ny, H } = this;
    const gx0 = this.x0, gy0 = this.y0;
    const i0 = Math.max(0, Math.floor((Math.min(x0, x1) - r - gx0) / res));
    const i1 = Math.min(nx - 1, Math.ceil((Math.max(x0, x1) + r - gx0) / res));
    const j0 = Math.max(0, Math.floor((Math.min(y0, y1) - r - gy0) / res));
    const j1 = Math.min(ny - 1, Math.ceil((Math.max(y0, y1) + r - gy0) / res));
    const zLow = Math.min(z0, z1);
    if (zLow < this.bottom - 0.05) {
      const b = this.bottom - zLow;
      if (b > this.below + 1e-6) { this.below = b; this.belowLine = M[o + 7]; }
    }
    if (i0 > i1 || j0 > j1) return 0;
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0, L2 = dx * dx + dy * dy;
    const prof = T.prof, type = T.type, bottom = this.bottom;
    const cellA = res * res;
    let removed = 0, maxDepth = 0, maxShaft = 0, jd0 = -1, jd1 = -1;
    const sloped = Math.abs(dz) > 1e-9;
    for (let j = j0; j <= j1; j++) {
      const py = gy0 + j * res - y0;
      let rowHit = false;
      const row = j * nx;
      for (let i = i0; i <= i1; i++) {
        const px = gx0 + i * res - x0;
        let zt, tipZ;
        if (L2 < 1e-12) {
          const d2 = px * px + py * py;
          if (d2 > r2) continue;
          tipZ = zLow;
          zt = type === 'flat' ? zLow : zLow + prof(Math.sqrt(d2));
        } else {
          const t = (px * dx + py * dy) / L2;
          const cx = px - t * dx, cy = py - t * dy, p2 = cx * cx + cy * cy;
          if (p2 > r2) continue;
          const hh = Math.sqrt((r2 - p2) / L2);
          const ta = t - hh < 0 ? 0 : t - hh, tb = t + hh > 1 ? 1 : t + hh;
          if (ta > tb) continue;
          if (type === 'flat') {
            zt = z0 + dz * (dz > 0 ? ta : tb);
            tipZ = zt;
          } else if (!sloped) {
            const tc = t < 0 ? 0 : t > 1 ? 1 : t;
            const ex = px - tc * dx, ey = py - tc * dy;
            zt = z0 + prof(Math.sqrt(ex * ex + ey * ey));
            tipZ = z0;
          } else {
            const steps = Math.min(24, 2 + Math.ceil(Math.abs(dz) * (tb - ta) / (res * 0.5)));
            zt = Infinity;
            for (let s = 0; s <= steps; s++) {
              const tt = ta + (tb - ta) * s / steps;
              const ex = px - tt * dx, ey = py - tt * dy;
              const v = z0 + dz * tt + prof(Math.sqrt(ex * ex + ey * ey));
              if (v < zt) zt = v;
            }
            const tc = t < 0 ? 0 : t > 1 ? 1 : t;
            const ex = px - tc * dx, ey = py - tc * dy;
            const v = z0 + dz * tc + prof(Math.sqrt(ex * ex + ey * ey));
            if (v < zt) zt = v;
            tipZ = z0 + dz * (dz > 0 ? ta : tb);
          }
        }
        const c = row + i;
        const h = H[c];
        if (zt < h - 1e-5) {
          const nz = zt < bottom ? bottom : zt;
          if (nz >= h) continue;
          const dep = h - nz;
          removed += dep * cellA;
          if (dep > maxDepth) maxDepth = dep;
          const sh = h - tipZ;
          if (sh > maxShaft) maxShaft = sh;
          H[c] = nz;
          rowHit = true;
        }
      }
      if (rowHit) { if (jd0 < 0) jd0 = j; jd1 = j; }
    }
    if (removed > 0) {
      this.removed += removed;
      if (zLow < this.minTip) this.minTip = zLow;
      this._markDirty(Math.max(0, jd0 - 1), Math.min(ny - 1, jd1 + 1));
      const line = M[o + 7];
      if (flags & F_RAPID && maxDepth > 0.01) this._issue('rapid', 'err', 'Eilgang (G0) fährt ins Material', line, k);
      if (!(flags & F_SPINDLE) && maxDepth > 0.01) this._issue('spindle', 'err', 'Fräsen bei stehender Spindel (M3 fehlt)', line, k);
      if (T.cut > 0 && maxShaft > T.cut + 0.05) this._issue('shaft', 'err', `Schaft im Material: Schnitttiefe größer als die Schneidenlänge (${T.cut} mm)`, line, k);
      if (T.kind === 'drill' && L2 > 0.0025 && maxDepth > 0.05 && !(flags & F_RAPID))
        this._issue('drillside', 'err', 'Bohrer fährt seitlich im Material – Bohrer nur senkrecht einsetzen (Bruchgefahr)', line, k);
      if (type === 'flat' && L2 < 1e-12 && dz < 0 && maxDepth > 0.3 && !(flags & F_RAPID))
        this._issue('plunge', 'info', 'Senkrechtes Eintauchen mit Schaftfräser – Rampe schont den Fräser', line, k);
    }
    return removed;
  }

  /** Abschluss-Hinweise (nach vollständigem Durchlauf) */
  finalIssues() {
    const out = this.issues.list();
    if (this.below > 0.05) out.push({ key: 'below', level: 'info', count: 1, lines: [this.belowLine],
      text: `Fräser fährt bis ${this.below.toFixed(2)} mm unter das Rohteil (Opferplatte unterlegen)` });
    return out;
  }

  /** Soll-Ist-Vergleich mit Bauteil-Höhenkarte (gleiches Raster), nur innerhalb der Teilfläche.
   *  Senkrechte Wände liegen im Raster nie exakt auf einer Zelle – deshalb wird gegen das
   *  Minimum/Maximum der Nachbarschaft (seitlich ≥ 0,1 mm bzw. 2× Toleranz) geprüft.
   *  Ergebnis je Zelle in this.dev: 0 = im Toleranzband, > 0 Restmaterial (mm),
   *  < 0 Bauteil verletzt (mm), NaN = außerhalb der Teilfläche. */
  compare(Hp, floor, tol) {
    const { H, nx, ny, res } = this;
    const N = H.length;
    if (!this._lo || this._lo.length !== N) { this._lo = new Float32Array(N); this._hi = new Float32Array(N); this._t1 = new Float32Array(N); this._t2 = new Float32Array(N); }
    const lo = this._lo, hi = this._hi, a = this._t1, b = this._t2;
    const rad = Math.max(1, Math.ceil(Math.max(0.1, 2 * tol) / res - 1e-9));
    // separierbarer Min/Max-Filter: erst Zeilen, dann Spalten
    for (let j = 0; j < ny; j++) {
      const row = j * nx;
      for (let i = 0; i < nx; i++) {
        let mn = Infinity, mx = -Infinity;
        const i0 = i - rad < 0 ? 0 : i - rad, i1 = i + rad >= nx ? nx - 1 : i + rad;
        for (let q = i0; q <= i1; q++) { const v = Hp[row + q]; if (v < mn) mn = v; if (v > mx) mx = v; }
        a[row + i] = mn; b[row + i] = mx;
      }
    }
    for (let j = 0; j < ny; j++) {
      const j0 = j - rad < 0 ? 0 : j - rad, j1 = j + rad >= ny ? ny - 1 : j + rad;
      for (let i = 0; i < nx; i++) {
        let mn = Infinity, mx = -Infinity;
        for (let q = j0; q <= j1; q++) { const c = q * nx + i; if (a[c] < mn) mn = a[c]; if (b[c] > mx) mx = b[c]; }
        lo[j * nx + i] = mn; hi[j * nx + i] = mx;
      }
    }
    const dev = this.dev && this.dev.length === N ? this.dev : (this.dev = new Float32Array(N));
    let n = 0, ok = 0, rest = 0, gouge = 0, maxRest = 0, maxGouge = 0;
    for (let c = 0; c < N; c++) {
      if (Hp[c] <= floor + 0.01) { dev[c] = NaN; continue; }
      n++;
      const h = H[c];
      let d = 0;
      if (h > hi[c] + tol) { d = h - hi[c]; rest++; if (d > maxRest) maxRest = d; } else if (h < lo[c] - tol) { d = h - lo[c]; gouge++; if (-d > maxGouge) maxGouge = -d; } else ok++;
      dev[c] = d;
    }
    return { cells: n, ok, rest, gouge, maxRest, maxGouge, okPct: n ? ok / n * 100 : 0, lateral: rad * res };
  }
}

/** Sinnvolle Rasterauflösung: so fein wie möglich bei höchstens ~maxCells Punkten,
 *  mindestens 0,05 mm und nie gröber als 1/6 des kleinsten Fräser-Ø (sofern die Zellenzahl reicht). */
export function autoRes(sx, sy, minD, maxCells = 1.0e6) {
  let r = Math.max(0.05, Math.sqrt(sx * sy / maxCells));
  r = Math.ceil(r * 100) / 100;
  const fine = Math.max(0.05, minD / 6);
  if (r > fine && sx * sy / (fine * fine) <= maxCells * 2) r = Math.ceil(fine * 100) / 100;
  return r;
}
