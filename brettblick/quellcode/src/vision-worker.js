// Läuft neben der Darstellung her, damit im Headset nichts ruckelt.
import { View, ColorModel } from './vision.js';
import { explain, posOf } from './tracker.js';
import { locateBoard, fitCamera, DEFAULT_CAM } from './camera-model.js';

let cam = null, obs = [], model = new ColorModel(), view = null, img = null, H = null, corners = null, refQuality = 1;

const api = {
  init({ camera }) { cam = camera || null; obs = []; model = new ColorModel(); },
  /** Brett im Bild suchen. corners: a1, h1, h8, a8 im Kopf-Koordinatensystem. */
  locate({ image, corners: c, wide, fen }) {
    img = image; corners = c;
    const r = locateBoard(img, c, cam || DEFAULT_CAM, wide || !cam, posOf(fen));
    if (!r) return null;
    H = r.H; view = null;
    return { H: r.H, corners: r.corners, score: r.score };
  },
  setH({ H: h }) { H = h; view = null; },
  /** Lage bestätigen: Kameramodell nachziehen. */
  accept({ px }) {
    obs.push({ corners, px, w: img.width, h: img.height }); if (obs.length > 8) obs.shift();
    cam = fitCamera(obs, DEFAULT_CAM);
    view = new View(img, H, { focal: cam.f * img.width });
    return { camera: cam };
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
self.onmessage = (e) => {
  const { id, op, args } = e.data;
  try { self.postMessage({ id, result: api[op](args || {}) }); }
  catch (err) { self.postMessage({ id, error: String(err?.stack || err) }); }
};
