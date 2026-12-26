// Der Schiedsrichter: führt die Partie und entscheidet, wann ein gelesenes Bild als Zug gilt. Kennt weder Kamera noch Brille, darum gut prüfbar.
// Oberste Regel: Es gibt keine Sackgasse. Passt etwas nicht, sucht er immer gründlicher, bis Brett und Partie wieder übereinstimmen.
import { Chess, validateFen } from '../vendor/chess.js';
import { posOf, START, hangs } from './tracker.js';

export { START };
export const place = (fen) => fen.split(' ')[0];
const MARGIN = 2, QUALITY = 0.45, FILES = 'abcdefgh', sq = (i) => FILES[i & 7] + ((i >> 3) + 1), NAMES = { p: 'Bauer', n: 'Springer', b: 'Läufer', r: 'Turm', q: 'Dame', k: 'König' };
export const flipped = (fen) => { const p = fen.split(' '); p[1] = p[1] === 'w' ? 'b' : 'w'; p[3] = '-'; const f = p.join(' '); return validateFen(f).ok ? f : null; };

export class Referee {
  constructor() { this.older = []; this.usual = 1; this.over = false; this.rejected = new Map(); this.start(START); }
  start(fen) { this.older = []; this.game = new Chess(fen); this.startFen = fen; this.rejected.clear(); this.fresh(); }
  /** Neues Hinsehen: alles vergessen, was sich auf die letzten Bilder bezieht. Die Partie bleibt. */
  fresh() { this.seen = this.doubt = null; this.stuckAt = this.stirAt = this.calmAt = this.calmN = this.vague = this.looks = this.offAt = this.paleAt = 0; this.learn = false; this.deepNext = 0; this.found = []; this.votes = this.hunch = null; this.#recount(); }
  #recount() { this.tally = { all: 0, by: new Map() }; }
  /** Zug zurücknehmen und nicht gleich wieder erkennen. Nach einem Neubeginn geht es zur Stellung davor. */
  undo() {
    const no = this.game.fen(); if (!this.game.undo()) { const f = this.older.shift(); if (!f) return; const rest = this.older; this.game = new Chess(f); this.startFen = f; this.older = rest; }
    this.reject(no); this.over = false;
  }
  /** Eine ungewöhnliche Änderung in Worten, für die Nachfrage. */
  tell(c) { const l = c.changes.slice(0, 3).map((x) => (x.to < 0 ? `${NAMES[x.piece.toLowerCase()]} auf ${sq(x.from)} ist weg` : `${NAMES[x.piece.toLowerCase()]} ${sq(x.from)} nach ${sq(x.to)}`)); return 'Ich sehe: ' + l.join(', ') + (c.changes.length > 3 ? ' und mehr.' : '.'); }
  /** Vom Menschen bestätigt. */
  accept(c) { return this.#take(c, null); }
  reject(fen) { this.rejected.set(place(fen), 0); this.seen = this.doubt = null; }
  /** Sofort gründlich nachsehen. */
  hurry() { this.stuckAt = -1e9; this.deepNext = 0; this.rejected.clear(); }
  /** Die Stellungen vor den letzten Zügen, neueste zuerst, auch über einen Neubeginn hinweg. */
  #before() { return [...this.game.history({ verbose: true }).map((m) => m.before).reverse(), ...this.older].slice(0, 8); }
  /** Partie durch eine andere Stellung ersetzen, aber den Weg zurück merken. */
  #replace(fen) { this.older = [this.game.fen(), ...this.#before()].slice(0, 8); this.game = new Chess(fen); this.startFen = fen; }

  /** Was soll der Bildleser als Nächstes prüfen? */
  plan(now) {
    const fen = this.game.fen(), stuck = this.stuckAt ? now - this.stuckAt : 0; this.looks++;
    // Gründlich suchen dauert. Darum höchstens ein Drittel der Zeit dafür nehmen, dazwischen nur prüfen, ob das Gefundene noch passt.
    const deep = stuck > (this.over ? 400 : 700) && now >= this.deepNext;
    return { fen, maxPlies: this.vague > 4 ? 3 : 2, back: this.#before(), flip: this.game.inCheck() ? null : flipped(fen), sure: this.doubt === fen, deep, free: !deep ? 0 : stuck > 6000 ? 6 : stuck > 2000 ? 2 : 0, extra: deep ? [] : this.found };
  }

  /** Wer am Zug ist, bestimmt nur der Mensch oder ein echter Zug. Liefert false, wenn das nicht geht (der andere König stünde im Schach). */
  setTurn(color) {
    if (this.game.turn() === color) return true; const f = flipped(this.game.fen()); if (!f || hangs(f)) return false; this.#replace(f); this.fresh(); this.over = false; return true;
  }
  /** Was sagt das Figuren-Netz zu dieser Änderung? Mittel der letzten Bilder, die dasselbe zeigen. null: Es gibt kein Urteil. */
  #eye(key, b) {
    if (!b.net) return null; if (this.votes?.key !== key) this.votes = { key, list: [] }; const l = this.votes.list; if (!b.net.covered) { l.push(b.net); if (l.length > 4) l.shift(); }
    return { covered: b.net.covered, n: l.length, v: l.length ? l.reduce((x, y) => x + y.least, 0) / l.length : 0, mean: l.length ? l.reduce((x, y) => x + y.mean, 0) / l.length : 0, low: l.length ? Math.min(...l.map((x) => x.least)) : 0 };
  }

  /**
   * Ein gelesenes Bild. Antwort: { text, good } für die Anzeige, dazu je nach Lage
   * take: { text, tag } ein Zug wurde übernommen, idle: alles wie bekannt, learn: Farben nachlernen (Gewicht), ask: Kandidaten zur Auswahl, soon: gleich noch einmal hinsehen.
   */
  hear(r, now, ms = 100) {
    if (r.deep) { this.deepNext = now + Math.max(500, 2 * ms); this.found = r.best.slice(0, 3).filter((c) => c.moves.length > 2 || (c.tag && c.tag !== 'halb')); }
    const b = r.best[0], fen = this.game.fen(), [w1, w2, w3, w4] = b.misfit, usual = Math.min(1, this.usual), half = b.tag === 'halb', news = !half && !!(b.moves.length || b.tag);
    // Wie gut passt ein freies Brett üblicherweise? Mit einer Hand im Bild passt nichts richtig, auch wenn ein Zug zufällig vorn liegt.
    const clean = w1 < 1.6 && w3 < 1.2, even = w1 - w4 < 0.9, there = b.arrival >= 2 && b.overLifted >= 2, free = r.quality > 0.86 * usual;
    // Bewegt sich etwas dort, wo gezogen wurde, oder an vielen Stellen? Ein paar Felder am Rand (Schatten, die andere Hand) stören nicht.
    const was = posOf(fen), diff = new Set(); for (let i = 0; i < 64; i++) if (was[i] !== b.pos[i]) diff.add(i); const m = r.moving, calm = m.length <= 2 || (news && clean && m.length <= 7 && !m.some((i) => diff.has(i)));
    if (calm) { if (!this.calmN++) this.calmAt = now; } else { this.calmN = 0; this.stirAt = now; this.#recount(); }
    const rest = this.calmN >= 4 && now - this.calmAt > 900, strong = b.margin >= 5 && b.overLifted >= 5 && b.arrival >= 4 && w1 < 1.35 && w3 < 1.05 && r.quality > 0.92 * usual;
    if (!calm || half || (!news && clean && free)) this.stuckAt = 0; else this.stuckAt ||= now; const stuck = this.stuckAt ? now - this.stuckAt : 0;
    const say = (text, more = {}) => ({ text, good: true, ...more }), wait = () => { this.vague++; return say(now - this.stirAt < 900 ? 'Du ziehst gerade …' : this.over ? 'Stell neu auf, dann geht es weiter' : stuck > 5000 ? 'Unklar bei ' + b.where.map(sq).join(' und ') : 'Ich schaue genau hin …'); };
    // Das Netz sieht einen erlaubten Zug, und zwar mehrmals hintereinander, ohne Hand davor. Das gilt auch, wenn die Farben gerade nicht passen.
    const g = r.guess; if (g && calm && !r.covered && g.margin > 2 && !this.rejected.has(place(g.fen)) && !this.#mayCastle(g)) {
      this.hunch = this.hunch?.fen === g.fen ? { ...this.hunch, n: this.hunch.n + 1 } : { fen: g.fen, n: 1, at: now }; const same = !b.tag && place(b.fen) === place(g.fen);
      if (this.hunch.n >= (same ? 2 : g.moves.length > 1 ? 6 : 4) && now - this.calmAt > (same ? 200 : 900)) return this.#take({ ...g, tag: '', from: fen }, null);
    } else if (!g) this.hunch = null;
    // Alle Felder passen gleichmäßig schlecht: Das Licht ist auf einmal ganz anders. Farben neu lernen, die Partie bleibt.
    if (r.quality < 0.5 && calm && w1 < 2.3 && w1 - w4 < 0.7) { if (now - (this.paleAt ||= now) > 2500) { this.paleAt = 0; return { text: 'Ich lerne das Licht neu …', good: false, relearn: true }; } } else this.paleAt = 0;
    // Seit vielen Sekunden Ruhe, aber fast kein Feld passt: Dann sitzt das Gitter falsch. Brett neu suchen, die Partie bleibt.
    if (r.quality < 0.4 && calm) { if (now - (this.offAt ||= now) > 9000) { this.offAt = 0; return { text: 'Ich suche dein Brett neu …', good: false, search: true }; } } else this.offAt = 0;
    if (r.quality < QUALITY && !(rest && b.margin >= MARGIN)) { this.seen = null; return wait(); }
    if (r.hidden.length > 10 || (news && r.hidden.some((i) => diff.has(i)))) return say('Schau etwas tiefer aufs Brett', { good: false });
    if (half) { this.seen = null; return say(calm && b.margin >= 1.5 ? 'Rochade: Jetzt noch den Turm' : 'Du ziehst gerade …', { soon: true }); }
    if (!news) {
      this.seen = null; if (this.doubt === fen && b.margin >= 4 && clean) this.doubt = null; if (!clean && b.margin < MARGIN) return wait();
      this.vague = 0; this.rejected.clear(); this.#recount(); let learn = 0;
      // Farben nur am ruhigen Brett nachlernen, mit Hand im Bild würde sich Falsches einprägen. Passt das Bild überall gleichmäßig schlechter, liegt
      // es am Licht. Passen nur ein, zwei Felder nicht, fehlt ein Zug: dann nichts lernen.
      if (calm && ((clean && free) || (rest && w1 - w4 < 0.7 && w2 - w4 < 0.4))) { this.usual = 0.7 * this.usual + 0.3 * Math.min(1, r.quality); if (this.learn || !free) learn = free ? 0.2 : 0.12; this.learn = false; this.stuckAt = 0; }
      return stuck > 5000 && this.stuckAt ? wait() : say(this.over ? 'Stell neu auf, dann geht es weiter' : 'Live: ich sehe dein Brett', { idle: true, learn });
    }
    const key = place(b.fen) + (b.turn ? '/' : ''); if (this.rejected.has(key)) { const t = this.rejected.get(key) || now; if (now - t > 15000) this.rejected.delete(key); else this.rejected.set(key, t); return say('Live: ich sehe dein Brett'); }
    // Das Netz erkennt Figuren an ihrer Form. Sieht es die Änderung nicht, war es Schatten, Arm oder Wackeln: dann gibt es keinen Zug.
    const eye = this.#eye(key, b); if (eye?.covered) { this.seen = null; return say('Du ziehst gerade …', { soon: true }); }
    // Steht eine Figur davor, ist das Netz unsicher. Passen dafür alle Farben makellos, genügt es, wenn es nicht widerspricht.
    const vivid = b.margin > 6 && b.arrival > 6 && b.overLifted > 6 && w1 < 1.1 && w3 < 0.95 && r.quality > 0.93 * usual;
    if (eye && (vivid ? eye.v < -0.5 && eye.mean < 0.3 : eye.v < (b.tag ? 1 : 0.4))) { if (!calm) this.seen = null; this.vague++; if (stuck > 4000 && eye.n >= 4 && eye.v < -1.5) this.seen = null; return say(stuck > 1500 ? 'Live: ich sehe dein Brett' : 'Ich schaue genau hin …', { soon: true, unsure: stuck > 6000 }); }
    const known = eye && (vivid ? eye.v > -0.3 || eye.mean > 0.8 : eye.v > 2.2 && eye.low > 0.8);
    // Alle 64 Felder passen makellos und genau ein Zug erklärt das Bild: Dann ist keine Hand mehr da, ein Blick genügt
    if (!b.tag && b.moves.length === 1 && b.margin > 10 && b.arrival > 8 && b.overLifted > 8 && w1 < 1 && w3 < 0.8 && r.quality > 0.95 * usual && !r.hidden.length && !this.#mayCastle(b)) return this.#take(b, null);
    if (!calm && !(strong && free)) { this.seen = null; this.vague++; return say('Du ziehst gerade …', { soon: true }); }
    this.seen = this.seen?.key === key ? { key, n: this.seen.n + 1 } : { key, n: 1 }; const n = this.seen.n, still = now - this.calmAt; if (!free) this.vague++;
    if (calm) this.#count(key, b); // Verschwundene Figuren (oft liegt nur ein Arm darüber) und große Umstellungen gelten nie von selbst, danach wird gefragt
    const lifted = b.tag === 'frei' && b.changes.some((c) => c.to < 0), big = b.tag === 'frei' && (lifted || b.changes.length > 2);
    // Zweimal hintereinander dasselbe, ohne Hand, Figur angekommen, kein Feld unerklärt: gilt. Alles Ungewöhnliche braucht mehr Bilder und mehr Ruhe,
    // denn eine falsche Stellung ist schlimmer als eine Sekunde Warten.
    // Klar gesehen, und kein anderer Zug kommt in Frage
    if (known && calm && !b.tag && free && b.moves.length === 1 && b.margin >= MARGIN && eye.n >= 2 && n >= 2 + (this.#mayCastle(b) ? 5 : 0) && b.arrival >= 1) return this.#take(b, null);
    // Mehrere Züge verpasst: Das Netz sieht jedes geänderte Feld genau so und sonst nirgends etwas Neues. Dann ist es nicht geraten.
    const bad = r.belief?.bad || [], whole = known && bad.length >= diff.size - 1 && bad.every((i) => diff.has(i));
    if (whole && calm && !b.tag && free && clean && b.moves.length > 1 && b.margin >= 1.5 && b.arrival >= 1 && eye.n >= 3 && n >= 3 && still > 800) return this.#take(b, null);
    // Zwei Züge derselben Farbe: Das Brett zeigt es, aber wer dran ist, ändert sich nie ohne Nachfrage
    if (b.tag === 'flip') return say('Hat jemand zweimal gezogen?', { soon: true, ask: there && calm && clean && n >= 5 && still > 2000 && b.margin >= 3 && (!eye || known) });
    if (there && calm) {
      if (b.tag === 'frei') { if (!big && clean && free && b.margin >= 4 && n >= 6 && still > (b.changes.length > 1 ? 5000 : 2500)) return this.#take(b, null); }
      else if (b.tag) { if (b.margin >= 4 && (free && clean ? n >= 3 && still > 500 : free && rest && even && w1 < 2.4 && n >= 8)) return this.#take(b, null); }
      // Je mehr Züge auf einmal fehlen, desto sauberer muss das Bild sein: Sonst ist es geraten
      else if (b.moves.length > 2) { if (free && clean && w1 < 1.35 && b.margin >= 2 * b.moves.length && n >= 2 + b.moves.length && still > 1200) return this.#take(b, null); }
      else if (free && clean && b.margin >= MARGIN && n >= (b.moves.length > 1 ? 3 : 2) + (r.quality < 0.93 * usual ? 2 : 0) + (this.#mayCastle(b) ? 5 : 0)) return this.#take(b, null);
      // Knappe Fälle: mehr Bilder, danach weiter unter Beobachtung
      else if (n >= (b.moves.length > 1 ? 6 : 4) && free && ((b.margin >= 0.7 && w1 < 1.9 && w3 < 1.3) || (rest && b.margin >= MARGIN && w1 < 2.4 && even))) return this.#take(b, b.fen);
      else if (b.moves.length === 1 && free && this.#sure(key)) return this.#take(b, b.fen);
      // Das Bild passt schlechter als eben noch: Wahrscheinlich liegt ein Arm darüber, der nur wie ein Zug aussieht. Lange warten, vorher nachfragen.
      else if (b.moves.length === 1 && still > 9000 && n >= 15 && b.margin >= 5 && r.quality > 0.6 * usual && (even || this.#sure(key))) return this.#take(b, b.fen);
    }
    return say(lifted && still > 1200 ? 'Figur in der Hand? Ich warte' : stuck > 5000 ? 'Unklar bei ' + b.where.map(sq).join(' und ') : 'Zug erkannt, ich prüfe …', { soon: true, ask: there && calm && (big ? n >= 10 && still > 10000 && clean && b.margin >= 4 : n >= (free ? 14 : 10) && still > 3500 && !b.tag) });
  }

  /** Mitzählen, was die ruhigen Bilder seit der letzten Bewegung zeigen. */
  #count(key, b) { const t = this.tally; t.all++; const c = t.by.get(key) || { n: 0, margin: 0, w: [0, 0, 0], arrival: 0 }; c.n++; c.margin += Math.min(10, b.margin); c.arrival += Math.min(10, b.arrival); for (let i = 0; i < 3; i++) c.w[i] += b.misfit[i]; t.by.set(key, c); }
  /** Ein Feld bleibt unklar (Schatten, ungewohnter Blickwinkel), aber fast alle ruhigen Bilder zeigen denselben Zug. */
  #sure(key) { const t = this.tally, c = t.by.get(key), m = (x) => x / c.n; if (c.n < 7 || c.n < 0.75 * t.all) return false; const clear = m(c.margin) > 8 && m(c.arrival) > 8;
    return m(c.margin) > 3 && m(c.arrival) > 2 && m(c.w[0]) < (clear ? 3.4 : 2.8) && m(c.w[1]) < (clear ? 3 : 1.8) && m(c.w[2]) < (clear ? 2.4 : 1.5); }
  /** Turm neben den König: Vielleicht wird das gerade eine Rochade. Dann kurz abwarten. */
  #mayCastle(b) { const w = this.game.turn() === 'w', r = w ? '1' : '8', m = b.moves[0]; if (b.moves.length !== 1 || !/^R[fd][18]$/.test(m) || m[2] !== r) return false; return this.game.moves().some((x) => x.replace(/[+#]/, '') === (m[1] === 'f' ? 'O-O' : 'O-O-O')); }

  /** Erkannte Änderung übernehmen. tag sagt, von welcher Stellung aus sie zählt. */
  #take(b, doubt) {
    const t = b.tag, says = (l) => l.map(de).join(', '), white = this.game.turn() === 'b'; let text = null;
    if (t === 'neu' || t === 'wende') { this.#replace(START); text = (t === 'neu' ? 'Neue Partie.' : 'Neue Partie, Seiten getauscht.') + (b.moves.length ? ' Gesehen: ' + says(b.moves) : ''); }
    else if (t === 'dreh') text = 'Brett gedreht.' + (b.moves.length ? ' Gesehen: ' + says(b.moves) : '');
    else if (t === 'recht') this.#replace(b.from);
    else if (t === 'flip') { this.#replace(b.from); text = `${white ? 'Weiß' : 'Schwarz'} hat zweimal gezogen. Jetzt ist ${white ? 'Schwarz' : 'Weiß'} dran.`; }
    else if (t === 'frei') {
      this.#replace(b.fen); const c = b.changes[0], name = NAMES[c.piece.toLowerCase()];
      text = b.changes.length > 1 ? 'Stellung neu gelesen, ich mache damit weiter.' : c.to < 0 ? `${name} auf ${sq(c.from)} ist weg. Ich mache damit weiter.` : `${name} ${sq(c.from)} nach ${sq(c.to)}: kein erlaubter Zug. Ich mache trotzdem weiter.`;
    } else if (t) {
      // Zurück zu einer früheren Stellung, notfalls über den Neubeginn hinweg
      const k = +t.slice(4), have = this.game.history().length; if (k <= have) for (let i = 0; i < k; i++) this.game.undo(); else { const rest = this.older.slice(k - have); this.game = new Chess(b.from); this.startFen = b.from; this.older = rest; }
      text = b.moves.length ? 'Korrigiert: ' + says(b.moves) : 'Zug zurückgenommen.';
    }
    this.play(b.moves); this.doubt = doubt; this.over = false; return { text: 'Live: ich sehe dein Brett', good: true, soon: true, take: { tag: t, text: text || 'Gesehen: ' + says(b.moves), odd: t === 'frei' } };
  }
  play(moves) { for (const m of moves) this.game.move(m); this.seen = this.doubt = null; this.vague = this.stuckAt = 0; this.learn = true; this.found = []; this.hunch = null; this.#recount(); }
}
/** Züge auf Deutsch: Springer = S, Läufer = L, Turm = T, Dame = D. */
export const de = (san) => san.replace(/[NBRQ]/g, (c) => ({ N: 'S', B: 'L', R: 'T', Q: 'D' })[c]);
