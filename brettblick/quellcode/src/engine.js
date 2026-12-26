// Stockfish im Hintergrund, spricht UCI. Es zählt immer nur die neueste Stellung, und wenn er hängt, startet er neu.
export class Engine {
  constructor(url = globalThis.BRETTBLICK?.engine || new URL('../vendor/stockfish-19-lite-single.js', import.meta.url)) { this.url = url; this.#boot(); }
  #boot() {
    this.w?.terminate(); this.job = null; const w = this.w = new Worker(this.url);
    this.ready = new Promise((res, rej) => {
      w.onerror = (e) => rej(new Error('Stockfish lädt nicht: ' + (e.message || '')));
      w.onmessage = (e) => { const l = String(e.data); if (l.startsWith('uciok')) { this.#send('setoption name MultiPV value 3'); this.#send('isready'); } else if (l.startsWith('readyok')) { w.onmessage = (ev) => this.#line(String(ev.data)); w.onerror = () => this.job && this.#hang(this.job); res(); } };
    });
    this.ready.catch(() => {});
    this.#send('uci');
  }
  #send(s) { this.w.postMessage(s); }
  #line(l) {
    const j = this.job; if (!j) return;
    if (l.startsWith('info') && l.includes(' pv ')) {
      const n = (k) => { const m = l.match(new RegExp(` ${k} (-?\\d+)`)); return m ? +m[1] : null; }, i = (n('multipv') || 1) - 1;
      if (/ (lower|upper)bound /.test(l)) return;
      j.lines[i] = { cp: n('cp'), mate: n('mate'), depth: n('depth'), pv: l.split(' pv ')[1].trim().split(' ') };
      if (i === 0 && !this.next) j.onInfo?.(j.lines);
    } else if (l.startsWith('bestmove')) { clearTimeout(j.timer); this.job = null; j.res(this.next ? null : j.lines.filter(Boolean)); this.#go(); }
  }
  async #go() {
    try { await this.ready; } catch (e) { const j = this.next; this.next = null; return j?.rej(e); }
    const j = this.next; if (this.job || !j) return; this.next = null; this.job = j; j.lines = []; j.timer = setTimeout(() => this.#hang(j), j.ms + 4000);
    this.#send('position fen ' + j.fen); this.#send('go movetime ' + j.ms);
  }
  /** Keine Antwort: neu starten und dieselbe Stellung noch einmal versuchen. */
  #hang(j) { if (this.job !== j) return; clearTimeout(j.timer); this.#boot(); if (this.next) j.res(null); else if (!j.again) { j.again = true; this.next = j; } else j.rej(new Error('Stockfish antwortet nicht.')); this.#go(); }
  /** Werte aus Sicht der Seite am Zug. Eine laufende Analyse wird abgebrochen, sie liefert dann null. */
  analyse(fen, { ms = 1000, onInfo } = {}) {
    return new Promise((res, rej) => { this.next?.res(null); this.next = { fen, ms, onInfo, res, rej, lines: [] }; if (this.job) this.#send('stop'); else this.#go(); });
  }
}
