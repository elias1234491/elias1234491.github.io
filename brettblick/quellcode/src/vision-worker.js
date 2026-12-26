// Läuft neben der Darstellung her, damit im Headset nichts ruckelt.
import { View, ColorModel, apply, cornersToH, hToCorners, homography, BOARD_CORNERS, setSign, getSign } from './vision.js';
import { explain, posOf, checkSetup, Chess } from './tracker.js';
import { readBoard } from './reader.js';
import { findBoard, trackBoard } from './find-board.js';
import { loadNet } from './net.js';
import { NET } from './eye-data.js';
import { Belief, Eye } from './belief.js';
import { oddness, locateBoard, fitCamera, fitBoth, headCorners, misfit, layBoard, sift, refOf, projectHead, shiftOne, viewAt, cellSize as cellPx, DEFAULT_CAM, NO_SHIFT, FREE } from './camera-model.js';

const FIRST = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
let known = null, knownCell = 0; // Kamera und Feldgröße aus einer früheren Sitzung
let probe = null, cam = null, start = DEFAULT_CAM, freedom = {}, obs = [], model = new ColorModel(), view = null, img = null, H = null, shot = null, refQuality = 1, goal = 0;
const MOST = 28, MORE = 72; let fresh = 0, slip = null, limit = 0.8, drift = 0, turnTry = 0, early = {}, late = {}, tries = { fen: '', list: [] };
// Was der Deuter braucht (reader.js)
const book = { get model() { return model; }, get ref() { return refQuality; }, last: null };
let seek = null, cell = 0, lock = null, away = [], fast = 0, shaky = false; // fast: übliche Punktzahl der schnellen Verfolgung

// Das Figuren-Netz. Bis es geladen ist (oder wenn es nicht läuft), arbeitet alles andere ohne es weiter.
let eye = null; const belief = new Belief(), ALL = Array.from({ length: 64 }, (_, i) => i); loadNet(NET).then((n) => { eye = new Eye(n, belief); }, (e) => console.warn('Netz: ' + e.message));

// Ein paar Kamerabilder zum Fehlersuchen. Sie bleiben im Speicher des Headsets, bis der Mensch sie auf der Seite selbst sichert.
let roll = [], rollAt = 0; const ROLL = 26;
function snap(fen, text, must = false) {
  const now = performance.now(); if (!sheet || (!must && now - rollAt < 6000)) return; rollAt = now; const e = { t: Math.round(now / 1000), fen, text, must, px: H && hToCorners(H).map((p) => p.map(Math.round)), blob: null };
  sheet.canvas.convertToBlob({ type: 'image/jpeg', quality: 0.86 }).then((b) => { e.blob = b; }, () => {}); roll.push(e);
  // Voll? Dann das Bild weglassen, das seinem Vorgänger zeitlich am nächsten liegt. So bleibt die ganze Partie vertreten.
  if (roll.length > ROLL) { let b = 1, gap = 1e9; for (let i = 1; i < roll.length - 1; i++) { const g = roll[i + 1].t - roll[i - 1].t + (roll[i].must ? 60 : 0); if (g < gap) { gap = g; b = i; } } roll.splice(b, 1); }
}

let sheet = null, large = null, raw = null;
// Alles hier rechnet mit 700 Punkten Breite. Das Bild gleich so klein zu holen spart Zeit und liest genauso gut.
function pixels(b) {
  const W = b.displayWidth || b.width, k = Math.min(1, 700 / W), w = Math.round(W * k), h = Math.round((b.displayHeight || b.height) * k); if (!sheet || sheet.canvas.width !== w || sheet.canvas.height !== h) sheet = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true, alpha: false }), sheet.imageSmoothingQuality = 'medium';
  sheet.drawImage(b, 0, 0, w, h); raw?.close(); raw = b; return sheet.getImageData(0, 0, w, h);
}
/** Dasselbe Kamerabild in voller Auflösung, samt passender Sicht aufs Brett: zum genauen Ansehen der Figuren. */
function detail(h) {
  if (!raw) return null; const W = raw.displayWidth || raw.width, k = Math.min(1, 1400 / W), w = Math.round(W * k), hh = Math.round((raw.displayHeight || raw.height) * k), z = w / img.width; if (z < 1.05) return { img, view: new View(img, h, { focal: cam.f * img.width, plain: true, cell: 6 }) };
  if (!large || large.canvas.width !== w || large.canvas.height !== hh) large = new OffscreenCanvas(w, hh).getContext('2d', { willReadFrequently: true, alpha: false }); large.drawImage(raw, 0, 0, w, hh);
  const pic = large.getImageData(0, 0, w, hh); return { img: pic, view: new View(pic, cornersToH(hToCorners(h).map(([x, y]) => [x * z, y * z])), { focal: cam.f * w, plain: true, cell: 6 }) };
}
const mul4 = (a, b) => { const o = new Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]; return o; };
const turned = (c, k) => [0, 1, 2, 3].map((i) => c[(i + k) & 3]);
/** Aufnahme zum Einmessen: Eckpunkte plus Kreuzungspunkte [x, y (Felder), u, v (Pixel)]. Gemessene Kreuzungen wenn vorhanden, sonst aus dem Gitter der Brettmitte. */
function sight(o, size, points = null) {
  const h = cornersToH(o.px), pts = [];
  if (points) { const inv = homography(o.px, BOARD_CORNERS); for (const [u, v] of points) { const [a, b] = apply(inv, u, v), x = Math.round(a), y = Math.round(b); if (x >= 0 && y >= 0 && x <= 8 && y <= 8) pts.push([x, y, u, v]); } }
  else for (let x = 1; x < 8; x++) for (let y = 2; y < 7; y++) { const [u, v] = apply(h, x, y); if (u > 0 && v > 0 && u < o.w && v < o.h) pts.push([x, y, u, v]); }
  // Am Brettrand kreuzen sich keine Linien. Was dort wie eine Kreuzung aussieht, ist eine Figur oder ein Schatten und zieht das Gitter schief.
  const inner = pts.filter(([x, y]) => x > 0 && y > 0 && x < 8 && y < 8); return { ...o, cell: size, pts: inner.length >= 9 ? inner : pts.length >= 9 ? pts : null };
}
/** Zwölf weit verteilte Punkte sagen fast so viel wie alle, rechnen aber viermal so schnell. So haben viel mehr Bilder Platz. */
function thin(o, n = 12) {
  if (!o.pts || o.pts.length <= n) return { ...o, slim: true }; const out = []; let c = o.pts.reduce((b, p) => (Math.hypot(p[0] - 4, p[1] - 4) > Math.hypot(b[0] - 4, b[1] - 4) ? p : b));
  while (out.length < n) { out.push(c); let b = null; for (const p of o.pts) { const d = Math.min(...out.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1]))); if (!b || d > b.d) b = { p, d }; } c = b.p; } return { ...o, pts: out, slim: true };
}
const apart = (a, b) => Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1]))) / cellPx(b);
const project = (c, o) => { const q = headCorners(viewAt(o, c), o.ref, c).map((p) => projectHead(c, p, o.w, o.h)); return q.every(Boolean) ? q : null; };
const keepSd = (c, sd) => Object.defineProperty(c, 'sd', { value: sd, enumerable: false });
/**
 * Was angezeigt wird, rastet ein: Jede Messung wackelt um ein, zwei Millimeter, und ein Rahmen, der dem folgt, scheint zu rutschen.
 * Neu gesetzt wird nur, wenn die Messung deutlich sicherer geworden ist oder mehrere Bilder hintereinander dieselbe Abweichung zeigen.
 */
function settle(sure = false) {
  const now = { dx: cam.dx, dy: cam.dy, dz: cam.dz, turn: cam.turn, size: cam.size }, sd = cam.sd || 0; if (!lock || sure) { lock = { ...now, sd, n: 0 }; return now; }
  const ref = refOf(cell || 0.05), a = ref.map((p) => shiftOne(p, lock)), b = ref.map((p) => shiftOne(p, now)), d = Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1], p[2] - b[i][2])));
  // Sitzt das Raster schon genau, bleibt es liegen: nur eine klare, dauerhafte Abweichung darf es noch bewegen
  const firm = lock.sd < 1.3 && obs.length >= 12; lock.n = d > (firm ? 0.006 : 0.004) ? lock.n + 1 : 0; if ((sd < lock.sd * 0.8 && d > (firm ? 0.003 : 0.002)) || lock.n >= (firm ? 8 : 4)) lock = { ...now, sd, n: 0 };
  return { dx: lock.dx, dy: lock.dy, dz: lock.dz, turn: lock.turn, size: lock.size };
}
/** Nach dem Verschieben bleibt die Kamera, wie sie ausgemessen ist. War sie noch ungenau, darf sie sich weiter verbessern, sonst bliebe der Fehler für immer. */
const regrip = (flat) => { const sd = cam.sd ?? 2; return { tight: sd < 0.5 ? 0.1 : sd < 0.9 ? 0.25 : 0.5, loose: { dx: 0.03, dy: flat ? 0.002 : 0.02, dz: 0.03, turn: 0.08, size: sd < 0.9 ? 0.004 : 0.02 } }; };
/** Beim Spielen weiter dazulernen: Jedes klare Bild zählt, bis die Lage wirklich genau ist. Danach nur noch neue Blickwinkel. */
function gain(o, near, urgent = false) {
  if (!(obs.length < 12 || near > 0.05 || urgent || ((cam.sd ?? 2) > 0.33 && near > 0.003))) return false;
  if (obs.length >= MOST) { obs = obs.map((q) => (q.slim ? q : thin(q))); o = thin(o); } obs.push(o); while (obs.length > MORE) obs.splice(spare(), 1);
  if (urgent || obs.length <= 12 || ++fresh >= (obs.length < 40 ? 4 : 8)) { fresh = 0; cam = refit(); } return true;
}
/** Ab hier ist klar, welche der beiden Kameras es ist: nur noch mit dieser und vom letzten Ergebnis aus weiterrechnen. */
const refit = () => (obs.length < 16 ? fit() : fitCamera(sift(obs, cam), start === DEFAULT_CAM ? { ...DEFAULT_CAM, tx: Math.sign(cam.tx) * Math.abs(DEFAULT_CAM.tx) } : start, { ...freedom, warm: { ...cam } }));
const fit = () => (start === DEFAULT_CAM ? fitBoth(obs, freedom) : fitCamera(obs, start, freedom));

/** Brett in ein anderes System umrechnen: T = Matrix neues Brettsystem -> altes. */
function rebase(T, size, relabel = null) {
  cell = size; const ref = refOf(size); obs = obs.map((o) => ({ ...o, view: mul4(o.view, T), dv: o.dv && mul4(o.dv, T), dw: o.dw && mul4(o.dw, T), ref, cell: o.pts ? size : 0, px: relabel ? relabel.px(o.px) : o.px, pts: o.pts && relabel ? o.pts.map(relabel.pt) : o.pts })); if (shot) shot = { ...shot, view: mul4(shot.view, T), dv: shot.dv && mul4(shot.dv, T), dw: shot.dw && mul4(shot.dw, T), ref };
  if (cam) cam = keepSd({ ...cam, ...NO_SHIFT }, cam.sd); lock = null; away = []; return { m: T, cell: size };
}
/** Korrektur aus der Einmessung fest übernehmen, dazu auf Wunsch um k Vierteldrehungen drehen und um (di, dj) Felder rücken. */
function bake(k = 0, di = 0, dj = 0) {
  const c = cam || NO_SHIFT, s = cell * Math.exp(c.size), rot = (a, x, y, z) => { const co = Math.cos(a), si = Math.sin(a); return [co, 0, -si, 0, 0, 1, 0, 0, si, 0, co, 0, x, y, z, 1]; };
  const T = mul4(rot(c.turn, c.dx, c.dy, c.dz), rot(k * Math.PI / 2, di * s, 0, -dj * s));
  const co = [1, 0, -1, 0][k & 3], si = [0, 1, 0, -1][k & 3];
  return rebase(T, s, k || di || dj ? { px: (px) => moveCorners(px, k, di, dj), pt: ([x, y, u, v]) => { const a = x - 4 - di, b = y - 4 - dj; return [co * a + si * b + 4, -si * a + co * b + 4, u, v]; } } : null);
}
/** Eckpunkte im Bild eines um k Vierteldrehungen gedrehten und um (di, dj) Felder versetzten Bretts. */
function moveCorners(px, k, di, dj) { const h = cornersToH(px); return turned([[0, 0], [8, 0], [8, 8], [0, 8]].map(([x, y]) => apply(h, x + di, y + dj)), k); }

const api = {
  init({ camera = null, size = 0 } = {}) { known = camera; knownCell = size; cam = probe = seek = null; start = known || DEFAULT_CAM; freedom = {}; obs = []; goal = 0; model = new ColorModel(); belief.clear(); cell = 0; lock = null; away = []; drift = 0; slip = null; setSign(1); },
  /**
   * Brett ohne jede Vorgabe suchen. view: Matrix Raum -> Kopf. Erst wenn zwei Bilder dasselbe Brett an derselben Stelle zeigen, gilt es als gefunden.
   */
  find({ image, view: v, dv, dw, off, floor, since = 0 }) {
    img = image; const w = img.width, h = img.height, c0 = seek?.cam || known || DEFAULT_CAM; let r = null;
    if (seek) { const p = project(seek.cam, { view: v, dv, dw, off, ref: seek.ref, w, h }), t = p && trackBoard(img, cornersToH(p)); if (t) r = { ...t, crossings: t.points.length, windows: [t] }; }
    r ||= findBoard(img, c0, viewAt({ view: v, dv, dw, off }, c0));
    if (!r || r.windows[0].score < 4) { if (seek && ++seek.miss > 4) seek = null; return { found: false, crossings: r?.crossings || 0 }; }
    const o = { view: v, dv, dw, off, ref: null, px: r.windows[0].corners, w, h };
    if (seek) {
      const p = project(seek.cam, { ...o, ref: seek.ref }); let best = [9];
      if (p) for (const x of r.windows) for (let k = 0; k < 4; k++) { const c = turned(x.corners, k), d = apart(c, p); if (d < best[0]) best = [d, c, x.score]; }
      if (best[0] > 0.9) { if (++seek.miss > 2) seek = null; return { found: false, crossings: r.crossings }; }
      o.px = best[1]; o.ref = seek.ref; seek.miss = 0;
    } else {
      // Erstes Bild: ungefähre Lage im Raum schätzen
      const lay = layBoard(o.px, viewAt(o, c0), c0, w, h, knownCell, floor); if (!lay) return { found: false, crossings: r.crossings };
      seek = { m: lay.m, cell: lay.cell, ref: refOf(lay.cell).map(([x, y, z]) => [0, 1, 2].map((i) => lay.m[i] * x + lay.m[4 + i] * y + lay.m[8 + i] * z + lay.m[12 + i])), obs: [], cam: { ...c0, ...NO_SHIFT }, miss: 0, free: { ...FREE, size: knownCell ? 0.02 : lay.sure } }; o.ref = seek.ref;
    }
    // Zum Einmessen in ein System mit der Brettmitte als Ursprung wechseln, dort sind Drehung und Größe unabhängig von der Lage
    const local = sight({ ...o, view: mul4(v, seek.m), dv: dv && mul4(dv, seek.m), dw: dw && mul4(dw, seek.m), ref: refOf(seek.cell) }, seek.cell, r.points); seek.obs.push(local); if (seek.obs.length > MOST) seek.obs.splice(spare(seek.obs), 1);
    const good = seek.obs.length > 8 && seek.fit ? sift(seek.obs, seek.fit) : seek.obs, f = seek.obs.length > 8 && seek.fit && (seek.n || 0) % 2 ? seek.fit : known ? fitCamera(good, known, { loose: seek.free, tight: 0.3 }) : fitBoth(good, { loose: seek.free }); seek.fit = f; seek.n = (seek.n || 0) + 1;
    seek.ref = refOf(seek.cell).map((p) => { const [x, y, z] = shiftOne(p, f); return [0, 1, 2].map((i) => seek.m[i] * x + seek.m[4 + i] * y + seek.m[8 + i] * z + seek.m[12 + i]); }); seek.cam = { ...f, ...NO_SHIFT };
    // Gemerkte Feldgröße passt nicht: ein anderes Brett
    if (knownCell && seek.obs.length > 4 && Math.abs(f.size) > 0.04) { knownCell = 0; seek = null; return { found: false, near: true, crossings: r.crossings }; }
    // Erst zeigen, wenn die Entfernung sicher ist. Falsche Tiefe sieht aus, als würden die Linien über das Brett rutschen.
    // Mit der Zeit etwas nachsichtiger, aber nie eine unmögliche Lage nehmen. Dann lieber mit frischen Bildern von vorn messen.
    const odd = oddness(f), most = since < 14000 ? limit : since < 24000 ? 1.3 : 2; if (odd > 2.8 && seek.obs.length >= 20 && f.sd < 3 && seek.n % 24 === 0) { seek = null; return { found: false, near: true, sd: 3, crossings: r.crossings }; }
    if (seek.n < 2 || f.sd > most || odd > 2.8) return { found: false, near: true, sd: f.sd, lag: f.lag, n: seek.obs.length, crossings: r.crossings };
    // Gefunden: ab hier gilt dieses Brett
    obs = seek.obs; start = known || DEFAULT_CAM; freedom = known ? { loose: seek.free, tight: 0.3 } : { loose: seek.free }; cam = f; cell = seek.cell; shot = local; H = cornersToH(o.px); goal = 0; setSign(1);
    const b = bake(), m = mul4(seek.m, b.m); seek = null; return { found: true, pose: { m, cell: b.cell }, sd: f.sd, fit: [f.cost / obs.length, ...['f', 'yaw', 'pitch', 'roll', 'tx', 'ty', 'tz', 'lag', 'dx', 'dy', 'dz', 'turn', 'size'].map((k) => f[k])].map((x) => +x.toFixed(3)), camera: cam, score: r.windows[0].score, corners: o.px };
  },
  /** Brett im Bild suchen. ref: Ecken a1, h1, h8, a8 im System des gezogenen Vierecks, view: Matrix von dort in den Kopf. */
  locate({ image, view: v, dv, dw, off, ref, wide, fen }) {
    img = image; shot = { view: v, dv, dw, off, ref }; view = null; const c = cam || DEFAULT_CAM, at = headCorners(viewAt(shot, c), ref, cam || NO_SHIFT);
    if (goal && cam && !wide) {
      const p = project(cam, { ...shot, w: img.width, h: img.height }), t = p && trackBoard(img, cornersToH(p));
      shot.points = t?.points;
      // Genug Kreuzungen sauber getroffen: genauso genau wie das langsame Nachmessen, aber viermal schneller
      if (t && fast && !shaky && t.points.length >= 24 && t.score > 0.8 * fast) { H = t.H; return { H, corners: t.corners, score: goal * Math.min(1.1, t.score / fast) }; }
      let r = t ? locateBoard(img, null, c, 'near', posOf(fen), 0, t.H) : null; if (!r || r.score < goal * 0.75) r = locateBoard(img, at, c, 'quick', posOf(fen), goal); if (r && r.score > goal * 0.75) { if (t) fast = fast ? fast * 0.7 + t.score * 0.3 : t.score; H = r.H; return { H, corners: r.corners, score: r.score }; }
      // Nicht dort, wo es sein sollte: im ganzen Bild neu suchen
      r = this.again(fen); if (r) return r;
    }
    const r = locateBoard(img, at, c, wide || !cam, posOf(fen), goal);
    if (!r) return null;
    H = r.H; return { H: r.H, corners: r.corners, score: r.score };
  },
  /** Brett irgendwo im Bild wiederfinden. Passt es nicht zur erwarteten Stelle, entscheidet die Figurenstellung, wie herum es liegt. */
  again(fen) {
    const o = { ...shot, w: img.width, h: img.height }, r = findBoard(img, cam, viewAt(shot, cam)); if (!r) return null; const p = project(cam, o); let near = [9];
    if (p) for (const x of r.windows) for (let k = 0; k < 4; k++) { const c = turned(x.corners, k), d = apart(c, p); if (d < near[0]) near = [d, c, x.score]; }
    let c = near[0] < 0.7 ? near[1] : null;
    if (!c) { let best = [0]; for (const x of r.windows.slice(0, 3)) for (let k = getSign() > 0 ? 0 : 1; k < 4; k += 2) { const q = turned(x.corners, k), v = new View(img, cornersToH(q), { focal: cam.f * img.width, cell: 10 }), s = explain(v, model, fen, { maxPlies: 1 })[0].quality; if (s > best[0]) best = [s, q]; } if (best[0] > 0.7 * refQuality) c = best[1]; }
    if (!c) return null; const s = locateBoard(img, null, cam, 'from', posOf(fen), 0, cornersToH(c)); if (!s || s.score < goal * 0.4) return null; H = s.H; return { H, corners: s.corners, score: s.score };
  },
  /** Eine komplette Ablesung am Stück: Brett nachmessen, Lage bestätigen, Stellung deuten. */
  look({ keep, least, ...a }) {
    const loc = this.locate({ ...a, wide: false }); if (!loc || loc.score < least) return { loc: loc && { score: loc.score } }; view = new View(img, H, { focal: cam.f * img.width }); const before = book.last; let read = this.explain(a);
    // Passt gar nichts, obwohl sich nichts bewegt? Dann ist das Gitter vielleicht schräg ein Feld weiter eingerastet, dort sieht das Muster gleich aus. Die Figuren verraten die richtige Lage.
    if (read.quality < 0.65 && (slip || read.moving.length <= 4)) {
      const from = loc.corners, h0 = H, v0 = view; let best = null;
      for (const [i, j] of slip ? [slip] : [[1, 1], [1, -1], [-1, 1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) { const px = moveCorners(from, 0, i, j), h = cornersToH(px), v = new View(img, h, { focal: cam.f * img.width }), q = explain(v, model, a.fen, { maxPlies: 0 })[0].quality / refQuality; if (!best || q > best.q) best = { q, px, h, v, by: [i, j] }; }
      if (best.q > 0.8 && best.q > read.quality + 0.25) { loc.corners = best.px; H = best.h; view = best.v; slip = best.by; book.last = before; read = this.explain(a); } else { H = h0; view = v0; slip = null; }
    } else if (read.quality > 0.8) slip = null;
    if (eye) eye.advise(read, img, view, a.fen); snap(a.fen, `${[read.best[0].tag, ...read.best[0].moves].join(' ').trim() || 'ruhig'} m${read.best[0].margin.toFixed(1)} q${read.quality.toFixed(2)}`); shaky = read.quality < 0.6; const b = read.best[0], clean = !b.moves.length && !b.tag && read.quality > 0.93 && b.misfit[0] < 1.4 && read.moving.length <= 2;
    return { loc: { score: loc.score, corners: loc.corners }, acc: this.accept({ px: loc.corners, score: loc.score, keep, clean }), read };
  },
  /** Nur für Tests: Messpunkte herausgeben, Genauigkeitsgrenze ändern. */
  dump(a) { if (a?.limit) limit = a.limit; return { cam: cam && { ...cam, sd: cam.sd, cost: cam.cost / Math.max(1, obs.length) }, obs: seek?.obs || obs, m: seek?.m, cell: seek?.cell || cell, free: seek?.free, lock, start, freedom }; },
  setH({ H: h }) { H = h; view = null; },
  /** Lage bestätigen: Kameramodell nachziehen. */
  /** clean = Brett frei und Stellung wie erwartet. Mit Hand im Bild zählen die Messpunkte nicht, sonst springen die Linien. */
  accept({ px, keep = true, score = 0, clean = true }) {
    if (score) goal = goal ? goal * 0.8 + score * 0.2 : score;
    // Kopf in Bewegung: Bild zum Lesen nehmen, aber nicht zum Einmessen
    if (!keep && cam) { view ||= new View(img, H, { focal: cam.f * img.width }); return { show: lock, camera: cam, moved: false, n: obs.length }; }
    const size = cell || Math.hypot(shot.ref[0][0] - shot.ref[1][0], shot.ref[0][2] - shot.ref[1][2]) / 8, o = sight({ ...shot, px, w: img.width, h: img.height }, size, shot.points); let moved = false, pose = null;
    if (obs.length >= 3 && misfit(cam, o) > 0.45) {
      // Ein einzelnes schiefes Bild zählt nicht: Erst wenn drei ruhige Bilder dieselbe neue Lage zeigen, liegt das Brett wirklich woanders.
      away.push(o); view = new View(img, H, { focal: cam.f * img.width }); if (away.length < 3) return { show: lock, camera: cam, moved: false, n: obs.length };
      // Passt plötzlich nicht mehr: Das Brett wurde verschoben. Kamera und Feldgröße behalten, nur die neue Lage suchen.
      const s = size * Math.exp(cam.size || 0), lay = layBoard(px, viewAt(shot, cam), cam, o.w, o.h, s, false, cam.dy || 0);
      const same = lay && away.slice(-3).every((q) => { const p = refOf(s).map((c) => projectHead(cam, headCorners(mul4(viewAt(q, cam), lay.m), [c])[0], q.w, q.h)); return p.every(Boolean) && apart(p, q.px) < 0.4; }); away = away.slice(-2);
      if (same) { moved = true; obs = [o]; pose = rebase(lay.m, s); start = { ...cam, ...NO_SHIFT }; freedom = regrip(lay.flat); }
    } else {
      away = []; const near = Math.min(...obs.map((q) => unlike(q.view, o.view))), off = misfit(cam, o); drift = off > 0.13 ? drift + 1 : 0;
      // Dieselbe Ansicht noch einmal bringt nichts Neues, nur Unruhe. Neu rechnen bei neuem Blickwinkel oder wenn die Linien mehrfach daneben liegen.
      if (clean) { if (drift >= 4) obs.push({ ...o }, { ...o }); gain(o, near, drift >= 4); if (drift >= 4) drift = 0; }
    }
    if (moved) { cam = fit(); view = null; belief.clear(); } view ||= new View(img, H, { focal: cam.f * img.width });
    return { show: settle(moved), camera: cam, moved, pose, n: obs.length, sd: cam.sd, size: cell * Math.exp(cam.size || 0), odd: oddness(cam) };
  },
  /**
   * Selbst anfangen: Brett suchen, Farben lernen und prüfen, ob die Stellung wirklich so auf dem Brett steht.
   * Erst wenn jedes Feld passt, gilt das Brett als erkannt.
   */
  begin({ image, view: v, dv, dw, off, ref, fen, still, hold = false }) {
    img = image; shot = { view: v, dv, dw, off, ref }; let now = fen; const have = cam || probe, pos = posOf(fen), first = fen.startsWith(FIRST), w = img.width, h = img.height;
    let r = null, points = null; if (cam && obs.length) { const p = project(cam, { ...shot, w, h }), k = p && trackBoard(img, cornersToH(p)), c = k ? k.corners : this.nearest(); if (c) r = locateBoard(img, null, cam, 'from', null, 0, cornersToH(c)); points = k?.points; }
    r ||= locateBoard(img, headCorners(viewAt(shot, have || DEFAULT_CAM), ref, have || NO_SHIFT), have || DEFAULT_CAM, have ? false : 'narrow', pos); if (!r) return { ok: false, score: 0, bad: [], hidden: 0 };
    const size = cell || Math.hypot(ref[0][0] - ref[1][0], ref[0][2] - ref[1][2]) / 8; let o = sight({ ...shot, px: r.corners, w, h }, size, points); const c = have || fitBoth([o]), focal = c.f * w; let pose = null;
    // Beim Aufbauen angestoßen: Drei ruhige Bilder hintereinander zeigen das Brett an derselben neuen Stelle, dann gilt sie
    if (cam && still && r.score > 8 && obs.length >= 3 && misfit(cam, o) > 0.45) {
      away.push(o); const s = size * Math.exp(cam.size || 0), lay = away.length >= 3 && layBoard(o.px, viewAt(shot, cam), cam, w, h, s, false, cam.dy || 0);
      const same = lay && away.slice(-3).every((q) => { const p = refOf(s).map((c) => projectHead(cam, headCorners(mul4(viewAt(q, cam), lay.m), [c])[0], q.w, q.h)); return p.every(Boolean) && apart(p, q.px) < 0.4; }); away = away.slice(-2);
      if (same) { obs = [o]; pose = rebase(lay.m, s); start = { ...cam, ...NO_SHIFT }; freedom = regrip(lay.flat); cam = fit(); belief.clear(); tries.list = []; o = obs[0]; return { ok: false, moved: true, score: r.score, bad: [], hidden: 0, mid: 0, guess: 'verschoben', show: settle(true), camera: cam, pose, sd: cam.sd }; }
    } else if (cam && still) away = [];
    if (cam && still && points && r.score > 8 && misfit(cam, o) < 0.5) gain(o, Math.min(...obs.map((q) => unlike(q.view, o.view))));
    const judge = (corners, size, f = fen) => {
      const pos = posOf(f);
      const h2 = cornersToH(corners), V = new View(img, h2, { focal, cell: size }), m = new ColorModel(); m.learn(V, pos, 1); const t = checkSetup(V, m, f), here = t.squares.filter((x) => x.seen > 0.6), men = here.filter((x) => pos[x.s] !== '.');
      const mid = men.map((x) => x.v).sort((a, b) => a - b)[men.length >> 1] ?? 0, bad = here.filter((x) => (pos[x.s] === '.' ? x.v < (first ? 3 : 0) : x.v < -1)).map((x) => x.s), hidden = 64 - here.length, swap = t.white < t.black - 15;
      return { V, m, h2, mid, vals: here, bad, hidden, swap, corners, fits: mid > (men.length > 12 ? 6 : 3) && !bad.length && hidden <= 2, rank: mid - 2 * bad.length - (swap ? 8 : 0) - Math.max(0, hidden - 2) };
    };
    let t = judge(r.corners, 15);
    // Weiße Figuren sind immer heller als schwarze, auch im Dunkeln. Ist es umgekehrt, liegt das Brett genau andersherum: sofort drehen.
    if (t.swap && cam && r.score > 5) { const u = judge(moveCorners(r.corners, 2, 0, 0), 15); if (!u.swap) { t = u; pose = bake(2, 0, 0); cam = fit(); } }
    // Alle anderen Lagen zu vergleichen ist teuer, darum nur bei jedem dritten vergeblichen Versuch
    if (!pose && (!t.fits || t.swap) && cam && r.score > 5 && (t.swap || turnTry++ % 3 === 1)) {
      // Vielleicht liegt das Brett andersherum, oder das Gitter sitzt ein Feld daneben: Alle Möglichkeiten vergleichen
      const all = []; for (let k = 0; k < 4; k++) for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) if ((k || di || dj) && ((di + dj + k) % 2 === 0 || (!di && !dj))) all.push({ k, di, dj, t: judge(moveCorners(r.corners, k, di, dj), 8) });
      all.sort((a, b) => b.t.rank - a.t.rank); const b = all[0];
      if (b.t.rank > t.rank + 1.5) { const u = judge(b.t.corners, 15), sure = u.mid > 5 && u.hidden <= 2 && u.bad.length <= 4 && (t.swap || u.rank > t.rank + 6);
        // Weiß und Schwarz vertauscht oder ein Feld daneben: umdrehen, auch wenn im Dunkeln noch einzelne Figuren unklar sind
        if (!u.swap && (u.fits || sure)) { t = u; if ((b.di + b.dj + b.k) % 2) setSign(-getSign()); pose = bake(b.k, b.di, b.dj); cam = fit(); } }
    }
    // Im dunklen Zimmer verdeckt schnell eine Figur die andere, dann wirkt einzeln mal die eine, mal die andere schwach. Darum mehrere Bilder
    // zusammen werten: Fehlt eine Figur wirklich, ist ihr Feld in jedem Bild deutlich schlechter (unter -6), sonst nie unter -3,5.
    // Bei Bewegung und wenig Licht sind alle Werte kleiner, deshalb zählt das Verhältnis zum üblichen Wert einer Figur in diesen Bildern.
    if (pose || t.swap || tries.fen !== fen) tries = { fen, list: [] };
    if (!t.swap && t.hidden <= 2 && r.score >= 10) { tries.list.push(t); if (tries.list.length > 5) tries.list.shift(); }
    if (first && !t.fits && tries.list.length >= 3) {
      const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length, mid = mean(tries.list.map((l) => l.mid)), all = Array.from({ length: 64 }, (_, s) => tries.list.flatMap((l) => l.vals.filter((x) => x.s === s).map((x) => x.v)));
      const bad = all.map((a, s) => [a, s]).filter(([a, s]) => a.length && (pos[s] === '.' ? mean(a) < 0.35 * mid : mean(a) < -0.65 * mid)).map((x) => x[1]); t.bad = bad; if (mid > 3.2 && !bad.length) t.fits = true;
    }
    // Schon gezogen, bevor das Brett erkannt war? Dann passt die Stellung nach einem ersten Zug besser als die Grundstellung.
    let played = null, guess = '';
    if (first && !t.fits && !t.swap && t.mid > 3 && t.bad.length && t.bad.length <= 6) {
      const sq = (q) => q.charCodeAt(0) - 97 + (q[1] - 1) * 8; let best = null;
      for (const m of new Chess(fen).moves({ verbose: true })) if (t.bad.includes(sq(m.to)) || t.bad.includes(sq(m.from))) {
        // Die Figur muss auf dem neuen Feld klar zu sehen und das alte klar leer sein
        const u = judge(t.corners, 15, m.after), v = (q) => u.vals.find((x) => x.s === sq(q))?.v ?? -9; if (v(m.to) > 0.3 * u.mid && v(m.from) > 0.3 * u.mid && u.bad.length <= 4 && u.mid > 3.5 && !u.swap && u.rank > t.rank + 1.5 && (!best || u.rank > best.u.rank)) best = { u, m }; if (guess.length < 160) guess += ` ${m.san}:${v(m.to).toFixed(1)}/${v(m.from).toFixed(1)}/${u.mid.toFixed(1)}/${u.bad.length}/${u.rank.toFixed(1)}`; }
      // Bei grellem Licht ist das verlassene Feld manchmal unklar. Steht auf dem Zielfeld sicher eine Figur und sonst passt alles, reichen dafür mehr Bilder.
      let weak = false; if (!best) for (const m of new Chess(fen).moves({ verbose: true })) if (t.bad.length === 1 && t.bad[0] === sq(m.to)) {
        const u = judge(t.corners, 15, m.after), v = (q) => u.vals.find((x) => x.s === sq(q))?.v ?? -9; if (v(m.to) > 0.6 * u.mid && v(m.from) > 0 && u.bad.every((s) => s === sq(m.from)) && u.mid > 3.5 && !u.swap && u.rank > t.rank - 0.5 && (!best || u.rank > best.u.rank)) { best = { u, m }; weak = true; } }
      if (best) { early = early.san === best.m.san ? { san: best.m.san, n: early.n + 1 } : { san: best.m.san, n: 1 }; if (early.n >= (weak ? 4 : 2)) { t = best.u; if (weak) t.fits = true; played = best.m.san; now = best.m.after; } } else early = {};
    }
    // Mehrere Züge verpasst (Brett war weg, Kamera neu gestartet): mit den erkennbaren Farben die Zugfolge suchen
    if (!t.fits && !t.swap && !played && tries.list.length >= 2 && t.mid > 2.5 && t.bad.length && t.bad.length <= 9 && t.hidden <= 2) {
      const e = explain(t.V, t.m, fen, { maxPlies: 5, beam: 40 })[0], u = e.moves.length ? judge(t.corners, 15, e.fen) : null; guess += ` | ${e.moves.join(' ')} m${e.margin.toFixed(1)} ${u ? u.bad.length + '/' + u.rank.toFixed(1) : ''}`;
      if (u && u.rank > t.rank + 1.5 && u.bad.length <= 1 && !u.swap && e.margin > 1.5 + e.moves.length * 0.5) { const k = e.moves.join(' '); late = late.k === k ? { k, n: late.n + 1 } : { k, n: 1 }; if (late.n >= 3) { t = u; t.fits = true; played = e.moves; now = e.fen; late = {}; } }
    }
    let ok = r.score > 6 && t.fits && !t.swap, seen = null;
    // Passt die erwartete Stellung nicht, liest das Netz einfach ab, was da steht
    if (eye && cam && !ok && r.score > 5) {
      if (pose) belief.clear(); eye.peek(img, t.V, ALL, 5); seen = belief.setup(); if (seen.n >= 2 && !seen.start) { const d = detail(t.h2); if (d) eye.sharpen(d.img, d.view); seen = belief.setup(); } const men = [...seen.pos].filter((c) => c !== '.').length;
      if (!hold && seen.n >= 2 && men > 3 && belief.lean() / men < -0.8) { pose = pose ? null : bake(2, 0, 0); if (pose) { cam = fit(); t.h2 = cornersToH(moveCorners(t.corners, 2, 0, 0)); t.corners = hToCorners(t.h2); t.V = new View(img, t.h2, { focal }); } belief.clear(); seen = null; }
      else if (seen.n >= 3 && !belief.fits(pos).bad.length && seen.seen > 60 && !t.swap) { ok = true; if (!t.m) t.m = new ColorModel(); }
      if (seen) seen.lean = belief.lean();
    }
    H = t.h2; view = t.V; if (ok) tries.list = []; snap(fen, ok ? 'erkannt' : `Start ${t.mid.toFixed(1)}/${t.bad.length} ${seen?.pos || ''}`);
    if (!cam) { if (r.score > 14) probe = c; else if (r.score < 9) probe = null; } // die Kamera ist damit grob bekannt, der nächste Versuch geht schneller
    if (ok) { model = t.m; if (!cam) { obs = [o]; cam = fitBoth(obs); start = DEFAULT_CAM; freedom = {}; } goal = r.score; fast = 0; shaky = false; refQuality = Math.max(0.2, explain(view, model, now, { maxPlies: 0 })[0].quality); early = {}; }
    return { ok, played, guess: `${t.mid.toFixed(1)}/${t.bad.length}/${t.rank.toFixed(1)}${guess}`, swap: !cam && t.fits && t.swap, score: r.score, bad: t.bad, hidden: t.hidden, mid: t.mid, corners: t.corners, show: cam && settle(!!pose), camera: cam, pose, sd: cam?.sd, turned: getSign() < 0, seen };
  },
  /** Die Stellung steht fest (abgelesen oder eingegeben): Farben daran lernen und ab hier mitlesen. */
  confirm({ fen, force = false, ...a }) {
    if (!cam) return { ok: false }; if (a.image) { const old = [img, H], l = this.locate({ ...a, fen, wide: false }); if (!l) { if (!force || !old[0]) return { ok: false }; [img, H] = old; } }
    if (!img || !H) return { ok: false }; if (eye) { const v = new View(img, H, { focal: cam.f * img.width, plain: true, cell: 6 }), n = [...eye.peek(img, v, ALL, 5).values()].filter((x) => x && x[13] > -0.7).length; if (n > 2 && !force) return { ok: false }; belief.excuse(posOf(fen)); }
    const v = new View(img, H, { focal: cam.f * img.width }); view = v; model = new ColorModel(); model.learn(v, posOf(fen), 1); refQuality = Math.max(0.2, explain(v, model, fen, { maxPlies: 0 })[0].quality); goal ||= 10; fast = 0; shaky = false; book.last = null; tries.list = []; early = {}; late = {};
    return { ok: true, score: goal, corners: hToCorners(H), show: settle(), sd: cam.sd };
  },
  /** Was sieht das Netz gerade auf allen Feldern? Zum Neu-Einlesen mitten in der Partie. */
  scan({ hold, ...a }) { const loc = this.locate({ ...a, wide: false }); if (!loc || !eye) return null; view = new View(img, H, { focal: cam.f * img.width }); eye.peek(img, view, ALL, 5); const d = detail(H); if (d) eye.sharpen(d.img, d.view); return { ...belief.setup(), score: loc.score, lean: belief.lean() }; },
  forget() { belief.clear(); },
  excuse({ fen }) { belief.excuse(posOf(fen)); },
  /** Das letzte Bild mit einer Bemerkung aufheben. */
  mark({ fen, text }) { snap(fen, text, true); },
  album() { return roll.filter((e) => e.blob); },
  /** Ecken des Bretts im aktuellen Bild, gefunden ohne Vorgabe und passend zur erwarteten Stelle benannt. */
  nearest() {
    const p = project(cam, { ...shot, w: img.width, h: img.height }), t = p && trackBoard(img, cornersToH(p)); if (t) return t.corners; const r = p && findBoard(img, cam, viewAt(shot, cam)); if (!r) return null; let best = [9];
    for (const x of r.windows) for (let k = 0; k < 4; k++) { const c = turned(x.corners, k), d = apart(c, p); if (d < best[0]) best = [d, c]; } if (best[0] < 0.9) return best[1];
    // Weit weg von der alten Stelle: das deutlichste Brett im Bild, so herum, wie es am ehesten gedreht liegt
    const x = r.windows[0]; best = [9]; for (let k = 0; k < 4; k++) { const c = turned(x.corners, k), d = apart(c, p); if (d < best[0]) best = [d, c]; } return x.score > 6 ? best[1] || turned(x.corners, 0) : null;
  },
  learn({ fen, weight }) {
    model.learn(view, posOf(fen), weight);
    if (weight >= 1) refQuality = Math.max(0.2, explain(view, model, fen, { maxPlies: 0 })[0].quality);
  },
  /** back: Stellungen vor den letzten Zügen (jüngste zuerst). flip: dieselbe Stellung, andere Farbe am Zug. sure = auch ohne Auffälligkeit alles vergleichen. */
  explain(a) { return readBoard(book, view, eyeOf(shot.view), a); },
  /** Das Brett gilt ab jetzt andersherum. ask: Nur drehen, wenn die Figuren andersherum besser passen, sonst steht es schon richtig. */
  turn({ fen, ask = false, ...a }) {
    if (a.image && cam) this.locate({ ...a, fen, wide: false }); // frisches Bild, das letzte kann von vor dem Drehen sein
    if (!cam || !img || !H) return { turned: false, blind: true };
    if (ask) { const q = (h) => explain(new View(img, h, { focal: cam.f * img.width }), model, fen, { maxPlies: 0 })[0].quality; if (q(H) >= q(cornersToH(moveCorners(hToCorners(H), 2, 0, 0)))) return { turned: false }; }
    const pose = bake(2, 0, 0); belief.clear(); H = cornersToH(moveCorners(hToCorners(H), 2, 0, 0)); view = new View(img, H, { focal: cam.f * img.width }); model = new ColorModel(); model.learn(view, posOf(fen), 1);
    refQuality = Math.max(0.2, explain(view, model, fen, { maxPlies: 0 })[0].quality); book.last = null; cam = fit(); return { turned: true, pose, show: settle(true) };
  },
};
/** Blickrichtung vom Brett zum Kopf (Einheitsvektor in Brettrichtung). */
function eyeOf(v) { const p = [0, 1, 2].map((i) => -(v[i * 4] * v[12] + v[i * 4 + 1] * v[13] + v[i * 4 + 2] * v[14])), l = Math.hypot(...p) || 1; return p.map((x) => x / l); }
/** Welche Aufnahme sagt am wenigsten Neues? Verschiedene Blickwinkel behalten, Doppelte weglassen (die neueste bleibt). */
const unlike = (a, b) => Math.hypot(a[12] - b[12], a[13] - b[13], a[14] - b[14]) + 0.4 * Math.hypot(a[2] - b[2], a[6] - b[6], a[10] - b[10]) + 0.4 * Math.hypot(a[0] - b[0], a[4] - b[4], a[8] - b[8]);
function spare(list = obs) {
  let best = [1e9, 0];
  for (let i = 0; i < list.length - 1; i++) for (let j = 0; j < list.length; j++) if (i !== j) { const v = unlike(list[i].view, list[j].view); if (v < best[0]) best = [v, Math.min(i, j)]; }
  return best[1];
}
// Eine stehende Kamera liefert dasselbe Bild immer wieder. Bewegt sich dabei der Kopf, sähe das aus, als rutsche das Brett weg: nie auswerten.
let print = null;
function awake({ image: { data }, view: v }) {
  const now = new Uint8Array(1024), step = (data.length / 4 / 1024 | 0) * 4; for (let i = 0; i < 1024; i++) now[i] = data[i * step + 1];
  if (print && now.every((x, i) => x === print.now[i])) { if (Math.max(...v.map((x, i) => Math.abs(x - print.v[i]))) > 0.003) throw new Error('Kamera steht'); } else print = { now, v: [...v] };
}
self.onmessage = (e) => {
  const { id, op, args } = e.data, t = performance.now();
  try { if (args?.bitmap) args.image = pixels(args.bitmap); if (args?.image && args.view) awake(args); const result = api[op](args || {}); self.postMessage({ id, result, ms: performance.now() - t }); }
  catch (err) { self.postMessage({ id, error: String(err?.stack || err) }); } finally { raw?.close(); raw = null; }
};
