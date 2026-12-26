// Was das Figuren-Netz über die Zeit gesehen hat: je Feld ein Gedächtnis über mehrere Bilder. Daraus entsteht eine ganze Stellung oder ein Urteil über einen Zug.
import { KINDS } from './net.js';
import { hangs, START, posOf } from './tracker.js';
import { Chess, validateFen } from '../vendor/chess.js';

const N = 14, IX = Object.fromEntries([...KINDS].map((c, i) => [c, i])), START_POS = posOf(START), FLOOR = -5;
const groups = (l) => [0, 1, 2].map((g) => { if (!g) return Math.exp(l[0]); let n = 0; for (let k = g * 6 - 5; k < g * 6 + 1; k++) n += Math.exp(l[k]); return n; });
const side = (i) => (i === 0 || i === 13 ? 0 : i < 7 ? 1 : 2);

// Was in echten Partien häufig ist, hilft bei Figuren, die sich ähnlich sehen: Dame und König auf ihren Plätzen, rochierter König, Türme auf der Grundreihe
const USUAL = Array.from({ length: 64 }, () => new Float32Array(13)); for (const [o, home, front] of [[0, 0, 1], [6, 56, 6]]) {
  [4, 2, 3, 5, 6, 3, 2, 4].forEach((k, f) => { USUAL[home + f][o + k] += 0.9; }); for (const f of [6, 2, 1]) USUAL[home + f][o + 6] += f === 6 ? 1.1 : 0.5; for (const f of [3, 4, 5]) USUAL[home + f][o + 4] += 0.6; for (let f = 0; f < 8; f++) USUAL[front * 8 + f][o + 1] += 0.5;
  for (const [f, r] of [[2, 2], [5, 2]]) USUAL[(home ? 7 - r : r) * 8 + f][o + 2] += 0.6;
}
export class Belief {
  constructor() { this.clear(); }
  clear() { this.p = Array.from({ length: 64 }, () => new Float32Array(N)); this.n = new Float32Array(64); this.fresh = new Int32Array(64); this.tick = 0; this.k = Array.from({ length: 64 }, () => new Float32Array(6)); this.kn = new Float32Array(64); this.odd = new Map(); }
  /** Diese Felder haben sich bewegt: Altes dort zählt nicht mehr. */
  forget(list) { for (const s of list) { this.n[s] = this.kn[s] = 0; this.p[s].fill(0); this.k[s].fill(0); } }
  /** Ein Blick. Verdeckte Felder sagen nichts und werden nicht gemerkt. keep: wie viele Bilder höchstens nachwirken. */
  add(look, keep = 6) {
    this.tick++;
    for (const [s, l] of look) {
      if (!l || l[13] > -0.7) continue; const free = Math.log(Math.max(1e-6, 1 - Math.exp(l[13]))), p = this.p[s];
      // Steht hier plötzlich klar etwas anderes, zählt das Alte kaum noch. Sonst dauert es viele Bilder, bis ein Zug ankommt.
      if (this.n[s] > 1) { const a = groups(l), b = groups(p), i = a.indexOf(Math.max(...a)), j = b.indexOf(Math.max(...b)); if (i !== j && a[i] > 0.85 * (a[0] + a[1] + a[2])) { this.n[s] = 1; this.kn[s] = 0; } } const n = Math.min(keep, this.n[s] + 1);
      for (let i = 0; i < 13; i++) p[i] += (Math.max(FLOOR, l[i] - free) - p[i]) / n; this.n[s] = n; this.fresh[s] = this.tick;
    }
  }
  /** Das scharfe Netz sagt, welche Figur es ist. */
  addKinds(m, keep = 10) { for (const [s, q] of m) { const n = Math.min(keep, this.kn[s] + 1), k = this.k[s]; for (let i = 0; i < 6; i++) k[i] += (Math.max(-7, q[i]) - k[i]) / n; this.kn[s] = n; } }
  /** Alle Werte eines Felds: ob und in welcher Farbe etwas dort steht, sagt das schnelle Netz, welche Figur es ist, vor allem das scharfe. */
  all(s) {
    const p = this.p[s], v = Float32Array.from(p.subarray(0, 13)); if (!this.kn[s]) return v; const lse = (a) => { const m = Math.max(...a); return m + Math.log(a.reduce((n, x) => n + Math.exp(x - m), 0)); };
    for (const o of [1, 7]) { const q = [...p.subarray(o, o + 6)], g = lse(q), mix = q.map((x, i) => 0.2 * (x - g) + 0.9 * this.k[s][i]), h = lse(mix); for (let i = 0; i < 6; i++) v[o + i] = g + mix[i] - h; } return v;
  }
  /** Die Farbe ist viel sicherer zu sehen als die Art der Figur. Ein König kann noch so gesucht sein, auf ein Feld der anderen Farbe gehört er nicht. */
  plain(s, v) { if (!this.n[s]) return v; const g = groups(this.p[s]), sum = g[0] + g[1] + g[2]; g.forEach((x, k) => { const l = Math.min(0, Math.log(x / sum + 1e-4) + 2) * 3; if (l) { if (!k) v[0] += l; else for (let i = k * 6 - 5; i < k * 6 + 1; i++) v[i] += l; } }); return v; }
  /** Felder, auf denen etwas steht: [Feld, ist weiß]. */
  men() { const l = []; for (let s = 0; s < 64; s++) if (this.n[s]) { const g = groups(this.p[s]); if (g[0] < g[1] + g[2]) l.push([s, g[1] > g[2]]); } return l; }
  /** Wie sehr spricht das Netz dafür, dass auf Feld s die Figur b statt a steht? Farbe zählt voll, die Art der Figur nur zum Teil. */
  prefer(s, a, b) { return this.like(s, b) - this.like(s, a); }
  like(s, c) {
    const p = this.p[s], i = IX[c]; if (!this.n[s]) return 0; if (!i) return p[0]; let sum = 0; for (let k = i < 7 ? 1 : 7, e = k + 6; k < e; k++) sum += Math.exp(p[k]);
    return Math.max(FLOOR, Math.log(0.75 * sum + 0.25 * Math.exp(p[i]) + 1e-4));
  }
  /** Urteil über eine Stellung gegenüber der bisherigen: kleinster und gesamter Zuspruch auf den geänderten Feldern, dazu wie viele davon gesehen wurden. */
  judge(was, now) { let least = 99, all = 0, seen = 0, n = 0; for (let s = 0; s < 64; s++) if (was[s] !== now[s]) { n++; if (!this.n[s]) { least = Math.min(least, 0); continue; } seen++; const v = this.prefer(s, was[s], now[s]); all += v; least = Math.min(least, v); } return { least: n ? least : 0, all, seen, n }; }
  /**
   * Welcher erlaubte Zug erklärt am besten, was das Netz sieht? Unabhängig von den gelernten Farben, darum auch bei schwierigem Licht zu gebrauchen.
   * Liefert { moves, fen, gain, margin } oder null, wenn nichts klar passt.
   */
  guess(fen, bad) {
    const was = posOf(fen), L = Array.from({ length: 64 }, (_, s) => (this.n[s] ? Object.fromEntries([...'.PNBRQKpnbrqk'].map((c) => [c, this.like(s, c)])) : null)), diff = (p) => { let v = 0; for (let s = 0; s < 64; s++) if (p[s] !== was[s] && L[s]) v += L[s][p[s]] - L[s][was[s]]; return v; };
    const list = [], one = []; for (const m of new Chess(fen).moves({ verbose: true })) { if (m.promotion && m.promotion !== 'q') continue; const pos = posOf(m.after); one.push({ moves: [m.san], fen: m.after, pos, gain: diff(pos) - 0.3 }); } one.sort((a, b) => b.gain - a.gain); list.push(...one);
    if (bad.length > 2) for (const o of one.slice(0, 10)) if (o.gain > 0) for (const m of new Chess(o.fen).moves({ verbose: true })) { if (m.promotion && m.promotion !== 'q') continue; const pos = posOf(m.after); list.push({ moves: [...o.moves, m.san], fen: m.after, pos, gain: diff(pos) - 1.2 }); }
    list.sort((a, b) => b.gain - a.gain); const top = list[0], next = list.find((x) => x !== top && x.pos !== top?.pos); if (!top || top.gain < 4) return null; const j = this.judge(was, top.pos), f = this.fits(top.pos); if (j.seen < j.n || j.least < 1 || f.bad.length) return null;
    return { moves: top.moves, fen: top.fen, pos: top.pos, gain: top.gain, margin: top.gain - (next?.gain ?? -9), least: j.least };
  }
  /** Der Mensch hat diese Stellung bestätigt. Felder, die das Netz trotzdem anders sieht, zählen nicht mehr, bis sich dort etwas ändert. */
  excuse(pos) { this.odd.clear(); for (const s of this.fits(pos).bad) this.odd.set(s, pos[s]); }
  /** Wie gut passt die ganze Stellung? 0 = jedes Feld genau so gesehen, je Feld höchstens FLOOR. */
  fits(pos) { let sum = 0, n = 0, bad = []; for (let s = 0; s < 64; s++) if (this.n[s] && this.odd.get(s) !== pos[s]) { let top = -99; for (const c of '.Pp') top = Math.max(top, this.like(s, c)); const v = this.like(s, pos[s]) - top; sum += v; n++; if (v < -1.2) bad.push(s); } return { mean: n ? sum / n : -9, n, bad }; }

  /**
   * Ganze Stellung lesen. turned: Die Figuren stehen andersherum (Schwarz unten). Liefert { pos, doubt: [{ s, margin, other }], sure, n }.
   * Regeln: je ein König, höchstens acht Bauern, keine Bauern am Rand, nicht mehr Figuren als möglich.
   */
  setup(turned = false) {
    const val = Array.from({ length: 64 }, (_, i) => { const s = turned ? 63 - i : i, v = this.plain(s, this.all(s)); for (let k = 1; k < 13; k++) v[k] += USUAL[i][k]; if (i < 8 || i > 55) v[1] = v[7] = -30; return v; }), seen = (i) => this.n[turned ? 63 - i : i];
    const pick = new Int8Array(64), best = (v, no = []) => { let b = 0, m = -99; for (let k = 0; k < 13; k++) if (!no.includes(k) && v[k] > m) { m = v[k]; b = k; } return b; };
    // Könige zuerst: das Feld, das am ehesten ein König ist, im Vergleich zu allem anderen
    const kings = [6, 12].map((k) => { let b = null; for (let i = 0; i < 64; i++) { if (!seen(i)) continue; const o = val[i][best(val[i], [6, 12])], d = val[i][k] - o; if (!b || d > b.d) b = { i, d }; } return b; });
    for (let i = 0; i < 64; i++) pick[i] = best(val[i], [6, 12]); if (kings[0]) pick[kings[0].i] = 6; if (kings[1]) { if (kings[0]?.i === kings[1].i) { let b = null; for (let i = 0; i < 64; i++) if (i !== kings[0].i && seen(i)) { const d = val[i][12] - val[i][best(val[i], [6, 12])]; if (!b || d > b.d) b = { i, d }; } kings[1] = b; } if (kings[1]) pick[kings[1].i] = 12; }
    const locked = new Set(kings.filter(Boolean).map((k) => k.i));
    // Zu viele von einer Sorte: die unsicherste wird das Nächstbeste
    for (let round = 0; round < 40; round++) {
      const n = new Int32Array(13); for (const k of pick) n[k]++; let over = null;
      for (const o of [0, 6]) { const promo = Math.max(0, n[o + 2] - 2) + Math.max(0, n[o + 3] - 2) + Math.max(0, n[o + 4] - 2) + Math.max(0, n[o + 5] - 1), pawns = n[o + 1]; if (pawns > 8) over = [o + 1]; else if (pawns + promo > 8 || (promo > 0 && this.#unlikely(val, pick, n, o))) over = [2, 3, 4, 5].map((k) => o + k).filter((k) => n[k] > (k === o + 5 ? 1 : 2)); if (over) break; }
      if (!over) break; const full = [...Array(13).keys()].filter((k) => k && k !== 1 && k !== 7 && n[k] >= (k % 6 === 5 ? 1 : 2)); let b = null;
      for (let i = 0; i < 64; i++) if (!locked.has(i) && over.includes(pick[i])) { const k = best(val[i], [6, 12, ...over, ...full]), d = val[i][pick[i]] - val[i][k]; if (!b || d < b.d) b = { i, k, d }; } if (!b) break; pick[b.i] = b.k;
    }
    // Zwei Läufer einer Farbe stehen fast immer auf verschiedenfarbigen Feldern. Und oft hilft ein Tausch: Was zwei Felder zusammen am besten erklärt, zählt.
    const tone = (i) => ((i >> 3) + i) & 1, total = () => { let v = 0; for (let i = 0; i < 64; i++) v += val[i][pick[i]]; for (const b of [3, 9]) { const at = []; for (let i = 0; i < 64; i++) if (pick[i] === b) at.push(i); if (at.length === 2 && tone(at[0]) === tone(at[1])) v -= 1.6; } return v; };
    let now = total(); for (let round = 0; round < 3; round++) { let better = false; for (let i = 0; i < 64; i++) for (let j = i + 1; j < 64; j++) { if (!pick[i] || !pick[j] || pick[i] === pick[j] || (pick[i] < 7) !== (pick[j] < 7)) continue; [pick[i], pick[j]] = [pick[j], pick[i]]; const v = total(); if (v > now + 1e-4) { now = v; better = true; } else [pick[i], pick[j]] = [pick[j], pick[i]]; } if (!better) break; }
    kings.forEach((k, q) => { if (k) k.i = pick.indexOf(q ? 12 : 6); }); locked.clear(); for (const k of kings) if (k) { locked.add(k.i); k.d = val[k.i][pick[k.i]] - val[k.i][best(val[k.i], [6, 12])]; }
    const doubt = []; for (let i = 0; i < 64; i++) { const a = val[i][pick[i]], k = best(val[i], [pick[i]]), m = seen(i) ? a - val[i][k] : 0; if (m < 1.1 && !(locked.has(i) && m > 0.3)) doubt.push({ s: i, margin: m, other: KINDS[k], blind: !seen(i) }); }
    const pos = [...pick].map((k) => KINDS[k]).join(''), first = this.#start(pos, val); let sum = 0; for (let i = 0; i < 64; i++) sum += val[i][pick[i]];
    return { pos: first ? START_POS : pos, doubt: first ? [] : doubt.sort((a, b) => a.margin - b.margin), start: first, kings: kings.every((k) => k && k.d > -3), score: sum, seen: this.n.reduce((n, v) => n + (v > 0), 0), n: Math.min(...this.n), sharp: Math.min(99, ...this.men().map(([s]) => this.kn[s])) };
  }
  // Drei Springer sind möglich, aber selten: nur glauben, wenn der dritte sehr deutlich ist
  #unlikely(val, pick, n, o) { for (let i = 0; i < 64; i++) { const k = pick[i]; if (k > o + 1 && k < o + 6 && n[k] > (k === o + 5 ? 1 : 2)) { const v = [...val[i]].sort((a, b) => b - a); if (v[0] - v[1] < 3.5) return true; } } return false; }
  /** Steht die Grundstellung da? Es zählt nur, wo welche Farbe steht. Welche Figur es ist, folgt daraus. */
  #start(pos, val) { let off = 0; for (let i = 0; i < 64; i++) { const a = side(IX[pos[i]]), b = side(IX[START_POS[i]]); if (a !== b) { const v = val[i], grp = [v[0], Math.max(...v.subarray(1, 7)), Math.max(...v.subarray(7, 13))]; if (grp[a] - grp[b] > 1.5) return false; off++; } } return off <= 2; }
  /** Von welcher Seite schaut Weiß? > 0: wie angenommen, < 0: andersherum. Weiße Figuren stehen meist vorn bei Weiß, Bauern fast immer in Laufrichtung. */
  lean() { let sum = 0; for (let s = 0; s < 64; s++) { if (!this.n[s]) continue; const p = this.p[s], r = (s >> 3) - 3.5; let w = 0, b = 0; for (let k = 1; k < 7; k++) { w += Math.exp(p[k]); b += Math.exp(p[k + 6]); } sum += (b - w) * r; } return sum; }
}

/** Schaut Felder mit dem Netz an und sagt, was es von einer Änderung hält. budget: so viele Millisekunden darf ein Blick kosten. */
export class Eye {
  constructor(net, belief, budget = 55) { this.net = net; this.belief = belief; this.budget = budget; this.at = 0; this.cost = 4; }
  peek(img, view, list, keep) { const t = performance.now(), l = this.net.look(img, view, list); if (l.size) this.cost = this.cost * 0.8 + 0.2 * (performance.now() - t) / l.size; this.belief.add(l, keep); return l; }
  /** Jede Figur in voller Kameraauflösung ansehen. Dauert länger, darum nur zum Ablesen einer ganzen Stellung. */
  sharpen(img, view) { if (this.net.kinds) this.belief.addKinds(this.net.kinds(img, view, this.belief.men())); }
  /** least = schwächstes geändertes Feld in diesem einen Bild, mean = Mittel aller geänderten, covered = eine Hand liegt über einem davon. null: nicht im Bild. */
  verdict(look, was, now) {
    let least = 99, sum = 0, n = 0; const one = new Belief(); one.add(look, 1);
    for (let s = 0; s < 64; s++) if (was[s] !== now[s]) { const l = look.get(s); if (!l) return null; if (l[13] > -0.7) return { covered: true, least: 0, n }; n++; const v = one.prefer(s, was[s], now[s]); sum += v; least = Math.min(least, v); }
    return n ? { covered: false, least, mean: sum / n, n } : null;
  }
  /** Zum gelesenen Bild die Meinung des Netzes holen: erst die Felder, um die es geht, dann reihum ein paar andere. */
  advise(read, img, view, fen) {
    const was = posOf(fen), top = read.best.slice(0, 3), ask = new Set(); for (const c of top) for (let s = 0; s < 64 && ask.size < 12; s++) if (was[s] !== c.pos[s]) ask.add(s);
    for (const s of this.belief.fits(was).bad.slice(0, 8)) ask.add(s); // dort sah es zuletzt anders aus als in der Partie
    const most = Math.max(ask.size, Math.min(16, Math.round(this.budget / this.cost))); for (let i = 0; i < 64 && ask.size < most; i++) ask.add(this.at++ & 63);
    const l = this.peek(img, view, [...ask], 5); for (const c of top) c.net = this.verdict(l, was, c.pos); let n = 0; for (const x of l.values()) if (x && x[13] > -0.7) n++;
    const f = this.belief.fits(was); read.covered = n; read.belief = { bad: f.bad, n: f.n }; read.guess = f.bad.length >= 2 && f.bad.length <= 7 ? this.belief.guess(fen, f.bad) : null;
  }
}

/** Stellung als FEN. Rochaderechte: wenn König und Turm noch zu Hause stehen. */
export function fenOf(pos, turn = 'w') {
  let f = ''; for (let r = 7; r >= 0; r--) { let e = 0; for (let k = 0; k < 8; k++) { const c = pos[r * 8 + k]; if (c === '.') e++; else { if (e) f += e; e = 0; f += c; } } if (e) f += e; if (r) f += '/'; }
  const home = (k, r, a, b) => pos[a] === k && pos[b] === r, cr = (home('K', 'R', 4, 7) ? 'K' : '') + (home('K', 'R', 4, 0) ? 'Q' : '') + (home('k', 'r', 60, 63) ? 'k' : '') + (home('k', 'r', 60, 56) ? 'q' : '') || '-';
  return `${f} ${turn} ${cr} - 0 1`;
}
/** Wer kann überhaupt am Zug sein? Steht ein König im Schach, ist er dran. Liefert 'w', 'b', 'wb' oder '' (unmögliche Stellung). */
export function turns(pos) { return ['w', 'b'].filter((t) => { const f = fenOf(pos, t); return validateFen(f).ok && !hangs(f); }).join(''); }
