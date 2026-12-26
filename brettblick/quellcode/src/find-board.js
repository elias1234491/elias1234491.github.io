// Findet ein Schachbrett im Kamerabild, ohne dass jemand es vorher markiert.
//
// Idee: Wo vier Felder zusammenstoßen, entsteht ein Kreuz (hell/dunkel über Eck). Das gibt es fast nur auf Schachbrettern.
// Von oben gesehen liegen diese Kreuze auf einem quadratischen Raster, und hell/dunkel wechselt von Kreuz zu Kreuz.
// Die Neigung des Kopfes kennt die Brille, also lässt sich das Bild rechnerisch auf eine waagrechte Fläche legen.
import { shrink, grayOf, blur, gridScore, mul3, apply, cornersToH, hToCorners } from './vision.js';

export function inv3(m) {
  const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, t = a * A + b * B + c * C;
  return [A / t, (c * h - b * i) / t, (b * f - c * e) / t, B / t, (a * i - c * g) / t, (c * d - a * f) / t, C / t, (b * g - a * h) / t, (a * e - b * d) / t];
}
/**
 * Abbildung waagrechte Ebene -> Bild. Ebene liegt eine Einheit unter der Kamera, Koordinaten (X, Z) wie im Raum.
 * view: Matrix Raum -> Kopf (spaltenweise, 4x4).
 */
export function groundH(cam, view, w, h) {
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch), cr = Math.cos(cam.roll), sr = Math.sin(cam.roll), F = cam.f * w;
  const col = ([X, Y, Z]) => {
    let x = view[0] * X + view[4] * Y + view[8] * Z, y = view[1] * X + view[5] * Y + view[9] * Z, z = view[2] * X + view[6] * Y + view[10] * Z, t;
    t = cy * x - sy * z; z = sy * x + cy * z; x = t; t = cp * y + sp * z; z = -sp * y + cp * z; y = t; t = cr * x + sr * y; y = -sr * x + cr * y; x = t;
    return [F * x - (w / 2) * z, -F * y - (h / 2) * z, -z];
  };
  const a = col([1, 0, 0]), b = col([0, 0, 1]), c = col([0, -1, 0]); return [a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]];
}

/** Kreuzungspunkte: [x, y, Lxx, Lxy, Lyy, Stärke] */
export function crossings(g, most = 420) {
  const { width: w, height: h, data: d } = g, R = new Float32Array(w * h), q = 2, m = 6;
  for (let y = m; y < h - m; y++) for (let x = m, p = y * w + m; x < w - m; x++, p++) {
    const c = 2 * d[p], xx = d[p + q] - c + d[p - q], yy = d[p + q * w] - c + d[p - q * w], xy = (d[p + q * w + q] + d[p - q * w - q] - d[p + q * w - q] - d[p - q * w + q]) / 4;
    const r = xy * xy - xx * yy; if (r > 6) R[p] = r;
  }
  const out = [];
  for (let y = m; y < h - m; y++) for (let x = m, p = y * w + m; x < w - m; x++, p++) {
    const r = R[p]; if (!r) continue; let top = true; for (let j = -3; j <= 3 && top; j++) for (let i = -3; i <= 3; i++) { const v = R[p + j * w + i]; if (v > r || (v === r && (j > 0 || (j === 0 && i > 0)))) { top = false; break; } }
    if (top) out.push([x, y, r, p]);
  }
  out.sort((a, b) => b[2] - a[2]); const pts = [];
  for (const [x, y, r, p] of out) {
    if (pts.length >= most) break;
    // Rundherum muss es genau viermal wechseln: hell, dunkel, hell, dunkel
    const ring = []; let s = 0; for (const [i, j] of RING) { const v = d[p + j * w + i]; ring.push(v); s += v; } s /= 16; let n = 0; for (let k = 0; k < 16; k++) if ((ring[k] > s) !== (ring[(k + 1) & 15] > s)) n++; if (n !== 4) continue;
    const c = 2 * d[p], xx = (d[p + q] - c + d[p - q]) / 4, yy = (d[p + q * w] - c + d[p - q * w]) / 4, xy = (d[p + q * w + q] + d[p - q * w - q] - d[p + q * w - q] - d[p - q * w + q]) / 16, gx = (d[p + q] - d[p - q]) / 4, gy = (d[p + q * w] - d[p - q * w]) / 4, D = xx * yy - xy * xy;
    let ox = -(yy * gx - xy * gy) / D, oy = -(xx * gy - xy * gx) / D; if (!(Math.abs(ox) < 1.6 && Math.abs(oy) < 1.6)) { ox = oy = 0; }
    pts.push([x + ox, y + oy, xx, xy, yy, r]);
  }
  return pts;
}
const RING = [[5, 0], [5, 2], [4, 4], [2, 5], [0, 5], [-2, 5], [-4, 4], [-5, 2], [-5, 0], [-5, -2], [-4, -4], [-2, -5], [0, -5], [2, -5], [4, -4], [5, -2]];

/** Kleinste Quadrate: Raster (i, j) -> Ebene. Affin bei wenigen, projektiv bei vielen Punkten. */
function fitLattice(nodes, pts, proj) {
  const n = proj ? 8 : 6, A = Array.from({ length: n }, () => new Float64Array(n + 1)), add = (r, v) => { for (let i = 0; i < n; i++) { if (!r[i]) continue; for (let j = 0; j < n; j++) A[i][j] += r[i] * r[j]; A[i][n] += r[i] * v; } };
  for (const { i, j, k } of nodes) { const { X, Z } = pts[k]; add(proj ? [i, j, 1, 0, 0, 0, -X * i, -X * j] : [i, j, 1, 0, 0, 0], X); add(proj ? [0, 0, 0, i, j, 1, -Z * i, -Z * j] : [0, 0, 0, i, j, 1], Z); }
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r; if (Math.abs(A[p][c]) < 1e-14) return null; [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = A[r][c] / A[c][c]; if (f) for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k]; }
  }
  const x = A.map((r, i) => r[n] / r[i]); return proj ? [...x, 1] : [...x, 0, 0, 1];
}

/** Brett an ungefähr bekannter Stelle genau nachmessen (H0: Feld -> Pixel). Viel schneller als die Suche. */
export function trackBoard(img, H0, { maxW = 700 } = {}) {
  const small = shrink(img, maxW), k = small.k, raw = grayOf(small), pts = crossings(blur(raw, 1)), N = pts.length; let H = H0.map((v, i) => (i < 6 ? v / k : v)), nodes = [];
  for (const reach of [0.42, 0.25, 0.15, 0.15]) {
    nodes = []; const inv = inv3(H), at = new Map();
    for (let n = 0; n < N; n++) {
      const p = pts[n], [x, y] = apply(inv, p[0], p[1]), i = Math.round(x), j = Math.round(y), e = Math.hypot(x - i, y - j); if (i < 0 || j < 0 || i > 8 || j > 8 || e > reach) continue;
      const a = apply(H, i + 0.3, j), b = apply(H, i, j + 0.3), c = apply(H, i, j), ax = a[0] - c[0], ay = a[1] - c[1], bx = b[0] - c[0], by = b[1] - c[1], m = ax * bx * p[2] + (ax * by + ay * bx) * p[3] + ay * by * p[4], l = ax * ax * p[2] + 2 * ax * ay * p[3] + ay * ay * p[4], o = bx * bx * p[2] + 2 * bx * by * p[3] + by * by * p[4];
      if (Math.abs(l) > 0.9 * Math.abs(m) || Math.abs(o) > 0.9 * Math.abs(m)) continue; const s = Math.sign(m) * ((i + j) & 1 ? -1 : 1), key = i * 16 + j, q = at.get(key); if (!q || q.e > e) at.set(key, { i, j, X: p[0], Z: p[1], e, s });
    }
    const all = [...at.values()], plus = all.filter((n) => n.s > 0), minus = all.filter((n) => n.s < 0); nodes = plus.length > minus.length ? plus : minus; if (nodes.length < 14) return null;
    const M = fitLattice(nodes.map((n, q) => ({ i: n.i, j: n.j, k: q })), nodes, true); if (!M) return null; H = M;
  }
  const is = nodes.map((n) => n.i), js = nodes.map((n) => n.j); if (Math.max(...is) - Math.min(...is) < 4 || Math.max(...js) - Math.min(...js) < 3) return null;
  const F = H.map((v, i) => (i < 6 ? v * k : v)); return { H: F, corners: hToCorners(F), points: nodes.map((n) => [n.X * k, n.Z * k]), score: gridScore(blur(raw, 1), H) };
}

/**
 * Sucht das Brett. Liefert { nodes, H, windows } oder null. windows: mögliche Lagen des 8x8-Felds, beste zuerst,
 * je { H (Pixel des übergebenen Bildes, a1 dunkel), score }. Welche Seite Weiß gehört, entscheidet erst die Figurenstellung.
 */
export function findBoard(img, cam, view, { maxW = 700, G = null } = {}) {
  const small = shrink(img, maxW), w = small.width, h = small.height, raw = grayOf(small), g = blur(raw, 1);
  const toImg = G ? mul3([1 / small.k, 0, 0, 0, 1 / small.k, 0, 0, 0, 1], G) : groundH(cam, view, w, h), toGround = inv3(toImg);
  const pts = [];
  for (const [x, y, xx, xy, yy, r] of crossings(g)) {
    const q = toGround[6] * x + toGround[7] * y + toGround[8], X = (toGround[0] * x + toGround[1] * y + toGround[2]) / q, Z = (toGround[3] * x + toGround[4] * y + toGround[5]) / q;
    if (toImg[6] * X + toImg[7] * Z + toImg[8] <= 0 || Math.hypot(X, Z) > 4) continue; // über dem Horizont oder zu weit weg
    // Ableitungen auf die Ebene umrechnen: Entlang der Feldkanten ist dort nichts gekrümmt, über Eck wechselt das Vorzeichen
    const s = toImg[6] * X + toImg[7] * Z + toImg[8], a = (toImg[0] - x * toImg[6]) / s, b = (toImg[1] - x * toImg[7]) / s, c = (toImg[3] - y * toImg[6]) / s, d = (toImg[4] - y * toImg[7]) / s;
    pts.push({ x, y, X, Z, xx: a * a * xx + 2 * a * c * xy + c * c * yy, xz: a * b * xx + (a * d + b * c) * xy + c * d * yy, zz: b * b * xx + 2 * b * d * xy + d * d * yy, r });
  }
  const N = pts.length; if (N < 9) return null;
  // Vorzeichen des Kreuzes, wenn das Raster entlang (a, b) liegt; 0 = Richtung passt nicht
  const sign = (p, a, b) => { const m = p.xx * a * b + p.xz * (b * b - a * a) - p.zz * a * b, l = p.xx * a * a + 2 * p.xz * a * b + p.zz * b * b, n = p.xx * b * b - 2 * p.xz * a * b + p.zz * a * a; return Math.abs(l) < 0.75 * Math.abs(m) && Math.abs(n) < 0.75 * Math.abs(m) ? Math.sign(m) : 0; };
  const hyps = [];
  for (let i = 0; i < Math.min(N, 260); i++) {
    const p = pts[i], near = []; for (let k = 0; k < N; k++) if (k !== i) { const q = pts[k], L = Math.hypot(q.X - p.X, q.Z - p.Z); if (L > 0.02 && L < 0.4) near.push([L, k]); }
    near.sort((a, b) => a[0] - b[0]);
    for (const [L, k] of near.slice(0, 9)) {
      const a = pts[k].X - p.X, b = pts[k].Z - p.Z, s0 = sign(p, a, b); if (!s0 || sign(pts[k], a, b) !== -s0) continue;
      const LL = L * L, hit = new Map();
      for (const [M, n] of near) { if (M > 3.6 * L) break; const q = pts[n], u = ((q.X - p.X) * a + (q.Z - p.Z) * b) / LL, v = ((q.X - p.X) * b - (q.Z - p.Z) * a) / LL, ri = Math.round(u), rj = Math.round(v), e = Math.hypot(u - ri, v - rj); if (e < 0.1 + 0.03 * Math.hypot(ri, rj) && (ri || rj) && sign(q, a, b) === ((ri + rj) & 1 ? -s0 : s0)) { const key = ri * 32 + rj; if (!hit.has(key) || hit.get(key).e > e) hit.set(key, { i: ri, j: rj, k: n, e }); } }
      if (hit.size >= 4) hyps.push({ n: hit.size, nodes: [{ i: 0, j: 0, k: i }, ...hit.values()], a, b, s0 });
    }
  }
  hyps.sort((a, b) => b.n - a.n); let best = null; const used = new Map(); let grown = 0;
  for (const hy of hyps) {
    if (grown >= 14) break; if ((used.get(hy.nodes[0].k) || 0) >= 2) continue; used.set(hy.nodes[0].k, (used.get(hy.nodes[0].k) || 0) + 1); grown++;
    // Vom sicheren Kern nach außen wachsen
    let nodes = hy.nodes, L = null;
    for (let round = 0; round < 9; round++) {
      const M = fitLattice(nodes, pts, nodes.length >= 14); if (!M) break; L = M; const Li = inv3(M), at = new Map(), have = new Set(nodes.map((n) => n.i * 64 + n.j));
      const close = (i, j) => { for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) if (have.has((i + x) * 64 + j + y)) return true; return false; };
      for (let k = 0; k < N; k++) {
        const p = pts[k], [u, v] = apply(Li, p.X, p.Z), i = Math.round(u), j = Math.round(v), e = Math.hypot(u - i, v - j); if (Math.abs(i) > 9 || Math.abs(j) > 9 || e > (round < 3 ? 0.22 : 0.15) || !close(i, j)) continue;
        if (sign(p, hy.a, hy.b) !== ((i + j) & 1 ? -hy.s0 : hy.s0)) continue; const key = i * 64 + j; if (!at.has(key) || at.get(key).e > e) at.set(key, { i, j, k, e });
      }
      const next = [...at.values()]; if (next.length < 6) { nodes = next; break; } const same = next.length === nodes.length && round > 3; nodes = next; if (same) break;
    }
    if (nodes.length >= 9 && (!best || nodes.length > best.nodes.length)) { const M = fitLattice(nodes, pts, nodes.length >= 14); if (M) best = { nodes, L: M }; if (nodes.length >= 40) break; }
  }
  if (!best) return null;
  // Welches 8x8-Fenster des Rasters ist das Brett? Innen muss das Muster stimmen, außen aufhören.
  const H0 = mul3(toImg, best.L), is = best.nodes.map((n) => n.i), js = best.nodes.map((n) => n.j), i0 = Math.min(...is), i1 = Math.max(...is), j0 = Math.min(...js), j1 = Math.max(...js), soft = blur(raw, 1), wins = [];
  for (let i = i1 - 8; i <= i0; i++) for (let j = j1 - 8; j <= j0; j++) {
    let b = null; for (const k of [0, 1]) { const c = [[0, 0], [8, 0], [8, 8], [0, 8]].map((_, n, o) => { const [x, y] = o[(n + k) & 3]; return apply(H0, i + x, j + y); }), H = cornersToH(c); if (!H) continue; const s = gridScore(soft, H, undefined, undefined, 1); if (!b || s > b.score) b = { H, score: s }; }
    if (b) wins.push({ ...b, i, j });
  }
  if (!wins.length) return null; wins.sort((a, b) => b.score - a.score);
  const k = small.k, full = (H) => H.map((v, i) => (i < 6 ? v * k : v));
  return { n: best.nodes.length, crossings: N, points: best.nodes.map((n) => [pts[n.k].x * k, pts[n.k].y * k]), windows: wins.slice(0, 6).map((x) => ({ H: full(x.H), corners: hToCorners(full(x.H)), score: x.score })) };
}
