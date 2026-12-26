// Verfolgt die Partie: welcher legale Zug (oder welche Zugfolge) erklärt das neue Kamerabild am besten?
import { Chess } from '../vendor/chess.js';
import { Scorer } from './vision.js';

/** Stellung als 64 Zeichen, a1..h8. */
export function posOf(fen) {
  const out = new Array(64).fill('.');
  fen.split(' ')[0].split('/').forEach((row, r) => { let f = 0; for (const c of row) { if (c >= '1' && c <= '8') f += +c; else out[(7 - r) * 8 + f++] = c; } });
  return out.join('');
}

/**
 * Sucht die beste Zugfolge mit 0..maxPlies Halbzügen ab `fen`.
 * Liefert die Kandidaten sortiert, jeweils { moves:[san...], fen, score, margin }.
 */
export function explain(view, model, fen, { maxPlies = 4, beam = 40, plyCost = 12 } = {}) {
  const start = posOf(fen), sc = new Scorer(view, model, start), base = sc.score(start);
  // Mittlere Feldgröße in Bildpunkten: macht die Punktzahl unabhängig von der Auflösung
  const unit = view.floor.reduce((n, v) => n + (v < 4), 0) / 64;
  const seen = new Map([[start, { moves: [], fen, score: 0 }]]);
  let front = [{ moves: [], fen, score: 0 }], bestPrev = 0;
  for (let ply = 1; ply <= maxPlies; ply++) {
    const next = [];
    for (const node of front) {
      const g = new Chess(node.fen);
      for (const m of g.moves({ verbose: true })) {
        if (m.promotion && m.promotion !== 'q') continue; // Umwandlung: erst mal Dame, lässt sich korrigieren
        const f = m.after, p = posOf(f), s = (sc.score(p) - base) / unit * 10 - plyCost * 0.1 * ply;
        const old = seen.get(p);
        const cand = { moves: [...node.moves, m.san], fen: f, score: s };
        if (!old || s > old.score + 1e-6) { seen.set(p, cand); next.push(cand); }
      }
    }
    next.sort((a, b) => b.score - a.score);
    front = next.slice(0, beam);
    if (!front.length) break;
    // Abbrechen, wenn weitere Züge nichts mehr erklären
    if (ply >= 2 && front[0].score < bestPrev + 0.5) break;
    // Schon nach einem Halbzug aufhören darf man nur, wenn die alte Stellung überall noch sauber passt
    if (ply === 1 && front[0].score < -0.6 && sc.misfit(start)[0][0] < 1.25) break;
    bestPrev = Math.max(bestPrev, front[0].score);
  }
  const all = [...seen.values()].sort((a, b) => b.score - a.score);
  all.forEach((c, i) => { c.margin = i === 0 ? c.score - (all[1]?.score ?? -99) : 0; });
  all[0].quality = sc.quality(posOf(all[0].fen));
  // Steht die gezogene Figur wirklich auf dem Zielfeld, oder ist sie nur vom alten Feld verschwunden (in der Hand)?
  all[0].arrival = 99;
  if (all[0].moves.length) {
    const p = posOf(all[0].fen), full = sc.score(p), g = new Chess(fen);
    for (const s of all[0].moves) { const m = g.move(s), i = 'abcdefgh'.indexOf(m.to[0]) + (m.to[1] - 1) * 8; if (p[i] !== '.') all[0].arrival = Math.min(all[0].arrival, (full - sc.score(p.slice(0, i) + '.' + p.slice(i + 1))) / unit * 10); }
  }
  // Größter Rivale: eine Figur ist nur angehoben (vom aktuellen Stand oder nach dem ersten Zug der Folge)
  const bestRaw = sc.score(posOf(all[0].fen)); let lifted = -1e9;
  const bases = [start]; if (all[0].moves.length > 1) { const g = new Chess(fen); g.move(all[0].moves[0]); bases.push(posOf(g.fen())); }
  for (const p of bases) for (let i = 0; i < 64; i++) if (p[i] !== '.') lifted = Math.max(lifted, sc.score(p.slice(0, i) + '.' + p.slice(i + 1)));
  all[0].overLifted = (bestRaw - lifted) / unit * 10;
  all[0].misfit = sc.misfit(posOf(all[0].fen)).slice(0, 4).map((x) => x[0]);
  return all;
}

export { Chess };
