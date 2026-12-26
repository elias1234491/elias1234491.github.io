// Deutet ein Brettbild: Was hat sich gegenüber der bekannten Stellung geändert, und bewegt sich gerade etwas?
import { explain, posOf, START } from './tracker.js';

/** s: { model, ref } mit ref = übliche Übereinstimmung am freien Brett. Merkt sich in s.last das vorige Bild. eye: Blickrichtung aufs Brett. */
export function readBoard(s, view, eye, { fen, maxPlies = 2, back = [], flip = null, sure = false, deep = false, free = 0, extra = [] }) {
  const backs = (n, plies, more = {}) => back.slice(0, n).map((f, i) => ({ fen: f, tag: 'back' + (i + 1), cost: 2 + i * 0.3, plies: plies(i), ...more })), other = flip ? [{ fen: flip, tag: 'flip', cost: 3.5, plies: 1 }] : [];
  // Zuerst immer schnell: höchstens zwei verpasste Halbzüge und das, was der letzte gründliche Blick gefunden hat
  let all = explain(view, s.model, fen, { maxPlies, extra }); const b = all[0];
  // Ein klarer, sauberer Zug braucht den Vergleich mit früheren Stellungen nicht
  const plain = !sure && b.moves.length === 1 && !b.tag && b.margin > 6 && b.misfit[0] < 1.3 && b.misfit[2] < 1 && b.quality > 0.9 * s.ref;
  if (!plain && (back.length || flip) && (sure || b.moves.length || b.misfit[0] >= 1.3)) all = explain(view, s.model, fen, { maxPlies, extra, roots: [...backs(2, (i) => i + 1), ...other] });
  if (deep && !plain && (all[0].misfit[0] >= 1.3 || all[0].tag)) {
    // Gründlich: mehrere verpasste Züge, falsch gelesene Züge weiter zurück, neu aufgebaute Partie (auch mit vertauschten Seiten), freie Umstellungen.
    // Passt fast gar nichts, liegt eine Hand darüber oder das Gitter sitzt falsch: Dann hilft langes Suchen nicht, nur die Grundstellung wird geprüft.
    const poor = all[0].quality < 0.25 * s.ref, fresh = [{ fen: START, tag: 'wende', cost: 4, plies: 3, turn: true }]; // dreh: Jemand hat das Brett mitten in der Partie umgedreht
    if (posOf(fen) !== posOf(START)) fresh.push({ fen: START, tag: 'neu', cost: 4, plies: 3 }, { fen, tag: 'dreh', cost: 3, plies: 2, turn: true });
    if (poor) for (const f of fresh) f.plies = 0;
    all = explain(view, s.model, fen, poor ? { maxPlies: 1, roots: [...backs(8, () => 0), ...fresh] } : { maxPlies: 5, beam: 24, roots: [...backs(8, (i) => (i < 4 ? 4 : 5), { width: 10 }), ...other, ...fresh], free });
    // Passt eine andere Ausgangsstellung viel besser, von dort aus auch die ersten Züge suchen
    if (poor && all[0].tag) { const t = all[0], root = [...backs(8, () => 3), ...fresh.map((f) => ({ ...f, plies: 3 }))].filter((x) => x.tag === t.tag); all = explain(view, s.model, fen, { maxPlies: 1, roots: root }); }
  }
  // Felder, die nicht im Bild sind: Dort kann niemand etwas gesehen haben
  const pos = posOf(fen), hidden = []; for (let q = 0; q < 64; q++) { const m = view.mask(q, pos[q] === '.' ? 'p' : pos[q].toLowerCase()); let n = 0; for (const k of m) if (view.feat[k * 4] >= 0) n++; if (n < m.length * 0.6) hidden.push(q); }
  return { best: all.slice(0, 4), deep, quality: all[0].quality / s.ref, hidden, moving: stir(s, view, eye) };
}

const EVERY = Array.from({ length: 64 }, (_, i) => i);
/** Welche Felder sehen anders aus als im vorigen Bild? Eine Hand bewegt sich immer ein wenig, ein stehendes Brett nicht. */
export function stir(s, view, eye) {
  const sum = new Float32Array(192), n = new Float32Array(64), F = view.feat; for (let k = 0; k < view.square.length; k++) { const q = view.square[k]; if (q > 63 || F[k * 4] < 0) continue; n[q]++; for (let c = 0; c < 3; c++) sum[q * 3 + c] += F[k * 4 + c]; }
  const now = sum.map((v, i) => v / (n[(i / 3) | 0] || 1)), was = s.last; s.last = { now, n, eye }; if (!was) return EVERY;
  // Bewegt sich der Kopf, verdecken die Figuren andere Stellen: Das ist keine Hand. Je größer der Blickwinkel dazwischen, desto großzügiger.
  const slack = 1 + Math.min(2, Math.hypot(...eye.map((x, i) => x - was.eye[i])) / 0.05);
  // Belichtung herausrechnen: Der übliche Unterschied aller Felder ist keine Bewegung
  const both = EVERY.filter((q) => n[q] > 20 && was.n[q] > 20), d = both.map((q) => now[q * 3] / (was.now[q * 3] || 1)); if (d.length < 20) return EVERY; const g = d.sort((a, b) => a - b)[d.length >> 1];
  return both.filter((q) => Math.abs(now[q * 3] / g - was.now[q * 3]) > 11 * slack || Math.abs(now[q * 3 + 1] - was.now[q * 3 + 1]) + Math.abs(now[q * 3 + 2] - was.now[q * 3 + 2]) > 0.13 * slack);
}
