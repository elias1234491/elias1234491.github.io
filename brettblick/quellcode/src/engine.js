// Stockfish im Hintergrund, spricht UCI.
export class Engine {
  constructor(url = globalThis.BRETTBLICK?.engine || new URL('../vendor/stockfish-19-lite-single.js', import.meta.url)) {
    this.w = new Worker(url); this.job = null; this.queue = Promise.resolve();
    this.ready = new Promise((res, rej) => {
      this.w.onerror = (e) => rej(new Error('Stockfish lädt nicht: ' + (e.message || '')));
      this.w.onmessage = (e) => { const l = String(e.data); if (l.startsWith('uciok')) { this.#send('setoption name MultiPV value 3'); this.#send('isready'); } else if (l.startsWith('readyok')) { this.w.onmessage = (ev) => this.#line(String(ev.data)); res(); } };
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
      if (i === 0) j.onInfo?.(j.lines);
    } else if (l.startsWith('bestmove')) { this.job = null; j.res(j.lines.filter(Boolean)); }
  }
  /** Werte aus Sicht der Seite am Zug. Eine laufende Analyse wird abgebrochen. */
  analyse(fen, { ms = 1500, onInfo } = {}) {
    if (this.job) this.#send('stop');
    this.queue = this.queue.then(() => this.ready).then(() => new Promise((res) => {
      this.job = { lines: [], onInfo, res };
      this.#send('position fen ' + fen); this.#send('go movetime ' + ms);
    }));
    return this.queue;
  }
}
