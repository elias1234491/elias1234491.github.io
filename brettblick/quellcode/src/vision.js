// Bilderkennung für das Schachbrett. Reines JavaScript ohne DOM, läuft auch in Node (Tests).
//
// Brettkoordinaten: x = 0..8 von der a- zur h-Linie, y = 0..8 von Reihe 1 zu Reihe 8,
// z = Höhe über dem Brett, alles in Feldbreiten. a1 ist das dunkle Feld bei (0..1, 0..1).

export const EMPTY_LIGHT = 0, EMPTY_DARK = 1, WHITE = 2, BLACK = 3;
const CLASSES = 4;

// ---------- Kleine Matrix-Helfer (3x3, zeilenweise) ----------
export function mul3(a, b) {
  const r = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++)
    r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return r;
}
export function apply(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}
function solve(A, b) {
  const n = b.length;
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
    if (Math.abs(A[p][i]) < 1e-12) return null;
    [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
    for (let r = i + 1; r < n; r++) {
      const f = A[r][i] / A[i][i];
      if (!f) continue;
      for (let c = i; c < n; c++) A[r][c] -= f * A[i][c];
      b[r] -= f * b[i];
    }
  }
  const x = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c];
    x[i] = s / A[i][i];
  }
  return x;
}
/** Homographie aus vier Punktpaaren. */
export function homography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solve(A, b);
  return h && [...h, 1];
}
export const BOARD_CORNERS = [[0, 0], [8, 0], [8, 8], [0, 8]]; // a1, h1, h8, a8
export const cornersToH = (c) => homography(BOARD_CORNERS, c);
export const hToCorners = (H) => BOARD_CORNERS.map(([x, y]) => apply(H, x, y));

// ---------- Bild ----------
/** Verkleinert auf höchstens maxW Pixel Breite (Flächenmittel). */
export function shrink(img, maxW) {
  const k = Math.max(1, Math.ceil(img.width / maxW));
  if (k === 1) return { width: img.width, height: img.height, data: img.data, k };
  const w = Math.floor(img.width / k), h = Math.floor(img.height / k), d = new Uint8ClampedArray(w * h * 4), s = img.data;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0;
    for (let j = 0; j < k; j++) {
      let p = ((y * k + j) * img.width + x * k) * 4;
      for (let i = 0; i < k; i++, p += 4) { r += s[p]; g += s[p + 1]; b += s[p + 2]; }
    }
    const q = (y * w + x) * 4, n = k * k;
    d[q] = r / n; d[q + 1] = g / n; d[q + 2] = b / n; d[q + 3] = 255;
  }
  return { width: w, height: h, data: d, k };
}
export function grayOf(img) {
  const n = img.width * img.height, g = new Float32Array(n), d = img.data;
  for (let i = 0, p = 0; i < n; i++, p += 4) g[i] = 0.3 * d[p] + 0.59 * d[p + 1] + 0.11 * d[p + 2];
  return { width: img.width, height: img.height, data: g };
}
export function blur(g, r) {
  if (r < 1) return g;
  const { width: w, height: h } = g, t = new Float32Array(w * h), o = new Float32Array(w * h), n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let s = 0; const row = y * w;
    for (let i = -r; i <= r; i++) s += g.data[row + Math.min(w - 1, Math.max(0, i))];
    for (let x = 0; x < w; x++) { t[row + x] = s / n; s += g.data[row + Math.min(w - 1, x + r + 1)] - g.data[row + Math.max(0, x - r)]; }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += t[Math.min(h - 1, Math.max(0, i)) * w + x];
    for (let y = 0; y < h; y++) { o[y * w + x] = s / n; s += t[Math.min(h - 1, y + r + 1) * w + x] - t[Math.max(0, y - r) * w + x]; }
  }
  return { width: w, height: h, data: o };
}

// ---------- Brett im Bild einrasten ----------
// Probenpaare links/rechts jeder Feldgrenze. Auf dem echten Brett wechselt dort hell/dunkel mit bekanntem Vorzeichen.
function edgeSamples(e, ts) {
  const inner = [], outer = [];
  for (let i = -1; i <= 9; i++) for (let j = -2; j <= 9; j++) {
    // Grenze x = i zwischen Feld (i-1, j) und (i, j); entsprechend gespiegelt für y = i
    const inside = i >= 1 && i <= 7 && j >= 0 && j <= 7;
    // Ein Ring außerhalb: dort darf sich das Muster NICHT fortsetzen, sonst sitzt das Gitter um ein Feld verschoben.
    const ring = !inside && i >= 0 && i <= 8 && j >= -1 && j <= 8 && (j === -1 || j === 8 || ((i === 0 || i === 8) && j >= 0 && j <= 7));
    if (!inside && !ring) continue;
    const s = (i + j) & 1 ? 1 : -1; // Feld (i, j) hell, wenn i + j ungerade
    for (const t of ts) {
      (inside ? inner : outer).push([i + e, j + t, i - e, j + t, s], [j + t, i + e, j + t, i - e, s]);
    }
  }
  return { inner, outer };
}
const EDGES = edgeSamples(0.13, [0.14, 0.32, 0.5, 0.68, 0.86]);
// Für die Feinstufe dicht an der Kante: weiter weg gäbe es ein Plateau, auf dem kleine Fehler nicht auffallen
const FINE = [0.07, 0.035].map((e) => edgeSamples(e, [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]));

// Liegt das echte Brett um 90 Grad gedreht (a1 hell), sind hell und dunkel vertauscht.
let SIGN = 1; export const setSign = (v) => { SIGN = v; }; export const getSign = () => SIGN;

export function gridScore(g, H, edges = EDGES, cap = 40, flip = SIGN) {
  const { width: w, height: h, data } = g;
  const at = (x, y) => {
    const q = H[6] * x + H[7] * y + H[8];
    if (q <= 0) return NaN;
    const u = (H[0] * x + H[1] * y + H[2]) / q, v = (H[3] * x + H[4] * y + H[5]) / q;
    if (!(u >= 0 && v >= 0 && u < w - 1 && v < h - 1)) return NaN;
    const a = u | 0, b = v | 0, fu = u - a, fv = v - b, p = b * w + a;
    return (data[p] * (1 - fu) + data[p + 1] * fu) * (1 - fv) + (data[p + w] * (1 - fu) + data[p + w + 1] * fu) * fv;
  };
  const sum = (list) => {
    let s = 0;
    for (const [x1, y1, x2, y2, sg] of list) {
      const d = (at(x1, y1) - at(x2, y2)) * sg * flip;
      if (d === d) s += d > cap ? cap : d < -cap ? -cap : d;
    }
    return s / list.length;
  };
  return sum(edges.inner) - 0.35 * Math.max(0, sum(edges.outer));
}

/** Schnelle Bewertung vieler grober Schätzungen auf demselben Bild. */
export function gridQuality(img, Htypical) {
  let sq = img.width / 16;
  if (Htypical) { const c = hToCorners(Htypical); sq = Math.hypot(c[0][0] - c[1][0], c[0][1] - c[1][1]) / 8; }
  const g = blur(grayOf(img), Math.max(1, Math.round(sq * 0.15)));
  return (H) => gridScore(g, H);
}

// Störung der Brettebene, Parameter in Feldbreiten
function warp(p) {
  const d = [[-4, -4], [4, -4], [4, 4], [-4, 4]];
  return homography(BOARD_CORNERS, d.map(([x, y], i) => [x + 4 + p[2 * i], y + 4 + p[2 * i + 1]]));
}

/**
 * Rastet eine grobe Schätzung am Schachbrettmuster ein.
 * search = wie weit (in Feldbreiten) die Schätzung daneben liegen darf.
 * Liefert { H, score } mit H in Pixeln des übergebenen Bildes.
 */
export function refineBoard(img, H0, search = 0.7, quick = false) {
  const c = hToCorners(H0), side = Math.hypot(c[0][0] - c[1][0], c[0][1] - c[1][1]) + Math.hypot(c[2][0] - c[3][0], c[2][1] - c[3][1]);
  const sq = side / 16, gray = grayOf(img);
  const coarse = blur(gray, Math.round(sq * 0.12)), fine = blur(gray, Math.round(sq * 0.04));
  const evalP = (g, p) => { const W = warp(p); return W ? gridScore(g, mul3(H0, W)) : -1e9; };

  // 1. Grobe Suche: Verschiebung, Drehung, Größe
  const sim = (dx, dy, rot, sc) => {
    const p = [], co = Math.cos(rot) * sc, si = Math.sin(rot) * sc;
    for (const [x, y] of [[-4, -4], [4, -4], [4, 4], [-4, 4]]) p.push(co * x - si * y - x + dx, si * x + co * y - y + dy);
    return p;
  };
  const cand = [], st = 0.2, n = Math.ceil(search / st);
  for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) for (const rot of quick ? [0] : [-0.05, 0, 0.05]) for (const sc of quick ? [1] : [0.94, 1, 1.06]) {
    const p = sim(i * st, j * st, rot, sc);
    cand.push([evalP(coarse, p), p]);
  }
  cand.sort((a, b) => b[0] - a[0]);

  // 2. Feinsuche über alle acht Freiheitsgrade
  const climb = (g, p, step, minStep) => climbWith((q) => evalP(g, q), p, step, minStep);
  const starts = [];
  for (const cnd of cand) {
    if (starts.length >= (quick ? 1 : 5)) break;
    if (starts.every((s) => Math.hypot(s[1][0] - cnd[1][0], s[1][1] - cnd[1][1], s[1][4] - cnd[1][4], s[1][5] - cnd[1][5]) > 0.35)) starts.push(cnd);
  }
  let best = [-1e9, null];
  for (const s of starts) { const r = climb(coarse, s[1], 0.12, 0.02); if (r[0] > best[0]) best = r; }
  if (!quick) best = climb(fine, best[1], 0.04, 0.004);
  return { H: mul3(H0, warp(best[1])), score: best[0], shift: Math.max(...best[1].map(Math.abs)) };
}
function climbWith(evalAt, p, step, minStep) {
  let best = evalAt(p); p = p.slice();
  while (step > minStep) {
    let moved = false;
    for (let k = 0; k < DIRS.length; k++) for (const s of [step, -step]) {
      const q = p.map((v, i) => v + DIRS[k][i] * s), e = evalAt(q);
      if (e > best) { best = e; p = q; moved = true; break; }
    }
    if (!moved) step /= 2;
  }
  return [best, p];
}
/**
 * Nachjustieren mit bekannter (ungefährer) Stellung: Stellen, an denen Figuren die Feldgrenzen verdecken,
 * zählen nicht mit. Das verhindert, dass die vollen Grundreihen das Gitter verziehen.
 */
export function refineAround(img, H, pos, focal) {
  const gray = grayOf(img), side = Math.sqrt(Math.abs(quadArea(hToCorners(H)))) / 8, soft = [blur(gray, Math.max(1, Math.round(side * 0.06))), blur(gray, side > 28 ? 1 : 0)];
  let score = 0;
  for (let round = 0; round < 3; round++) {
    const lvl = Math.min(1, round), g = soft[lvl], E = FINE[lvl];
    const v = new View(img, H, { focal, cell: 10, plain: true }), lab = v.labels(pos), free = (x, y) => {
      const [a, b] = apply(H, x, y), i = Math.round((a - v.x0) / v.step), j = Math.round((b - v.y0) / v.step);
      if (i < 1 || j < 1 || i >= v.w - 1 || j >= v.h - 1) return true;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const c = lab[(j + dj) * v.w + i + di]; if (c === WHITE || c === BLACK) return false; }
      return true;
    };
    const keep = (e) => free(e[0], e[1]) && free(e[2], e[3]), edges = { inner: E.inner.filter(keep), outer: E.outer.filter(keep) };
    if (edges.inner.length < 250) break;
    const [sc, p] = climbWith((q) => { const W = warp(q); return W ? gridScore(g, mul3(H, W), edges, 110) - 2 * q.reduce((a, t) => a + t * t, 0) : -1e9; }, new Array(8).fill(0), lvl ? 0.04 : 0.12, 0.004);
    H = mul3(H, warp(p));
  }
  return { H, score: gridScore(soft[0], H) };
}
const DIRS = (() => {
  const e = (f) => [0, 1, 2, 3, 4, 5, 6, 7].map(f), d = [];
  d.push(e((i) => (i % 2 === 0 ? 1 : 0)), e((i) => (i % 2 ? 1 : 0)));               // Verschiebung
  d.push([-1, -1, 1, -1, 1, 1, -1, 1], [1, -1, 1, 1, -1, 1, -1, -1]);               // Größe, Drehung
  d.push([1, 0, 1, 0, 0, 0, 0, 0], [0, 0, 0, 0, 1, 0, 1, 0], [0, 1, 0, 1, 0, 0, 0, 0], [0, 0, 0, 0, 0, 1, 0, 1]);
  for (let k = 0; k < 8; k++) d.push(e((i) => (i === k ? 1 : 0)));                  // einzelne Ecken
  return d;
})();

// ---------- Kamera ----------
/** Brennweite aus einer Homographie (quadratische Pixel, Hauptpunkt = Bildmitte). null, wenn nicht bestimmbar. */
export function focalFromH(H, cx, cy) {
  const h = [H[0] - cx * H[6], H[1] - cx * H[7], H[3] - cy * H[6], H[4] - cy * H[7], H[6], H[7]];
  const f2a = -(h[0] * h[1] + h[2] * h[3]) / (h[4] * h[5]);
  const f2b = (h[1] * h[1] + h[3] * h[3] - h[0] * h[0] - h[2] * h[2]) / (h[4] * h[4] - h[5] * h[5]);
  const wa = Math.abs(h[4] * h[5]), wb = Math.abs(h[4] * h[4] - h[5] * h[5]);
  const f2 = wa > wb / 2 ? f2a : f2b;
  return f2 > 0 && Number.isFinite(f2) ? Math.sqrt(f2) : null;
}
/** 3x4-Projektionsmatrix (Brettkoordinaten mit Höhe -> Pixel). */
export function projectionFromH(H, f, cx, cy) {
  const c = (i) => [(H[i] - cx * H[6 + i]) / f, (H[3 + i] - cy * H[6 + i]) / f, H[6 + i]];
  let a = c(0), b = c(1), t = c(2);
  let s = 2 / (Math.hypot(...a) + Math.hypot(...b));
  if (t[2] * s < 0) s = -s;
  a = a.map((v) => v * s); b = b.map((v) => v * s); t = t.map((v) => v * s);
  // Höhenrichtung senkrecht zum Brett, zur Kamera hin
  let n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const l = Math.hypot(...n); n = n.map((v) => v / l);
  const mid = [0, 1, 2].map((i) => t[i] + 4 * a[i] + 4 * b[i]);
  if (n[0] * mid[0] + n[1] * mid[1] + n[2] * mid[2] > 0) n = n.map((v) => -v);
  const row = (k) => k === 2 ? [a[2], b[2], n[2], t[2]] : [a, b, n, t].map((v) => f * v[k] + (k ? cy : cx) * v[2]);
  return [...row(0), ...row(1), ...row(2)];
}

// ---------- Figurenformen: [Höhe, Radius] in Feldbreiten ----------
export const SHAPES = {
  p: [[0, .27], [.12, .25], [.25, .15], [.5, .11], [.62, .16], [.75, .16], [.86, .08]],
  r: [[0, .31], [.15, .29], [.3, .2], [.65, .18], [.8, .23], [.98, .23]],
  n: [[0, .31], [.15, .29], [.3, .2], [.55, .23], [.8, .27], [1, .22], [1.12, .12]],
  b: [[0, .31], [.15, .29], [.3, .18], [.7, .12], [.9, .18], [1.1, .16], [1.28, .06]],
  q: [[0, .34], [.15, .32], [.35, .2], [.9, .13], [1.2, .2], [1.35, .22], [1.5, .08]],
  k: [[0, .34], [.15, .32], [.35, .2], [1, .14], [1.3, .21], [1.45, .2], [1.68, .07]],
};

/** Eine Aufnahme mit bekannter Brettlage: rechnet Stellungen in erwartete Bilder um. */
export class View {
  constructor(img, H, { focal = null, cell = 15, plain = false } = {}) {
    const cx = img.width / 2, cy = img.height / 2;
    const f = focal || Math.min(3, Math.max(0.5, (focalFromH(H, cx, cy) || img.width) / img.width)) * img.width;
    this.P = projectionFromH(H, f, cx, cy);
    this.H = H;
    // Ausschnitt mit etwas Rand für hohe Figuren, abgetastet mit rund `cell` Punkten je Feld
    const pts = [];
    for (const [x, y] of BOARD_CORNERS) for (const z of [0, 1.7]) pts.push(this.project(x, y, z));
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const area = Math.abs(quadArea(hToCorners(H)));
    this.step = Math.max(0.5, Math.sqrt(area / 64) / cell);
    this.x0 = Math.min(...xs); this.y0 = Math.min(...ys);
    this.w = Math.ceil((Math.max(...xs) - this.x0) / this.step) + 1;
    this.h = Math.ceil((Math.max(...ys) - this.y0) / this.step) + 1;
    this.floor = this.#floor();
    this.feat = plain ? null : this.#features(img);
    this.masks = new Map();
    this.order = this.#order();
  }
  project(x, y, z) {
    const P = this.P, w = P[8] * x + P[9] * y + P[10] * z + P[11];
    return [(P[0] * x + P[1] * y + P[2] * z + P[3]) / w, (P[4] * x + P[5] * y + P[6] * z + P[7]) / w];
  }
  #floor() {
    const inv = homography(hToCorners(this.H), BOARD_CORNERS), out = new Uint8Array(this.w * this.h).fill(255);
    this.square = new Uint8Array(this.w * this.h).fill(255); this.cellIx = new Int32Array(this.w * this.h).fill(-1);
    for (let j = 0; j < this.h; j++) for (let i = 0; i < this.w; i++) {
      const [x, y] = apply(inv, this.x0 + i * this.step, this.y0 + j * this.step);
      if (x < 0 || y < 0 || x >= 8 || y >= 8) continue;
      const a = x | 0, b = y | 0, k = j * this.w + i;
      out[k] = (a + b) & 1 ? EMPTY_LIGHT : EMPTY_DARK;
      this.square[k] = b * 8 + a; this.cellIx[k] = ((y * RT) | 0) * RT * 8 + ((x * RT) | 0);
      const fx = x - a, fy = y - b;
      if (Math.min(fx, fy, 1 - fx, 1 - fy) < 0.06) out[k] = 254; // Feldgrenze: ohne Aussage
    }
    return out;
  }
  #features(img) {
    // Farbe in einem hellen/farbigen Raum plus lokale Unruhe (leere Felder sind glatt, Figuren nicht)
    const n = this.w * this.h, F = new Float32Array(n * 4), r = Math.max(0, Math.round(this.step / 2 - 0.5)), { width: W, height: Hh, data } = img;
    for (let j = 0, k = 0; j < this.h; j++) for (let i = 0; i < this.w; i++, k++) {
      const u = Math.round(this.x0 + i * this.step), v = Math.round(this.y0 + j * this.step);
      if (u - r < 0 || v - r < 0 || u + r >= W || v + r >= Hh) { F[k * 4] = -1; continue; }
      let R = 0, G = 0, B = 0, m = 0;
      for (let y = v - r; y <= v + r; y++) for (let x = u - r; x <= u + r; x++) { const p = (y * W + x) * 4; R += data[p]; G += data[p + 1]; B += data[p + 2]; m++; }
      R /= m; G /= m; B /= m;
      const L = 0.3 * R + 0.59 * G + 0.11 * B, s = R + G + B + 30;
      F[k * 4] = Math.sqrt(L * 255); F[k * 4 + 1] = (R - G) / s * 3; F[k * 4 + 2] = (G - B) / s * 3;
    }
    for (let j = 0, k = 0; j < this.h; j++) for (let i = 0; i < this.w; i++, k++) {
      const a = F[k * 4]; if (a < 0) continue;
      const b = i + 1 < this.w ? F[k * 4 + 4] : a, c = j + 1 < this.h ? F[(k + this.w) * 4] : a, d = i ? F[k * 4 - 4] : a, e = j ? F[(k - this.w) * 4] : a;
      F[k * 4 + 3] = Math.max(Math.abs(b - d), Math.abs(c - e));
    }
    return F;
  }
  #order() {
    // Von hinten nach vorne zeichnen
    const P = this.P, d = [];
    for (let s = 0; s < 64; s++) d.push([P[8] * ((s & 7) + .5) + P[9] * ((s >> 3) + .5) + P[11], s]);
    return d.sort((a, b) => b[0] - a[0]).map((x) => x[1]);
  }
  mask(sq, type) {
    const key = sq * 8 + 'prnbqk'.indexOf(type);
    let m = this.masks.get(key);
    if (m) return m;
    const X = (sq & 7) + .5, Y = (sq >> 3) + .5, hit = new Set(), prof = SHAPES[type];
    const paint = (z, r) => {
      // Kreis in Höhe z als Vieleck ausfüllen
      const poly = [];
      for (let a = 0; a < 12; a++) { const [u, v] = this.project(X + r * Math.cos(a * Math.PI / 6), Y + r * Math.sin(a * Math.PI / 6), z); poly.push([(u - this.x0) / this.step, (v - this.y0) / this.step]); }
      const ys = poly.map((p) => p[1]);
      for (let y = Math.max(0, Math.ceil(Math.min(...ys))); y <= Math.min(this.h - 1, Math.max(...ys)); y++) {
        let lo = 1e9, hi = -1e9;
        for (let a = 0; a < 12; a++) {
          const p = poly[a], q = poly[(a + 1) % 12];
          if ((p[1] <= y) === (q[1] <= y)) continue;
          const x = p[0] + (y - p[1]) / (q[1] - p[1]) * (q[0] - p[0]);
          if (x < lo) lo = x; if (x > hi) hi = x;
        }
        for (let x = Math.max(0, Math.ceil(lo)); x <= Math.min(this.w - 1, hi); x++) hit.add(y * this.w + x);
      }
    };
    for (let i = 0; i + 1 < prof.length; i++) {
      const [z0, r0] = prof[i], [z1, r1] = prof[i + 1], n = Math.max(1, Math.round((z1 - z0) / 0.06));
      for (let k = 0; k < n; k++) paint(z0 + (z1 - z0) * k / n, r0 + (r1 - r0) * k / n);
    }
    m = Int32Array.from(hit);
    this.masks.set(key, m);
    return m;
  }
  /** Erwartete Klasse je Bildpunkt für eine Stellung (64 Zeichen, a1..h8, '.' = leer). */
  labels(pos, out = new Uint8Array(this.floor.length)) {
    out.set(this.floor);
    for (const s of this.order) {
      const c = pos[s];
      if (c === '.') continue;
      const lower = c.toLowerCase(), cls = c === lower ? BLACK : WHITE;
      for (const k of this.mask(s, lower)) out[k] = cls;
    }
    return out;
  }
}
function quadArea(c) { let a = 0; for (let i = 0; i < 4; i++) { const p = c[i], q = c[(i + 1) % 4]; a += p[0] * q[1] - p[1] * q[0]; } return a / 2; }

// ---------- Farbmodell, das am eigenen Brett gelernt wird ----------
// Zusätzlich merken wir uns je Feld, wie es leer aussieht (Maserung), in RT x RT Zellen pro Feld.
const RT = 12, RN = RT * 8, DB = 24, dBin = (d) => { const b = (d / 3) | 0; return b >= DB ? DB - 1 : b; };
const TEX_W = 0.7;
const BL = 20, BC = 14, BT = 4;
const clampBin = (v, n) => (v < 0 ? 0 : v >= n ? n - 1 : v | 0);
export class ColorModel {
  constructor() { this.hist = null; this.tex = new Float32Array(RN * RN); this.texN = new Float32Array(RN * RN); this.dLLR = null; }
  static bin(F, o, gain) {
    const l = clampBin(F[o] * gain / 255 * BL, BL), a = clampBin((F[o + 1] + 0.25) / 1 * BC, BC), b = clampBin((F[o + 2] + 0.25) / 1 * BC, BC);
    const g = F[o + 3], t = g < 5 ? 0 : g < 12 ? 1 : g < 28 ? 2 : 3;
    return ((l * BC + a) * BC + b) * BT + t;
  }
  /** Lernt aus einer Aufnahme mit bekannter Stellung. weight < 1 mischt nur dazu (Licht ändert sich langsam). */
  learn(view, pos, weight = 1) {
    const N = BL * BC * BC * BT, lab = view.labels(pos), h = Array.from({ length: CLASSES }, () => new Float32Array(N));
    if (!this.hist) this.refL = this.#emptyL(view, lab);
    const gain = this.#gain(view, lab);
    for (let k = 0; k < lab.length; k++) if (lab[k] < CLASSES && view.feat[k * 4] >= 0) h[lab[k]][ColorModel.bin(view.feat, k * 4, gain)]++;
    const sm = h.map(smooth);
    if (!this.hist || weight >= 1) this.hist = sm;
    else for (let c = 0; c < CLASSES; c++) for (let i = 0; i < N; i++) this.hist[c][i] = this.hist[c][i] * (1 - weight) + sm[c][i] * weight;
    this.#log(); this.#learnTexture(view, lab, gain);
  }
  /** Kleinster Helligkeitsunterschied zur gemerkten Maserung, mit etwas Spielraum für Gitterfehler. */
  #texDiff(ix, L) {
    const y = (ix / RN) | 0, x = ix % RN; let d = 1e9, sg = (((x / RT) | 0) + ((y / RT) | 0)) & 1;
    for (let j = Math.max(0, y - 1); j <= Math.min(RN - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(RN - 1, x + 1); i++) {
      if (((((i / RT) | 0) + ((j / RT) | 0)) & 1) !== sg) continue;
      const q = j * RN + i; if (this.texN[q] < 0.5) continue; const e = Math.abs(this.tex[q] - L); if (e < d) d = e;
    }
    return d;
  }
  #learnTexture(view, lab, gain) {
    const F = view.feat, sumL = new Float32Array(RN * RN), cnt = new Float32Array(RN * RN), n = lab.length;
    // Verteilung der Unterschiede: „leer“ gegen Figuren jeder Farbe auf hellem und dunklem Feld
    const hE = new Float32Array(DB), hP = [0, 1, 2, 3].map(() => new Float32Array(DB)); let seenBefore = 0;
    for (let k = 0; k < n; k++) {
      const ix = view.cellIx[k]; if (ix < 0 || F[k * 4] < 0 || lab[k] > 1) continue;
      const L = F[k * 4] * gain; sumL[ix] += L; cnt[ix]++;
      if (this.dLLR) { const d = this.#texDiff(ix, L); if (d < 1e8) { hE[dBin(d)]++; seenBefore++; } }
    }
    for (let i = 0; i < sumL.length; i++) if (cnt[i]) { const m = sumL[i] / cnt[i], w = this.texN[i] < 0.5 ? 1 : 0.35; this.tex[i] = this.tex[i] * (1 - w) + m * w; this.texN[i] = 1; }
    // Figurenpunkte gegen zufällige leere Zellen: wie oft passt das zufällig?
    const cells = [[], []]; for (let i = 0; i < RN * RN; i += 3) if (this.texN[i] > 0.5) cells[((((i % RN) / RT) | 0) + (((i / RN) | 0) / RT | 0)) & 1].push(i);
    if (!cells[0].length || !cells[1].length) return;
    let z = 1; for (let k = 0; k < n; k += 2) if ((lab[k] === WHITE || lab[k] === BLACK) && F[k * 4] >= 0) for (const s of [0, 1]) { z = (z * 16807) % 2147483647; const c = cells[s]; hP[(lab[k] - WHITE) * 2 + s][dBin(this.#texDiff(c[z % c.length], F[k * 4] * gain))]++; }
    const norm = (h) => { const o = new Float32Array(DB); let t = 0; for (let i = 0; i < DB; i++) { o[i] = h[i] * .5 + ((h[i - 1] || 0) + (h[i + 1] || 0)) * .25; t += o[i]; } return o.map((v) => (v + t * 0.002) / (t * (1 + 0.002 * DB) || 1)); };
    // Vor dem zweiten Bild gibt es keine echten Vergleichswerte: vorsichtige Annahme
    const guess = Float32Array.from({ length: DB }, (_, i) => 0.92 * Math.exp(-i / 1.6) + 0.02), now = norm(seenBefore > 500 ? hE : guess);
    this.dEmpty = this.dEmpty && seenBefore > 500 ? this.dEmpty.map((v, i) => v * 0.6 + now[i] * 0.4) : this.dEmpty || now;
    this.dPiece = this.dPiece ? this.dPiece.map((h, c) => { const q = norm(hP[c]); return h.map((v, i) => v * 0.8 + q[i] * 0.2); }) : hP.map(norm);
    this.dLLR = this.dPiece.map((h) => h.map((v, i) => Math.max(-2.2, Math.min(1.6, Math.log(v / this.dEmpty[i])))));
  }
  #emptyL(view, lab) {
    const v = [];
    for (let k = 0; k < lab.length; k++) if (lab[k] <= 1 && view.feat[k * 4] >= 0) v.push(view.feat[k * 4]);
    v.sort((a, b) => a - b);
    return v.length ? v[v.length >> 1] : 128;
  }
  #gain(view, lab) { return Math.min(1.6, Math.max(0.6, this.refL / this.#emptyL(view, lab))); }
  #log() {
    const N = this.hist[0].length;
    this.logp = this.hist.map(() => new Float32Array(N));
    for (let i = 0; i < N; i++) {
      let m = 0;
      for (let c = 0; c < CLASSES; c++) m += this.hist[c][i];
      for (let c = 0; c < CLASSES; c++) this.logp[c][i] = Math.max(-3, Math.log((this.hist[c][i] + 2e-5) / (m / CLASSES + 2e-5)));
    }
  }
  /** Log-Wahrscheinlichkeiten je Bildpunkt und Klasse. */
  likelihood(view, posGuess) {
    const lab = view.labels(posGuess), gain = this.#gain(view, lab), n = lab.length, L = new Float32Array(n * CLASSES);
    for (let k = 0; k < n; k++) {
      if (view.feat[k * 4] < 0) continue;
      const b = ColorModel.bin(view.feat, k * 4, gain);
      for (let c = 0; c < CLASSES; c++) L[k * CLASSES + c] = this.logp[c][b];
      const ix = view.cellIx[k];
      if (ix >= 0 && this.dLLR) { const d = this.#texDiff(ix, view.feat[k * 4] * gain); if (d < 1e8) { const s = (((ix % RN) / RT | 0) + ((ix / RN | 0) / RT | 0)) & 1, q = dBin(d); L[k * CLASSES + WHITE] += TEX_W * this.dLLR[s][q]; L[k * CLASSES + BLACK] += TEX_W * this.dLLR[2 + s][q]; } }
    }
    return L;
  }
}
function smooth(h) {
  // Verwischt das Histogramm in Helligkeit und Farbe und normiert es
  let src = h;
  const strides = [[BC * BC * BT, BL], [BC * BT, BC], [BT, BC], [1, BT]];
  for (const [st, n] of strides) {
    const out = new Float32Array(src.length);
    for (let i = 0; i < src.length; i++) {
      const v = src[i]; if (!v) continue;
      const p = ((i / st) | 0) % n;
      out[i] += v * 0.6; out[p > 0 ? i - st : i] += v * 0.2; out[p < n - 1 ? i + st : i] += v * 0.2;
    }
    src = out;
  }
  let s = 0; for (const v of src) s += v;
  if (s) for (let i = 0; i < src.length; i++) src[i] /= s;
  return src;
}

/** Bewertet Stellungen gegen eine Aufnahme. Höher = passt besser. */
export class Scorer {
  constructor(view, model, posGuess) { this.view = view; this.L = model.likelihood(view, posGuess); this.buf = new Uint8Array(view.floor.length); }
  score(pos) {
    const lab = this.view.labels(pos, this.buf), L = this.L;
    let s = 0;
    for (let k = 0; k < lab.length; k++) if (lab[k] < CLASSES) s += L[k * CLASSES + lab[k]];
    return s;
  }
  /** Ausgangsstellung für near(): merkt sich je Bildpunkt, welche Figuren ihn verdecken (vorderste zuerst). */
  from(pos) {
    const v = this.view, n = v.floor.length; this.pos0 = pos; this.sum0 = this.score(pos); this.lab0 = this.buf.slice();
    this.head = new Int32Array(n).fill(-1); this.next = []; this.who = []; this.rank ||= (() => { const r = new Uint8Array(64); v.order.forEach((s, i) => { r[s] = i + 1; }); return r; })();
    for (const s of v.order) if (pos[s] !== '.') for (const k of v.mask(s, pos[s].toLowerCase())) { this.next.push(this.head[k]); this.who.push(s); this.head[k] = this.who.length - 1; }
    this.mark = new Uint32Array(n); this.top = new Uint8Array(n); this.cls = new Uint8Array(n); this.done = new Uint32Array(n); this.id = 0; return this.sum0;
  }
  /** Punktzahl einer Stellung, die sich von der Ausgangsstellung nur auf wenigen Feldern unterscheidet. Rechnet nur diese Stellen nach: rund zehnmal schneller. */
  near(pos) {
    const p0 = this.pos0, v = this.view, L = this.L, diff = []; for (let s = 0; s < 64; s++) if (pos[s] !== p0[s]) diff.push(s); if (!diff.length) return this.sum0; if (diff.length > 14) return this.score(pos);
    const id = ++this.id, gone = new Uint8Array(64), { mark, top, cls, done, head, next, who, rank } = this, areas = []; let sum = this.sum0;
    for (const s of diff) if (p0[s] !== '.') { gone[s] = 1; areas.push(v.mask(s, p0[s].toLowerCase())); }
    for (const s of diff) if (pos[s] !== '.') { const low = pos[s].toLowerCase(), c = pos[s] === low ? BLACK : WHITE, r = rank[s], m = v.mask(s, low); areas.push(m); for (const k of m) if (mark[k] !== id || r > top[k]) { mark[k] = id; top[k] = r; cls[k] = c; } }
    for (const m of areas) for (const k of m) {
      if (done[k] === id) continue; done[k] = id; let i = head[k]; while (i >= 0 && gone[who[i]]) i = next[i];
      let c = v.floor[k]; if (i >= 0) { const s = who[i]; c = p0[s] === p0[s].toLowerCase() ? BLACK : WHITE; if (mark[k] === id && top[k] > rank[s]) c = cls[k]; } else if (mark[k] === id) c = cls[k];
      const o = this.lab0[k]; if (c !== o) sum += (c < CLASSES ? L[k * CLASSES + c] : 0) - (o < CLASSES ? L[k * CLASSES + o] : 0);
    }
    return sum;
  }
  /**
   * Wie schlecht passt jedes einzelne Feld (und jede Figur) zur Stellung? Liefert die größten Abweichungen, absteigend.
   * Bei der richtigen Stellung bleiben alle klein; eine Hand, ein Ärmel oder eine angehobene Figur fällt auf.
   */
  misfit(pos) {
    const v = this.view, L = this.L, lab = v.labels(pos, this.buf), own = Uint8Array.from(v.square), n = new Float32Array(128), r = new Float32Array(128);
    for (const s of v.order) if (pos[s] !== '.') for (const k of v.mask(s, pos[s].toLowerCase())) own[k] = 64 + s;
    let unit = 0;
    for (let k = 0; k < lab.length; k++) {
      if (lab[k] >= CLASSES) continue; if (lab[k] < 2) unit++; const o = k * CLASSES, c = lab[k];
      // Vergleich nur „leer“ gegen „Figur“ und Weiß gegen Schwarz, nicht helles gegen dunkles Feld
      const base = v.floor[k] < 2 ? L[o + v.floor[k]] : c > 1 ? -9 : 0; n[own[k]]++; r[own[k]] += Math.max(base, L[o + WHITE], L[o + BLACK]) - L[o + c];
    }
    const cell = v.w * v.h ? v.floor.reduce((a, f) => a + (f < 2), 0) / 64 : 1, out = [];
    for (let i = 0; i < 128; i++) if (n[i] > cell * 0.22) out.push([r[i] / n[i], i]);
    return out.sort((a, b) => b[0] - a[0]);
  }
  /** Mittlere Übereinstimmung je Bildpunkt (bei der Kalibrierung etwa 1, bei verdecktem Brett deutlich kleiner). */
  quality(pos) {
    const lab = this.view.labels(pos, this.buf); let n = 0;
    for (let k = 0; k < lab.length; k++) if (lab[k] < CLASSES && this.view.feat[k * 4] >= 0) n++;
    return n ? this.score(pos) / n : 0;
  }
}
