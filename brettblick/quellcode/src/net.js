// Führt die beiden Figuren-Netze aus.
// look: schnell, je Feld 14 Klassen (leer, sechs weiße, sechs schwarze Figuren, verdeckt). kinds: genau, sagt für alle Figuren zusammen, welche es sind.
import { QUICK, SHARP, cut, boardLight } from './patch.js';

export const KINDS = '.PNBRQKpnbrqk#'; // # = eine Hand oder etwas anderes ist davor
const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)), logOf = (o) => { const m = Math.max(...o); let s = 0; for (const v of o) s += Math.exp(v - m); const g = m + Math.log(s); return Float32Array.from(o, (v) => v - g); };

/** data: { wasm, quick: { layers, weights }, sharp: { layers, weights } }, Gewichte als Ganzzahlen mit einem Maßstab je Ausgang. */
export async function loadNet({ wasm, quick, sharp }) {
  const { instance } = await WebAssembly.instantiate(bytes(wasm), {}), X = instance.exports, place = (n) => [X.alloc(n * 4), n], f32 = ([p, n]) => new Float32Array(X.memory.buffer, p, n);
  const read = ({ layers, weights }) => {
    const raw = bytes(weights), dv = new DataView(raw.buffer), plan = []; let at = 0;
    for (const l of layers) {
      const conv = l.k === 'c', ni = conv ? 9 * l.i : l.i, scale = []; for (let o = 0; o < l.o; o++, at += 4) scale.push(dv.getFloat32(at, true)); const b = place(l.o), W = place(ni * l.o); for (let o = 0; o < l.o; o++, at += 4) f32(b)[o] = dv.getFloat32(at, true);
      const w = f32(W); for (let o = 0; o < l.o; o++) for (let i = 0; i < ni; i++, at++) { const v = dv.getInt8(at) * scale[o]; if (conv) w[(o >> 3) * ni * 8 + i * 8 + (o & 7)] = v; else w[o * ni + i] = v; } plan.push({ ...l, W: W[0], b: b[0] });
    }
    return plan;
  };
  /** Faltungen und danach die erste volle Schicht. extra: zusätzliche Zahlen neben dem Bild. */
  const trunk = (plan, shape, ch) => {
    const convs = plan.filter((l) => l.k === 'c'), full = plan.find((l) => l.k === 'd'), input = place(shape.w * shape.h * ch), mem = [input]; let h = shape.h, w = shape.w; for (const l of convs) { h = Math.ceil(h / l.s); w = Math.ceil(w / l.s); mem.push(place(h * w * l.o)); }
    const n = h * w * convs.at(-1).o, join = place(full.i), out = place(full.o);
    return { input, out, run(extra) { let h = shape.h, w = shape.w; convs.forEach((l, i) => { X.conv(mem[i][0], h, w, l.i, mem[i + 1][0], l.o, l.s, l.W, l.b); h = Math.ceil(h / l.s); w = Math.ceil(w / l.s); }); const j = f32(join); j.set(f32([mem.at(-1)[0], n])); extra.forEach((v, i) => { j[n + i] = v; }); X.dense(join[0], full.i, out[0], full.o, full.W, full.b, 1); } };
  };
  const P = read(quick), A = trunk(P, QUICK, 3), last = P.at(-1), res = place(last.o), buf = new Float32Array(QUICK.w * QUICK.h * 3), LIM = 3.5 / 1.5;
  /** Ein Feldbild (RGB 0..255) deuten: Logarithmen der Wahrscheinlichkeiten. */
  const run = (rgb, light, tilt) => {
    const x = f32(A.input), k = 1 / light.spread / 1.5; for (let i = 0; i < x.length; i++) x[i] = Math.max(-LIM, Math.min(LIM, (rgb[i] - light.mid) * k));
    A.run([tilt]); X.dense(A.out[0], last.i, res[0], last.o, last.W, last.b, 0); return logOf(f32(res));
  };
  /** Felder eines Kamerabilds deuten. list: welche Felder. Liefert je Feld 14 Werte oder null, wenn es nicht im Bild ist. */
  const look = (img, view, list) => { const light = boardLight(img, view), out = new Map(); for (const s of list) { const r = cut(img, view, s, buf); out.set(s, r.seen < 0.6 ? null : run(buf, light, r.tilt)); } return out; };
  if (!sharp) return { run, look };

  const Q = read(sharp), B = trunk(Q, SHARP, 4), [, mix, end] = Q.filter((l) => l.k === 'd'), D = B.out[1], m3 = place(D * 3), mo = place(mix.o), eo = place(end.o), big = new Float32Array(SHARP.w * SHARP.h * 3), W4 = SHARP.w;
  /** Merkmale einer einzelnen Figur. */
  const traits = (rgb, light, tilt, white) => {
    const x = f32(B.input), k = 1 / light.spread / 1.5, n = rgb.length / 3; let sum = 0, sq = 0, c = 0; const y = new Float32Array(n);
    for (let i = 0; i < n; i++) y[i] = Math.log(Math.max(0, 0.3 * rgb[i * 3] + 0.59 * rgb[i * 3 + 1] + 0.11 * rgb[i * 3 + 2]) + 6); for (let j = 30; j < 84; j++) for (let i = 18; i < 46; i++) { const v = y[j * W4 + i]; sum += v; sq += v * v; c++; }
    const mean = sum / c, sd = Math.sqrt(Math.max(0, (sq - sum * mean) / (c - 1))) + 0.08; // auf die Figur selbst bezogen: So sind auch schwarze Figuren mehr als schwarze Flecken
    for (let i = 0; i < n; i++) { for (let q = 0; q < 3; q++) x[i * 4 + q] = Math.max(-LIM, Math.min(LIM, (rgb[i * 3 + q] - light.mid) * k)); x[i * 4 + 3] = Math.max(-3, Math.min(3, (y[i] - mean) / sd)) / 1.5; }
    B.run([tilt, white ? 1 : 0]); return f32(B.out).slice();
  };
  /** Alle Figuren gemeinsam beurteilen. feats: Merkmale. Liefert je Figur 6 Werte (Bauer, Springer, Läufer, Turm, Dame, König). */
  const compare = (feats) => {
    const mean = new Float32Array(D), max = new Float32Array(D).fill(-1e9); for (const f of feats) for (let i = 0; i < D; i++) { mean[i] += f[i] / feats.length; if (f[i] > max[i]) max[i] = f[i]; }
    return feats.map((f) => { const j = f32(m3); j.set(f); j.set(mean, D); j.set(max, 2 * D); X.dense(m3[0], mix.i, mo[0], mix.o, mix.W, mix.b, 1); X.dense(mo[0], end.i, eo[0], end.o, end.W, end.b, 0); return logOf(f32(eo)); });
  };
  /** list: [[Feld, ist weiß]]. Liefert Map Feld -> 6 Werte. */
  const kinds = (img, view, list) => { const light = boardLight(img, view), who = [], feats = []; for (const [s, white] of list) { const r = cut(img, view, s, big, 0, SHARP); if (r.seen < 0.6) continue; who.push(s); feats.push(traits(big, light, r.tilt, white)); } const p = feats.length ? compare(feats) : []; return new Map(who.map((s, i) => [s, p[i]])); };
  return { run, look, traits, compare, kinds };
}
