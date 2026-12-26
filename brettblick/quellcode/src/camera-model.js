// Wo landet ein Punkt im Raum im Kamerabild? Der Quest-Browser verrät weder Brennweite noch Lage der Kamera
// im Headset. Wir starten mit groben Werten und stellen sie am erkannten Schachbrett selbst nach.
//
// Alle Punkte sind im Koordinatensystem des Kopfes angegeben: x rechts, y oben, -z nach vorn, in Metern.
import { cornersToH, hToCorners, refineBoard, refineAround, gridQuality, shrink } from './vision.js';

// Startwerte (ungefähr). f relativ zur Bildbreite, Winkel in Radiant.
export const DEFAULT_CAM = { f: 0.68, yaw: 0, pitch: -0.19, roll: 0, tx: -0.032, ty: -0.017, tz: -0.06 };
const KEYS = ['f', 'yaw', 'pitch', 'roll', 'tx', 'ty', 'tz'];
const SIGMA = { f: 0.12, yaw: 0.06, pitch: 0.1, roll: 0.03, tx: 0.012, ty: 0.012, tz: 0.012 };

export function projectHead(cam, p, w, h) {
  let x = p[0] - cam.tx, y = p[1] - cam.ty, z = p[2] - cam.tz, t;
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch), cr = Math.cos(cam.roll), sr = Math.sin(cam.roll);
  t = cy * x - sy * z; z = sy * x + cy * z; x = t;       // Ry^-1
  t = cp * y + sp * z; z = -sp * y + cp * z; y = t;      // Rx^-1
  t = cr * x + sr * y; y = -sr * x + cr * y; x = t;      // Rz^-1
  if (z > -0.05) return null;
  return [w / 2 + cam.f * w * x / -z, h / 2 - cam.f * w * y / -z];
}
export function predictH(cam, corners, w, h) {
  const c = corners.map((p) => projectHead(cam, p, w, h));
  return c.every(Boolean) ? cornersToH(c) : null;
}

/** Passt die Kamerawerte an gemessene Brettecken an. obs: [{ corners (Kopf, m), px (Pixel), w, h }] */
export function fitCamera(obs, start = DEFAULT_CAM) {
  const prior = { ...start }, cam = { ...start };
  const residuals = (c) => {
    const r = KEYS.map((k) => (c[k] - prior[k]) / SIGMA[k]);
    for (const o of obs) {
      const sq = Math.hypot(o.px[0][0] - o.px[1][0], o.px[0][1] - o.px[1][1]) / 8;
      o.corners.forEach((p, i) => { const q = projectHead(c, p, o.w, o.h) || [1e4, 1e4]; r.push((q[0] - o.px[i][0]) / sq / 0.05, (q[1] - o.px[i][1]) / sq / 0.05); });
    }
    return r;
  };
  let r = residuals(cam), err = r.reduce((a, v) => a + v * v, 0), lam = 1e-2;
  for (let it = 0; it < 40; it++) {
    const J = KEYS.map((k) => { const e = 1e-4, c2 = { ...cam, [k]: cam[k] + e }, r2 = residuals(c2); return r2.map((v, i) => (v - r[i]) / e); });
    const n = KEYS.length, A = [], b = [];
    for (let i = 0; i < n; i++) { A.push([]); for (let j = 0; j < n; j++) A[i].push(dot(J[i], J[j])); b.push(-dot(J[i], r)); }
    let done = false;
    for (let t = 0; t < 8; t++) {
      const M = A.map((row, i) => row.map((v, j) => (i === j ? v * (1 + lam) : v))), d = gauss(M, b.slice());
      const c2 = { ...cam }; KEYS.forEach((k, i) => { c2[k] += d[i]; });
      const r2 = residuals(c2), e2 = r2.reduce((a, v) => a + v * v, 0);
      if (e2 < err) { done = err - e2 < 1e-6 * err; Object.assign(cam, c2); r = r2; err = e2; lam = Math.max(1e-7, lam / 5); break; }
      lam *= 5; if (t === 7) done = true;
    }
    if (done) break;
  }
  return cam;
}
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
function gauss(A, b) {
  const n = b.length;
  for (let i = 0; i < n; i++) for (let r = i + 1; r < n; r++) { const f = A[r][i] / A[i][i]; for (let c = i; c < n; c++) A[r][c] -= f * A[i][c]; b[r] -= f * b[i]; }
  const x = new Array(n);
  for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c]; x[i] = s / A[i][i]; }
  return x;
}

/**
 * Findet das Brett im Bild. wide = Kamera noch unbekannt: großer Suchbereich für Blickwinkel und Brennweite.
 * Liefert { H, score } in Pixeln des übergebenen Bildes oder null.
 */
export function locateBoard(img, corners, cam, wide, pos) {
  const small = shrink(img, 700), k = small.k, w = small.width, h = small.height;
  const starts = [];
  if (!wide) { const H = predictH(cam, corners, w, h); if (H) starts.push([0, H]); }
  else {
    const q = gridQuality(small, predictH(cam, corners, w, h));
    for (const tx of [cam.tx, -cam.tx]) for (let f = 0.5; f < 0.96; f *= 1.07) for (let p = -0.38; p <= 0.08; p += 0.014) for (let y = -0.13; y <= 0.131; y += 0.014) {
      const c = { ...cam, tx, f, pitch: p, yaw: y }, H = predictH(c, corners, w, h);
      if (H) starts.push([q(H) - 4 * Math.abs(Math.log(f / cam.f)), H]);
    }
    starts.sort((a, b) => b[0] - a[0]);
  }
  const picked = [];
  for (const s of starts) {
    if (picked.length >= (wide ? 6 : 1)) break;
    const c = hToCorners(s[1]), sq = Math.hypot(c[0][0] - c[1][0], c[0][1] - c[1][1]) / 8;
    if (picked.every((p) => Math.max(...hToCorners(p).map((v, i) => Math.hypot(v[0] - c[i][0], v[1] - c[i][1]))) > 0.5 * sq)) picked.push(s[1]);
  }
  let best = null;
  for (const H of picked) { const r = refineBoard(small, H, wide ? 0.4 : 0.8); if (!best || r.score > best.score) best = r; }
  if (!best) return null;
  if (pos) best = refineAround(small, best.H, pos, wide ? null : cam.f * w);
  // zurück auf volle Auflösung
  const H = best.H.map((v, i) => (i < 6 ? v * k : v));
  return { H, score: best.score, corners: hToCorners(H) };
}
