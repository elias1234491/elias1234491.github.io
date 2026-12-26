// Verfolgt die Partie: welcher legale Zug (oder welche Zugfolge) erklärt das neue Kamerabild am besten?
import { Chess, validateFen } from '../vendor/chess.js';
import { Scorer } from './vision.js';

/** Stellung als 64 Zeichen, a1..h8. */
export function posOf(fen) {
  const out = new Array(64).fill('.');
  fen.split(' ')[0].split('/').forEach((row, r) => { let f = 0; for (const c of row) { if (c >= '1' && c <= '8') f += +c; else out[(7 - r) * 8 + f++] = c; } });
  return out.join('');
}

/**
 * Sucht die beste Zugfolge mit 0..maxPlies Halbzügen ab `fen`.
 * roots: weitere Ausgangsstellungen [{ fen, cost, plies, tag }], zum Beispiel die Stellung vor dem letzten Zug. So fällt auf, wenn der letzte
 * Zug falsch gelesen, zurückgenommen oder zweimal von derselben Farbe gespielt wurde.
 * Liefert die Kandidaten sortiert, jeweils { moves:[san...], fen, from, tag, score, margin }.
 */
export function explain(view, model, fen, { maxPlies = 4, beam = 16, plyCost = 12, roots = [] } = {}) {
  const start = posOf(fen), sc = new Scorer(view, model, start), base = sc.from(start);
  // Mittlere Feldgröße in Bildpunkten: macht die Punktzahl unabhängig von der Auflösung
  const unit = view.floor.reduce((n, v) => n + (v < 4), 0) / 64;
  const seen = new Map([[start, { moves: [], fen, from: fen, tag: '', score: 0 }]]);
  const grow = (from, tag, cost, plies, width) => {
    const p0 = posOf(from), s0 = tag ? (sc.near(p0) - base) / unit * 10 - cost : 0, first = { moves: [], fen: from, from, tag, score: s0 }; if (tag && tag !== 'flip' && (!seen.has(p0) || seen.get(p0).score < s0)) seen.set(p0, first);
    let front = [first], bestPrev = 0;
    for (let ply = 1; ply <= plies; ply++) {
      const next = [];
      for (const node of front) {
        const g = new Chess(node.fen);
        for (const m of g.moves({ verbose: true })) {
          if (m.promotion && m.promotion !== 'q') continue; // Umwandlung: erst mal Dame, lässt sich korrigieren
          const f = m.after, p = posOf(f), s = (sc.near(p) - base) / unit * 10 - cost - plyCost * 0.1 * ply, old = seen.get(p), cand = { moves: [...node.moves, m.san], fen: f, from, tag, score: s };
          if (!old || s > old.score + 1e-6) { seen.set(p, cand); next.push(cand); }
        }
      }
      next.sort((a, b) => b.score - a.score); front = next.slice(0, width); if (!front.length) break;
      // Abbrechen, wenn weitere Züge nichts mehr erklären
      if (ply >= 2 && front[0].score < bestPrev + 0.5) break;
      // Schon nach einem Halbzug aufhören darf man nur, wenn die alte Stellung überall noch sauber passt
      if (!tag && ply === 1 && front[0].score < -0.6 && sc.misfit(start)[0][0] < 1.25) break;
      // Ein einzelner Zug erklärt das ganze Bild sauber: Weitere Züge durchzuprobieren kostet nur Zeit
      if (!tag && ply === 1 && front[0].score > 4 && sc.misfit(posOf(front[0].fen))[0][0] < 1.15) break;
      bestPrev = Math.max(bestPrev, front[0].score);
    }
  };
  grow(fen, '', 0, maxPlies, beam); for (const r of roots) grow(r.fen, r.tag, r.cost, r.plies, r.width || 8);
  // Rochade: Menschen setzen erst den König, dann den Turm. Den Zwischenschritt kennen, damit er nicht als Hand oder falscher Zug gilt.
  // Und erlauben, wenn König und Turm daheim stehen, auch falls das Recht dazu durch eine Fehllesung verloren ging.
  for (const c of castles(fen)) {
    const half = [...start]; half[c.to] = half[c.king]; half[c.king] = '.'; const p = half.join(''), s = (sc.near(p) - base) / unit * 10 - 1.5; if (!seen.has(p) || seen.get(p).score < s) seen.set(p, { moves: [], fen, from: fen, tag: 'halb', pos: p, score: s });
    if (c.fix) { const g = new Chess(c.fix), m = g.move(c.san), q = posOf(m.after), v = (sc.near(q) - base) / unit * 10 - 3; if (!seen.has(q) || seen.get(q).score < v) seen.set(q, { moves: [c.san], fen: m.after, from: c.fix, tag: 'recht', score: v }); }
  }
  const all = [...seen.values()].sort((a, b) => b.score - a.score);
  all.forEach((c, i) => { c.margin = i === 0 ? c.score - (all[1]?.score ?? -99) : 0; });
  const won = all[0].pos || posOf(all[0].fen); all[0].quality = sc.quality(won);
  // Steht die gezogene Figur wirklich auf dem Zielfeld, oder ist sie nur vom alten Feld verschwunden (in der Hand)?
  all[0].arrival = 99;
  if (all[0].moves.length) {
    const p = posOf(all[0].fen), full = sc.near(p), g = new Chess(all[0].from);
    for (const s of all[0].moves) { const m = g.move(s), i = 'abcdefgh'.indexOf(m.to[0]) + (m.to[1] - 1) * 8; if (p[i] !== '.') all[0].arrival = Math.min(all[0].arrival, (full - sc.near(p.slice(0, i) + '.' + p.slice(i + 1))) / unit * 10); }
  }
  // Größter Rivale: eine Figur ist nur angehoben (vom aktuellen Stand oder nach dem ersten Zug der Folge)
  const bestRaw = sc.near(won); let lifted = -1e9;
  const bases = [start]; if (all[0].moves.length > 1) { const g = new Chess(all[0].from); g.move(all[0].moves[0]); bases.push(posOf(g.fen())); }
  for (const p of bases) for (let i = 0; i < 64; i++) if (p[i] !== '.') lifted = Math.max(lifted, sc.near(p.slice(0, i) + '.' + p.slice(i + 1)));
  all[0].overLifted = (bestRaw - lifted) / unit * 10;
  const odd = sc.misfit(won); all[0].misfit = odd.slice(0, 4).map((x) => x[0]); all[0].where = [...new Set(odd.slice(0, 4).map((x) => x[1] % 64))].slice(0, 2);
  return all;
}

/** Rochaden, die von der Aufstellung her gehen. fix: Stellung mit wiederhergestelltem Recht, falls es fehlt. */
function castles(fen) {
  const f = fen.split(' '), p = posOf(fen), w = f[1] === 'w', r = w ? 0 : 56, K = w ? 'K' : 'k', T = w ? 'R' : 'r', out = []; if (p[r + 4] !== K) return out;
  for (const [san, to, rook, free, right] of [['O-O', 6, 7, [5, 6], w ? 'K' : 'k'], ['O-O-O', 2, 0, [1, 2, 3], w ? 'Q' : 'q']]) {
    if (p[r + rook] !== T || free.some((i) => p[r + i] !== '.')) continue; let fix = null;
    if (!f[2].includes(right)) { const g = [...f]; g[2] = [...'KQkq'].filter((c) => c === right || f[2].includes(c)).join(''); fix = g.join(' '); if (!validateFen(fix).ok) continue; }
    if (new Chess(fix || fen).moves().some((m) => m.replace(/[+#]/, '') === san)) out.push({ san, king: r + 4, to: r + to, fix });
  }
  return out;
}

/**
 * Steht auf dem Brett wirklich diese Stellung? Nur sinnvoll direkt nach model.learn() mit demselben Bild: War ein Feld falsch
 * angenommen, hat das Modell dort Brettfarbe als Figur gelernt (oder umgekehrt) und trennt schlecht.
 * Je Feld: wie viel schlechter würde das Bild ohne die Figur passen, oder mit einer zusätzlichen Figur?
 */
export function checkSetup(view, model, fen) {
  const pos = posOf(fen), sc = new Scorer(view, model, pos), full = sc.score(pos), unit = view.floor.reduce((n, v) => n + (v < 4), 0) / 64, W = view.w, feat = view.feat, out = [];
  for (let s = 0; s < 64; s++) {
    const m = view.mask(s, pos[s] === '.' ? 'p' : pos[s].toLowerCase()); let seen = 0; for (const k of m) if (feat[k * 4] >= 0) seen++;
    const alt = pos[s] === '.' ? ['P', 'p'] : ['.']; out.push({ s, seen: m.length ? seen / m.length : 0, v: Math.min(...alt.map((c) => (full - sc.score(pos.slice(0, s) + c + pos.slice(s + 1))) / unit * 10)) });
  }
  // Helligkeit der weißen und schwarzen Figuren: vertauscht heißt, der Nutzer sitzt auf der anderen Seite
  const lab = view.labels(pos), sum = [0, 0, 0, 0], n = [0, 0, 0, 0]; for (let k = 0; k < lab.length; k++) if (lab[k] < 4 && feat[k * 4] >= 0) { sum[lab[k]] += feat[k * 4]; n[lab[k]]++; }
  return { squares: out, white: sum[2] / n[2], black: sum[3] / n[3] };
}

export { Chess };
