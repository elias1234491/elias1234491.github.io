// Wo landet ein Punkt im Raum im Kamerabild? Der Quest-Browser verrät weder Brennweite noch Lage der Kamera
// im Headset. Wir starten mit groben Werten und stellen sie am erkannten Schachbrett selbst nach.
//
// Alle Punkte sind im Koordinatensystem des Kopfes angegeben: x rechts, y oben, -z nach vorn, in Metern.
import { cornersToH, hToCorners, refineBoard, refineAround, gridQuality, shrink, apply } from './vision.js';
import { groundH, inv3 } from './find-board.js';

// Startwerte (ungefähr). f relativ zur Bildbreite, Winkel in Radiant.
// Quest 3S laut Messungen anderer: 73° Bildwinkel, Linse 3 cm neben, 1,3 cm unter und 7,5 cm vor der Kopfmitte, 6° nach unten geneigt.
export const FLOOR = [0.2, 0.25];
export const DEFAULT_CAM = { f: 0.675, yaw: 0, pitch: -0.13, roll: 0, tx: -0.032, ty: -0.015, tz: -0.068, lag: 0 };
const CAM_KEYS = ['f', 'yaw', 'pitch', 'roll', 'tx', 'ty', 'tz', 'lag'];
const CAM_SIGMA = { f: 0.06, yaw: 0.04, pitch: 0.07, roll: 0.025, tx: 0.01, ty: 0.01, tz: 0.014, lag: 0.15 };
// Wie weit das echte Brett vom gezogenen Viereck abweichen darf: Lage (m), Drehung (rad), Größe (Anteil)
const BOARD = ['dx', 'dy', 'dz', 'turn', 'size'], BSIGMA = { dx: 0.008, dy: 0.006, dz: 0.008, turn: 0.022, size: 0.022 };
// Selbst gefundenes Brett: Lage und Größe sind anfangs nur grob bekannt
export const FREE = { dx: 0.4, dy: 0.4, dz: 0.4, turn: 0.4, size: 0.25 };
export const NO_SHIFT = { dx: 0, dy: 0, dz: 0, turn: 0, size: 0 };

/** Ecken im Brettsystem (Mitte = Ursprung) nach der Korrektur. */
export const shiftOne = ([x, y, z], s) => { const k = Math.exp(s.size), c = Math.cos(s.turn) * k, n = Math.sin(s.turn) * k; return [c * x + n * z + s.dx, y + s.dy, -n * x + c * z + s.dz]; };
export const shiftCorners = (ref, s) => ref.map((p) => shiftOne(p, s));
export const cellSize = (c) => (Math.hypot(c[0][0] - c[1][0], c[0][1] - c[1][1]) + Math.hypot(c[1][0] - c[2][0], c[1][1] - c[2][1]) + Math.hypot(c[2][0] - c[3][0], c[2][1] - c[3][1]) + Math.hypot(c[3][0] - c[0][0], c[3][1] - c[0][1])) / 32;
const toHead = (m, [x, y, z]) => [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
export const headCorners = (view, ref, s = NO_SHIFT) => shiftCorners(ref, s).map((p) => toHead(view, p));

/** Kopfhaltung im Moment der Aufnahme. lag = wie viele Sekunden die angenommene Verzögerung des Kamerabilds daneben liegt, dv = Änderung je Sekunde, dw = halbe Beschleunigung.
 * off = Verzögerung, die beim Aufnehmen schon eingerechnet war (Schätzung von da an, damit die Kurve nur kurz verlängert werden muss). */
export const viewAt = (o, c) => { const t = (c.lag || 0) - (o.off || 0); return o.dv && t ? o.view.map((v, i) => v + t * (o.dv[i] + t * (o.dw ? o.dw[i] : 0))) : o.view; };
/** Wie weit rutscht das Brett im Bild in 12 ms, in Feldern? So ungenau ist der Zeitpunkt eines Bildes: Bilder aus schneller Bewegung zählen weniger. */
function blur(o) {
  if (!o.dv) return 0; const c = DEFAULT_CAM, sq = cellSize(o.px), at = (t) => projectHead(c, toHead(viewAt(o, { lag: (o.off || 0) + t }), [0, 0, 0]), o.w, o.h), a = at(0), b = at(0.012);
  return a && b ? Math.min(0.5, Math.hypot(a[0] - b[0], a[1] - b[1]) / sq) : 0;
}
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

/**
 * Passt die Kamerawerte an gemessene Brettecken an. obs: [{ corners (Kopf, m), px (Pixel), w, h }]
 * Mit { view, ref } statt corners wird die Lage des echten Bretts mitbestimmt: Aus verschiedenen Blickwinkeln
 * lässt sich trennen, ob die Kamera anders sitzt oder das Viereck ungenau gezogen war.
 */
export function fitCamera(obs, start = DEFAULT_CAM, { tight = 1, loose = 1, fine = null, rough = false, warm = null } = {}) {
  const joint = !!obs[0]?.view, KEYS = joint ? [...CAM_KEYS, ...BOARD] : CAM_KEYS, SIGMA = {};
  for (const k of CAM_KEYS) SIGMA[k] = CAM_SIGMA[k] * tight; for (const k of BOARD) SIGMA[k] = typeof loose === 'object' ? loose[k] : BSIGMA[k] * loose;
  const prior = { ...NO_SHIFT, ...start }, cam = { ...prior, ...warm, ...fine?.from }, ec = fine?.common ?? 1, er = fine?.each ?? 1, seen = [];
  const residuals = (c, note = false) => {
    const r = KEYS.map((k) => (c[k] - prior[k]) / SIGMA[k]);
    for (const o of obs) {
      if (joint && o.pts) {
        // Viele Kreuzungspunkte: Ihre Lage zueinander ist sehr genau, die gemeinsame Verschiebung hängt an der Kopfhaltung im Moment der Aufnahme
        const sq = cellSize(o.px), s = o.cell, V = viewAt(o, c), n = o.pts.length, e = new Float64Array(2 * n); let mu = 0, mv = 0;
        for (let i = 0; i < n; i++) { const [x, y, u, v] = o.pts[i], q = projectHead(c, toHead(V, shiftOne([(x - 4) * s, 0, (4 - y) * s], c)), o.w, o.h) || [1e4, 1e4]; mu += e[2 * i] = (q[0] - u) / sq; mv += e[2 * i + 1] = (q[1] - v) / sq; }
        mu /= n; mv /= n; const bad = fine?.bad.get(o) ?? 1, free = (o.free ??= Math.hypot(0.03, blur(o))) * ec * bad; r.push(mu / free, mv / free); const k = 1 / (0.018 * er * bad * Math.sqrt(Math.max(1, n / 12))); if (note) { let q = 0; for (let i = 0; i < n; i++) q += (e[2 * i] - mu) ** 2 + (e[2 * i + 1] - mv) ** 2; seen.push([Math.hypot(mu, mv) / free, Math.sqrt(q / 2 / n) / 0.018, o]); } for (let i = 0; i < n; i++) r.push((e[2 * i] - mu) * k, (e[2 * i + 1] - mv) * k); continue;
      }
      const sq = Math.hypot(o.px[0][0] - o.px[1][0], o.px[0][1] - o.px[1][1]) / 8;
      (joint ? headCorners(viewAt(o, c), o.ref, c) : o.corners).forEach((p, i) => { const q = projectHead(c, p, o.w, o.h) || [1e4, 1e4]; r.push((q[0] - o.px[i][0]) / sq / 0.06, (q[1] - o.px[i][1]) / sq / 0.06); });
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
  // Die Bilder sind meist viel genauer als vorsichtshalber angenommen. Wie genau, zeigt ihre eigene Streuung: damit ein zweites Mal rechnen.
  // Sonst ziehen die Standardwerte der Kamera das Ergebnis zu sich, und das Brett wird jedes Mal ein paar Prozent zu klein.
  if (rough) { Object.defineProperty(cam, 'cost', { value: err, enumerable: false }); return cam; }
  if (joint && !fine && obs.length >= 8) {
    residuals(cam, true); if (seen.length >= 8) { const med = (k) => seen.map((x) => x[k]).sort((a, b) => a - b)[seen.length >> 1]; const m0 = med(0) + 0.1, m1 = med(1) + 0.1, bad = new Map(seen.map(([a, b, o]) => { const x = Math.max(a / m0, b / m1); return [o, x > 3 ? (x / 3) ** 2 : 1]; })); return fitCamera(obs, start, { tight, loose, fine: { from: cam, bad, common: Math.min(1.5, Math.max(FLOOR[0], med(0) / 1.18)), each: Math.min(1.5, Math.max(FLOOR[1], med(1))) } }); }
  }
  // Wie genau ist die Lage? Aus der Krümmung der Fehlerfunktion: Wie weit können die Brettecken aus Sicht des Auges daneben liegen?
  // sd = 1 heißt: gerade genau genug. Vorsichtig gerechnet, in der Simulation sind es dann 2 mm fürs Auge.
  // Den Kopf im Kreis zu bewegen erreicht das nach gut 20 Bildern. Nur zur Seite neigen lässt Größe und Brennweite offen (10 mm).
  let sd = 0; if (joint) {
    const J = KEYS.map((k) => { const e = 1e-4, r2 = residuals({ ...cam, [k]: cam[k] + e }); return r2.map((v, i) => (v - r[i]) / e); }), A = J.map((a) => J.map((b) => dot(a, b))), at = BOARD.map((k) => KEYS.indexOf(k)), C = BOARD.map((k) => { const c = gauss(A.map((a) => a.slice()), KEYS.map((q) => (q === k ? 1 : 0))); return at.map((i) => c[i]); });
    const o = obs.at(-1), eye = [0, 1, 2].map((i) => -(o.view[i * 4] * o.view[12] + o.view[i * 4 + 1] * o.view[13] + o.view[i * 4 + 2] * o.view[14])); let most = 0;
    for (const p of o.ref) {
      const q = shiftOne(p, cam), v = [0, 1, 2].map((i) => q[i] - eye[i]), l = Math.hypot(...v), D = BOARD.map((k) => { const b = shiftOne(p, { ...cam, [k]: cam[k] + 1e-3 }), d = [0, 1, 2].map((i) => (b[i] - q[i]) * 1e3), a = dot(d, v) / l / l; return d.map((x, i) => x - a * v[i]); });
      let e = 0; for (let i = 0; i < 5; i++) for (let k = 0; k < 5; k++) e += C[i][k] * dot(D[i], D[k]); most = Math.max(most, e);
    }
    sd = Math.max(Math.sqrt(most) / 0.007, Math.sqrt(Math.max(0, C[4][4])) / 0.08);
  }
  Object.defineProperty(cam, 'cost', { value: err, enumerable: false }); Object.defineProperty(cam, 'sd', { value: sd, enumerable: false }); return cam;
}
/** Kreuzungen, die viel weiter danebenliegen als üblich, sind keine: Dort steht eine Figur davor. Sie zählen beim Rechnen nicht mit. */
export function sift(obs, cam, lim = 3) {
  const per = obs.map((o) => { if (!o.pts || !o.view) return null; const V = viewAt(o, cam), e = o.pts.map(([x, y, u, v]) => { const q = projectHead(cam, toHead(V, shiftOne([(x - 4) * o.cell, 0, (4 - y) * o.cell], cam)), o.w, o.h) || [1e4, 1e4]; return [q[0] - u, q[1] - v]; }), a = e.reduce((s, q) => s + q[0], 0) / e.length, b = e.reduce((s, q) => s + q[1], 0) / e.length; return e.map((q) => Math.hypot(q[0] - a, q[1] - b)); });
  const all = per.flatMap((e) => e || []).sort((a, b) => a - b), most = lim * (all[all.length >> 1] || 0); if (!most) return obs;
  return obs.map((o, i) => { if (!per[i]) return o; const pts = o.pts.filter((_, j) => per[i][j] < most); return pts.length === o.pts.length ? o : pts.length >= 6 ? { ...o, pts } : null; }).filter(Boolean);
}
/** Linke oder rechte Kamera? Der Browser sagt es nicht verlässlich, also beide Möglichkeiten rechnen und die passendere nehmen. */
export function fitBoth(obs, freedom = {}, from = DEFAULT_CAM) {
  const r = { ...freedom, rough: true }, a = fitCamera(obs, from, r), b = fitCamera(obs, { ...from, tx: -from.tx }, r); return fitCamera(obs, a.cost <= b.cost ? from : { ...from, tx: -from.tx }, { ...freedom, warm: a.cost <= b.cost ? a : b });
}
/**
 * Wo im Raum liegt ein Brett, dessen Ecken im Bild bekannt sind? Waagrecht, sonst frei. Aus einem Bild allein ist nicht zu sagen, ob es
 * klein und nah oder groß und fern ist: Ohne bekannte Feldgröße gilt der Mittelwert aus üblicher Feldgröße und üblicher Kopfhöhe.
 * table: Höhe der Brettfläche, falls bekannt. Liefert { m: Matrix Brett -> System von view, cell: Feldbreite in m }.
 */
export function layBoard(px, view, cam, w, h, cell = 0, floor = false, table = null) {
  const G = inv3(groundH(cam, view, w, h)), c = px.map((p) => apply(G, p[0], p[1])), side = (Math.hypot(c[0][0] - c[1][0], c[0][1] - c[1][1]) + Math.hypot(c[2][0] - c[3][0], c[2][1] - c[3][1])) / 2, r = side / 8;
  if (!(r > 0.01 && r < 0.6)) return null; let up = cell ? cell / r : Math.sqrt(0.047 / r * 0.5), sure = 0.25;
  // Kamerastandort im System von view: Kopf + Versatz der Linse
  const at = [0, 1, 2].map((i) => view[i * 4] * (cam.tx - view[12]) + view[i * 4 + 1] * (cam.ty - view[13]) + view[i * 4 + 2] * (cam.tz - view[14]));
  // Dasselbe Brett auf demselben Tisch: Die Höhe ist schon genau bekannt und muss nicht aus einem Bild geschätzt werden
  let flat = false; if (cell && table !== null) { const u = at[1] - table; if (u > 0.1 && Math.abs(r * u / cell - 1) < 0.1) { up = u; flat = true; } }
  if (!cell && floor) {
    // Höhe über dem Boden ist bekannt: Tisch, Couchtisch oder Boden? Es zählt, wobei eine übliche Feldgröße herauskommt.
    let best = null; for (const [y, sy, w0] of [[0.765, 0.04, 0], [0.46, 0.06, 1.5], [0.02, 0.03, 1.5]]) { const u = at[1] - y; if (u < 0.15) continue; const cost = w0 + ((Math.log(r * u / 0.049)) / 0.22) ** 2; if (!best || cost < best[0]) best = [cost, u, sy / u]; }
    if (best && best[0] < 5) { up = best[1]; sure = Math.max(0.06, best[2] * 1.3); }
  }
  const s = r * up, x = (c[0][0] + c[1][0] + c[2][0] + c[3][0]) / 4, z = (c[0][1] + c[1][1] + c[2][1] + c[3][1]) / 4, a = Math.atan2(-(c[1][1] - c[0][1] + c[2][1] - c[3][1]), c[1][0] - c[0][0] + c[2][0] - c[3][0]), co = Math.cos(a), si = Math.sin(a);
  return { m: [co, 0, -si, 0, 0, 1, 0, 0, si, 0, co, 0, at[0] + x * up, at[1] - up, at[2] + z * up, 1], cell: s, sure, flat };
}
/**
 * Wie unwahrscheinlich ist diese Kamera? Die Linse sitzt fest im Headset, ein paar Zentimeter vor der Kopfmitte. Kommt beim Einmessen etwas ganz
 * anderes heraus, stimmt auch die Entfernung zum Brett nicht. Über 3 ist die Lage nicht zu gebrauchen.
 */
export function oddness(c) { return Math.max(...['f', 'yaw', 'pitch', 'roll', 'ty', 'tz'].map((k) => Math.abs(c[k] - DEFAULT_CAM[k]) / CAM_SIGMA[k]), Math.abs(Math.abs(c.tx) - Math.abs(DEFAULT_CAM.tx)) / CAM_SIGMA.tx); }
export const refOf = (s) => [[-4 * s, 0, 4 * s], [4 * s, 0, 4 * s], [4 * s, 0, -4 * s], [-4 * s, 0, -4 * s]];
/** Größte Abweichung einer Beobachtung vom Modell, in Feldern. */
export function misfit(cam, o) {
  const sq = Math.hypot(o.px[0][0] - o.px[1][0], o.px[0][1] - o.px[1][1]) / 8;
  return Math.max(...headCorners(viewAt(o, cam), o.ref, cam).map((p, i) => { const q = projectHead(cam, p, o.w, o.h); return q ? Math.hypot(q[0] - o.px[i][0], q[1] - o.px[i][1]) / sq : 9; }));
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
 * goal = Gitterwert der letzten guten Bilder: Reicht eine schnelle Suche rund um die erwartete Stelle, bleibt es dabei.
 */
export function locateBoard(img, corners, cam, wide, pos, goal = 0, from = null) {
  const small = shrink(img, 700), k = small.k, w = small.width, h = small.height;
  const full = (b) => { const H = b.H.map((v, i) => (i < 6 ? v * k : v)); return { H, score: b.score, corners: hToCorners(H) }; };
  // Ecken sind schon ungefähr bekannt (aus findBoard): nur noch genau einrasten
  if (wide === 'from') { const H = from.map((v, i) => (i < 6 ? v / k : v)), a = refineBoard(small, H, 0.2, true); return full(pos ? refineAround(small, a.H, pos, cam.f * w) : a); }
  if (wide === 'near') return full(refineAround(small, from.map((v, i) => (i < 6 ? v / k : v)), pos, cam.f * w));
  if (wide === 'quick') { const H = predictH(cam, corners, w, h); return H ? full(refineAround(small, refineBoard(small, H, 0.5, true).H, pos, cam.f * w)) : null; }
  if (!wide && goal && pos) { const H = predictH(cam, corners, w, h); if (H) { const r = refineAround(small, refineBoard(small, H, 0.5, true).H, pos, cam.f * w); if (r.score > goal * 0.82) return full(r); } }
  if (wide === 'narrow') {
    // Erst nur Werte probieren, die echte Quest-Kameras haben: zehnmal schneller. Nur wenn das nichts findet, breit suchen.
    const r = locateBoard(img, corners, { ...cam, range: [0.6, 0.76, -0.26, 0.02, 0.071] }, true, pos); if (r && r.score > 14) return r;
    return locateBoard(img, corners, cam, true, pos);
  }
  const [f0, f1, p0, p1, y1] = cam.range || [0.5, 0.96, -0.36, 0.1, 0.131], most = cam.range ? 3 : 6;
  const starts = [];
  if (!wide) { const H = predictH(cam, corners, w, h); if (H) starts.push([0, H]); }
  else {
    const q = gridQuality(small, predictH(cam, corners, w, h));
    for (const tx of [cam.tx, -cam.tx]) for (let f = f0; f < f1; f *= 1.07) for (let p = p0; p <= p1; p += 0.014) for (let y = 0.001 - y1; y <= y1; y += 0.014) {
      const c = { ...cam, tx, f, pitch: p, yaw: y }, H = predictH(c, corners, w, h);
      if (H) starts.push([q(H) - 4 * Math.abs(Math.log(f / cam.f)), H]);
    }
    starts.sort((a, b) => b[0] - a[0]);
  }
  const picked = [];
  for (const s of starts) {
    if (picked.length >= (wide ? most : 1)) break;
    const c = hToCorners(s[1]), sq = Math.hypot(c[0][0] - c[1][0], c[0][1] - c[1][1]) / 8;
    if (picked.every((p) => Math.max(...hToCorners(p).map((v, i) => Math.hypot(v[0] - c[i][0], v[1] - c[i][1]))) > 0.5 * sq)) picked.push(s[1]);
  }
  let best = null;
  for (const H of picked) { const r = refineBoard(small, H, wide ? 0.4 : 0.8); if (!best || r.score > best.score) best = r; }
  if (!best) return null;
  if (pos) best = refineAround(small, best.H, pos, wide ? null : cam.f * w);
  return full(best); // zurück auf volle Auflösung
}
