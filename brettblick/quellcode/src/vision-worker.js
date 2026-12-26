// Läuft neben der Darstellung her, damit im Headset nichts ruckelt.
import { View, ColorModel } from './vision.js';
import { explain, posOf } from './tracker.js';
import { locateBoard, fitCamera, fitBoth, headCorners, misfit, DEFAULT_CAM, NO_SHIFT } from './camera-model.js';

let cam = null, start = DEFAULT_CAM, freedom = {}, obs = [], model = new ColorModel(), view = null, img = null, H = null, shot = null, refQuality = 1;

const api = {
  init() { cam = null; start = DEFAULT_CAM; freedom = {}; obs = []; model = new ColorModel(); },
  /** Brett im Bild suchen. ref: Ecken a1, h1, h8, a8 im System des gezogenen Vierecks, view: Matrix von dort in den Kopf. */
  locate({ image, view: v, ref, wide, fen }) {
    img = image; shot = { view: v, ref };
    const r = locateBoard(img, headCorners(v, ref, cam || NO_SHIFT), cam || DEFAULT_CAM, wide || !cam, posOf(fen));
    if (!r) return null;
    H = r.H; view = null;
    return { H: r.H, corners: r.corners, score: r.score };
  },
  setH({ H: h }) { H = h; view = null; },
  /** Lage bestätigen: Kameramodell nachziehen. */
  accept({ px }) {
    const o = { ...shot, px, w: img.width, h: img.height }; let moved = false;
    if (obs.length >= 3 && misfit(cam, o) > 0.35) {
      // Passt plötzlich nicht mehr: Das Brett wurde verschoben. Kamera behalten, nur die neue Brettlage suchen.
      moved = true; obs = [o]; start = cam; freedom = { tight: 0.15, loose: 6 };
    } else { obs.push(o); if (obs.length > 14) obs.splice(spare(), 1); }
    cam = start === DEFAULT_CAM ? fitBoth(obs) : fitCamera(obs, start, freedom);
    view = new View(img, H, { focal: cam.f * img.width });
    return { camera: cam, moved, n: obs.length };
  },
  learn({ fen, weight }) {
    model.learn(view, posOf(fen), weight);
    if (weight >= 1) refQuality = Math.max(0.2, explain(view, model, fen, { maxPlies: 0 })[0].quality);
  },
  explain({ fen, maxPlies }) {
    const all = explain(view, model, fen, { maxPlies });
    return { best: all.slice(0, 4), quality: all[0].quality / refQuality };
  },
};
/** Welche Aufnahme sagt am wenigsten Neues? Verschiedene Blickwinkel behalten, Doppelte weglassen (die neueste bleibt). */
function spare() {
  const d = (a, b) => Math.hypot(a[12] - b[12], a[13] - b[13], a[14] - b[14]) + 0.5 * Math.hypot(a[2] - b[2], a[6] - b[6], a[10] - b[10]); let best = [1e9, 0];
  for (let i = 0; i < obs.length - 1; i++) for (let j = 0; j < obs.length; j++) if (i !== j) { const v = d(obs[i].view, obs[j].view); if (v < best[0]) best = [v, Math.min(i, j)]; }
  return best[1];
}
self.onmessage = (e) => {
  const { id, op, args } = e.data;
  try { self.postMessage({ id, result: api[op](args || {}) }); }
  catch (err) { self.postMessage({ id, error: String(err?.stack || err) }); }
};
