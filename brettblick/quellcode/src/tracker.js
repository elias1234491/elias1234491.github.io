// Verfolgt die Partie: welcher legale Zug (oder welche Zugfolge) erklärt das neue Kamerabild am besten?
import { Chess, validateFen } from '../vendor/chess.js';
import { Scorer } from './vision.js';

export const START = new Chess().fen();
/** Stellung als 64 Zeichen, a1..h8. */
export function posOf(fen) {
  const out = new Array(64).fill('.');
  fen.split(' ')[0].split('/').forEach((row, r) => { let f = 0; for (const c of row) { if (c >= '1' && c <= '8') f += +c; else out[(7 - r) * 8 + f++] = c; } });
  return out.join('');
}

const turnedPos = (p) => [...p].reverse().join('');
/**
 * Sucht die beste Erklärung für das Bild: eine Zugfolge mit 0..maxPlies Halbzügen ab `fen`.
 * roots: weitere Ausgangsstellungen [{ fen, cost, plies, tag, turn }], zum Beispiel die Stellung vor dem letzten Zug. So fällt auf, wenn der
 * letzte Zug falsch gelesen, zurückgenommen oder zweimal von derselben Farbe gespielt wurde. turn: Die Figuren stehen andersherum auf dem Brett.
 * free: Erklärt kein erlaubter Zug das Bild, dürfen bis zu so viele Figuren beliebig versetzt oder weggenommen sein (tag 'frei').
 * extra: Kandidaten vom letzten gründlichen Suchen. Sie noch einmal zu prüfen geht schnell.
 * Liefert die Kandidaten sortiert, jeweils { moves:[san...], fen, from, tag, pos, score, margin }. pos ist, was auf dem Brett steht.
 */
export function explain(view, model, fen, { maxPlies = 4, beam = 16, plyCost = 12, roots = [], free = 0, extra = [] } = {}) {
  const start = posOf(fen), sc = new Scorer(view, model, start), base = sc.from(start);
  // Mittlere Feldgröße in Bildpunkten: macht die Punktzahl unabhängig von der Auflösung
  const unit = view.floor.reduce((n, v) => n + (v < 4), 0) / 64, pts = (p) => (sc.near(p) - base) / unit * 10;
  const seen = new Map([[start, { moves: [], fen, from: fen, tag: '', pos: start, score: 0 }]]), add = (c) => { const o = seen.get(c.pos); if (o && c.score <= o.score + 1e-6) return false; seen.set(c.pos, c); return true; };
  const grow = ({ fen: from, tag, cost, plies, width = 8, turn = false }) => {
    const at = turn ? (f) => turnedPos(posOf(f)) : posOf, p0 = at(from), first = { moves: [], fen: from, from, tag, pos: p0, turn, score: tag ? pts(p0) - cost : 0 }; if (tag && tag !== 'flip') add(first);
    let front = [first], bestPrev = tag ? first.score : 0;
    for (let ply = 1; ply <= plies; ply++) {
      const next = [];
      for (const node of front) {
        const g = new Chess(node.fen);
        for (const m of g.moves({ verbose: true })) {
          if (m.promotion && m.promotion !== 'q') continue; // Umwandlung: erst mal Dame, lässt sich korrigieren
          const p = at(m.after), c = { moves: [...node.moves, m.san], fen: m.after, from, tag, pos: p, turn, score: pts(p) - cost - plyCost * 0.1 * ply }; if (add(c)) next.push(c);
        }
      }
      next.sort((a, b) => b.score - a.score); front = next.slice(0, width); if (!front.length) break;
      // Abbrechen, wenn weitere Züge nichts mehr erklären
      if (ply >= 2 && front[0].score < bestPrev + 0.5) break;
      // Schon nach einem Halbzug aufhören darf man nur, wenn die alte Stellung überall noch sauber passt
      if (!tag && ply === 1 && front[0].score < -0.6 && sc.misfit(start)[0][0] < 1.25) break;
      // Ein einzelner Zug erklärt das ganze Bild sauber: Weitere Züge durchzuprobieren kostet nur Zeit
      if (!tag && ply === 1 && front[0].score > 4 && sc.misfit(front[0].pos)[0][0] < 1.15) break;
      bestPrev = Math.max(bestPrev, front[0].score);
    }
  };
  grow({ fen, tag: '', cost: 0, plies: maxPlies, width: beam }); for (const r of roots) grow(r);
  // Rochade: Menschen setzen erst den König, dann den Turm. Den Zwischenschritt kennen, damit er nicht als Hand oder falscher Zug gilt.
  // Und erlauben, wenn König und Turm daheim stehen, auch falls das Recht dazu durch eine Fehllesung verloren ging.
  for (const c of castles(fen)) {
    const half = [...start]; half[c.to] = half[c.king]; half[c.king] = '.'; const p = half.join(''); add({ moves: [], fen, from: fen, tag: 'halb', pos: p, score: pts(p) - 1.5 });
    if (c.fix) { const m = new Chess(c.fix).move(c.san), q = posOf(m.after); add({ moves: [c.san], fen: m.after, from: c.fix, tag: 'recht', pos: q, score: pts(q) - 3 }); }
  }
  for (const { moves, fen: f, from, tag, pos, turn, changes, cost } of extra) add({ moves, fen: f, from, tag, pos, turn, changes, cost, score: pts(pos) - cost });
  let all = [...seen.values()].sort((a, b) => b.score - a.score);
  if (free && sc.misfit(all[0].pos)[0][0] > 1.3) { const f = rearrange(pts, start, fen, free); if (f && !seen.has(f.pos)) all = [...all, f].sort((a, b) => b.score - a.score); }
  const top = all[0], won = top.pos; top.margin = top.score - (all[1]?.score ?? -99); for (const c of all.slice(1)) c.margin = 0;
  top.quality = sc.quality(won);
  // Steht die gezogene Figur wirklich auf dem Zielfeld, oder ist sie nur vom alten Feld verschwunden (in der Hand)?
  const full = sc.near(won), without = (p, i) => sc.near(p.slice(0, i) + '.' + p.slice(i + 1)), goals = [];
  if (top.changes) for (const c of top.changes) c.to >= 0 && goals.push(c.to);
  else if (top.moves.length) { const g = new Chess(top.from); for (const s of top.moves) { const m = g.move(s), i = 'abcdefgh'.indexOf(m.to[0]) + (m.to[1] - 1) * 8; goals.push(top.turn ? 63 - i : i); } }
  top.arrival = Math.min(99, ...goals.filter((i) => won[i] !== '.').map((i) => (full - without(won, i)) / unit * 10));
  // Größter Rivale: eine Figur ist nur angehoben (vom aktuellen Stand oder nach dem ersten Zug der Folge)
  let lifted = -1e9; const bases = [start]; if (top.moves.length > 1 && !top.turn) { const g = new Chess(top.from); g.move(top.moves[0]); bases.push(posOf(g.fen())); }
  for (const p of bases) for (let i = 0; i < 64; i++) if (p[i] !== '.') lifted = Math.max(lifted, without(p, i));
  top.overLifted = (full - lifted) / unit * 10;
  for (const c of all.slice(0, 4)) c.cost ??= pts(c.pos) - c.score;
  const odd = sc.misfit(won); top.misfit = odd.slice(0, 4).map((x) => x[0]); top.common = odd[odd.length >> 1]?.[0] ?? 0; top.poor = odd.filter((x) => x[0] > 0.8).length; top.where = [...new Set(odd.slice(0, 4).map((x) => x[1] % 64))].slice(0, 2);
  return all;
}

/** Kein erlaubter Zug passt: Welche wenigen Umstellungen erklären das Bild? Schritt für Schritt die Figur versetzen oder wegnehmen, die am meisten bringt. */
function rearrange(pts, start, fen, most) {
  let p = start, now = 0; const changes = [], put = (q, i, c) => q.slice(0, i) + c + q.slice(i + 1);
  while (changes.length < most) {
    let best = null;
    for (let a = 0; a < 64; a++) {
      const c = p[a]; if (c === '.' || changes.some((x) => x.to === a)) continue; const gone = put(p, a, '.'), v = pts(gone); if (v < now - 4) continue; // steht sicher noch da
      if (c.toLowerCase() !== 'k' && v - 3.5 > (best?.v ?? now + 2)) best = { v: v - 3.5, q: gone, from: a, to: -1, piece: c, took: '.' };
      for (let b = 0; b < 64; b++) {
        const d = p[b]; if (b === a || d.toLowerCase() === 'k' || (d !== '.' && (d < 'a') === (c < 'a'))) continue; const e = c.toLowerCase() === 'p' && (b < 8 || b > 55) ? (c === 'p' ? 'q' : 'Q') : c;
        const q = put(gone, b, e), w = pts(q) - 2; if (w > (best?.v ?? now + 2)) best = { v: w, q, from: a, to: b, piece: c, took: d };
      }
    }
    if (!best) break; p = best.q; now = best.v; changes.push({ from: best.from, to: best.to, piece: best.piece, took: best.took });
  }
  if (!changes.length) return null; const f = fenFor(p, fen, changes); return f && { moves: [], fen: f, from: f, tag: 'frei', pos: p, changes, score: now - 2 };
}
/** Stellung nach freien Umstellungen. Wer zuletzt gezogen hat, ist nicht mehr dran. */
function fenFor(pos, fen, changes) {
  const old = fen.split(' '), white = changes.filter((c) => c.to >= 0 && c.piece < 'a').length, black = changes.filter((c) => c.to >= 0 && c.piece >= 'a').length; let turn = white > black ? 'b' : black > white ? 'w' : old[1], f = '';
  for (let r = 7; r >= 0; r--) { let e = 0; for (let k = 0; k < 8; k++) { const c = pos[r * 8 + k]; if (c === '.') e++; else { if (e) f += e; e = 0; f += c; } } if (e) f += e; if (r) f += '/'; }
  const cr = [...'KQkq'].filter((c) => old[2].includes(c) && (c < 'a' ? pos[4] === 'K' && pos[c === 'K' ? 7 : 0] === 'R' : pos[60] === 'k' && pos[c === 'k' ? 63 : 56] === 'r')).join('') || '-', make = (t) => `${f} ${t} ${cr} - 0 1`;
  if (!validateFen(make(turn)).ok) return null; if (hangs(make(turn)) && !hangs(make(turn === 'w' ? 'b' : 'w'))) turn = turn === 'w' ? 'b' : 'w'; return make(turn);
}
/** Könnte die Seite am Zug den König schlagen? So eine Stellung gibt es im Schach nicht, Stockfish stürzt daran ab. */
export function hangs(fen) { const g = new Chess(fen), t = g.turn(), k = g.findPiece({ type: 'k', color: t === 'w' ? 'b' : 'w' })[0]; return !k || g.isAttacked(k, t); }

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
