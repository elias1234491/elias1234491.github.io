import * as THREE from 'three';
import { Chess, validateFen } from '../vendor/chess.js';
import { BoardView, sqLocal } from './scene.js';
import { Surface, C, rr, drawMiniBoard, drawEvalBar, drawTag, de, evalText, winShare } from './ui.js';
import { drawPiece } from './pieces.js';
import { Engine } from './engine.js';
import { Camera, CameraError } from './camera.js';
import { cornersToH } from './vision.js';
import { NO_SHIFT, refOf, oddness } from './camera-model.js';
import { Referee, START, place } from './referee.js';
import { hangs } from './tracker.js';
import { fenOf, turns } from './belief.js';

const MIN_MARGIN = 2, MIN_QUALITY = 0.45, MIN_GRID = 0.5, AUTO_MS = 100;
export const VERSION = 8;
const sqName = (s) => 'abcdefgh'[s & 7] + ((s >> 3) + 1), sqIndex = (n) => 'abcdefgh'.indexOf(n[0]) + (n[1] - 1) * 8;
const posOf = (fen) => { const o = new Array(64).fill('.'); fen.split(' ')[0].split('/').forEach((row, r) => { let f = 0; for (const c of row) { if (c >= '1' && c <= '8') f += +c; else o[(7 - r) * 8 + f++] = c; } }); return o; };
const NAME = { p: 'Bauer', n: 'Springer', b: 'Läufer', r: 'Turm', q: 'Dame', k: 'König' };
const TALL = { p: 0.9, r: 1, n: 1.15, b: 1.35, q: 1.55, k: 1.7 }; // übliche Figurenhöhe in Feldbreiten
/** Quest 2 und Pro geben dem Browser keine Kamera. */
export const noCameraHeadset = () => navigator.userAgent.match(/Quest (2|Pro)\b/)?.[0] || null;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Einmal eingemessene Kamera merken: Beim nächsten Start sitzen die Linien sofort richtig
const SIZE_KEY = 'brettblick-feld', loadSize = () => { try { const v = +localStorage.getItem(SIZE_KEY); return v > 0.015 && v < 0.1 ? v : 0; } catch { return 0; } };
const saveSize = (v) => { try { localStorage.setItem(SIZE_KEY, v); } catch { /* egal */ } };
const CAM_KEY = 'brettblick-kamera', loadCam = () => { try { const c = JSON.parse(localStorage.getItem(CAM_KEY)); return c && ['f', 'yaw', 'pitch', 'roll', 'tx', 'ty', 'tz', 'lag'].every((k) => Number.isFinite(c[k])) && oddness(c) < 2.8 && Math.abs(c.lag) < 0.34 && c.f > 0.5 && c.f < 0.95 && Math.abs(c.pitch) < 0.35 && Math.abs(c.yaw) < 0.12 ? c : null; } catch { return null; } };
const saveCam = (c) => { try { if (c) localStorage.setItem(CAM_KEY, JSON.stringify({ f: c.f, yaw: c.yaw, pitch: c.pitch, roll: c.roll, tx: c.tx, ty: c.ty, tz: c.tz, lag: c.lag })); else { localStorage.removeItem(CAM_KEY); localStorage.removeItem(SIZE_KEY); } } catch { /* egal */ } };

/** Kleine Hülle: Aufrufe an den Bild-Worker als Promises. */
class Vision {
  constructor() { this.n = 0; this.p = new Map(); this.#boot(); }
  #boot() {
    this.w = globalThis.BRETTBLICK ? new Worker(BRETTBLICK.vision) : new Worker(new URL('./vision-worker.js', import.meta.url), { type: 'module' });
    this.w.onmessage = ({ data }) => { const p = this.p.get(data.id); if (!p) return; clearTimeout(p.timer); this.p.delete(data.id); this.ms = data.ms || 0; data.error ? p.rej(new Error(data.error)) : p.res(data.result); };
  }
  /** Antwortet der Bildleser nicht mehr, darf nicht alles stehen bleiben: neu starten und Bescheid geben. */
  #restart() { this.w.terminate(); const all = [...this.p.values()]; this.p.clear(); this.#boot(); for (const p of all) { clearTimeout(p.timer); p.rej(new Error('Bildleser neu gestartet')); } this.onRestart?.(); }
  call(op, args) { return new Promise((res, rej) => { const id = ++this.n; this.p.set(id, { res, rej, timer: setTimeout(() => this.#restart(), op === 'look' ? 7000 : 25000) }); this.w.postMessage({ id, op, args }, args?.bitmap ? [args.bitmap] : args?.image ? [args.image.data.buffer] : []); }); }
}

export class App {
  constructor() {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.xr.enabled = true; this.renderer.setClearColor(0, 0);
    this.scene = new THREE.Scene(); this.cam3 = new THREE.PerspectiveCamera(70, 1, 0.05, 20); this.scene.add(this.cam3);
    this.board = new BoardView(); this.board.visible = false; this.scene.add(this.board);
    this.side = new THREE.Group(); this.scene.add(this.side); // Tafel und Balken, zur Nutzerseite gedreht
    this.hint = new Surface(1100, 470, 0.46); this.scene.add(this.hint.mesh);
    this.panel = new Surface(1000, 1290, 0.36); this.side.add(this.panel.mesh);
    this.bar = new Surface(180, 1300, 0.05); this.side.add(this.bar.mesh);
    this.tag = new Surface(620, 250, 0.15); this.tag.mesh.renderOrder = 25; this.tag.mesh.material.depthTest = false; this.scene.add(this.tag.mesh); this.tag.mesh.visible = false;
    this.handles = [0, 1, 2, 3].map(() => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.011, 24, 16), new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false, depthTest: false, transparent: true })); m.renderOrder = 8; m.visible = false; this.scene.add(m); return m; });
    this.camera = new Camera(); this.vision = new Vision(); this.engine = new Engine(); this.vision.onRestart = () => { if (this.manual) this.base && this.#fix(); else if (this.renderer.xr.isPresenting) this.#seek(); };
    this.poses = []; this.hands = []; this.white = true; this.mirror = false; this.manual = false; this.camFail = null; this.base = null; this.corr = { ...NO_SHIFT }; this.shift = { ...NO_SHIFT };
    this.auto = true; try { this.auto = localStorage.getItem('brettblick-auto') !== '0'; } catch { /* ohne Speicher einfach an */ }
    this.nextAuto = 0; this.judge = new Referee(); this.engineError = null; this.engine.ready.catch((e) => { this.engineError = e.message; });
    for (const i of [0, 1]) this.#hand(i);
    this.#newGame(START);
    this.renderer.setAnimationLoop((t, f) => this.#frame(f));
  }
  get game() { return this.judge.game; }
  get startFen() { return this.judge.startFen; }
  #newGame(fen) { this.judge.start(fen); this.judge.over = false; this.lines = null; this.result = null; this.relearn = true; this.fails = 0; }

  // ---------- Start ----------
  async enter({ manual = false } = {}) {
    this.manual = manual;
    // Von „mit Bodenhöhe“ bis „ganz schlicht“: Nichts davon ist Pflicht, damit kein Headset die Sitzung ablehnt.
    const cameraOff = () => this.camera.close();
    const tries = [['Boden und Anker', () => ({ optionalFeatures: ['local-floor', 'anchors'] })], ['Boden', () => ({ optionalFeatures: ['local-floor'] })], ['schlicht', () => undefined], ['ohne Kamera', () => { cameraOff(); return undefined; }]], log = []; let s = null;
    for (const [name, opt] of tries) {
      try { const o = opt(); s = await (o ? navigator.xr.requestSession('immersive-ar', o) : navigator.xr.requestSession('immersive-ar')); this.startedWith = name; break; }
      catch (e) { log.push(`${name}: ${e.name}`); this.lastXrError = e; }
    }
    if (!s) { const e = new Error(this.lastXrError.message); e.log = log; throw e; }
    let space = 'local'; try { await s.requestReferenceSpace('local-floor'); space = 'local-floor'; } catch { /* ohne Bodenhöhe geht es genauso */ }
    this.floor = space === 'local-floor'; this.renderer.xr.setReferenceSpaceType(space);
    this.nextAuto = 0; s.addEventListener('end', () => { this.camera.close(); this.anchor = null; this.onEnd?.(); });
    await this.renderer.xr.setSession(s);
    // Meta-Taste lange gedrückt = Raum neu ausgerichtet: das Brett darf dabei nicht wegspringen
    this.renderer.xr.getReferenceSpace()?.addEventListener?.('reset', (e) => { this.poses.length = 0; if (e.transform && this.base && !this.anchor) this.base.premultiply(new THREE.Matrix4().fromArray(e.transform.matrix).invert()); });
    if (manual) this.#set('place'); else this.#seek();
    if (!manual) this.#openCamera().then((ok) => { if (this.state === 'search') this.draw(); if (!ok && this.state === 'play' && !this.busy && !this.calibrated && !this.manual) this.#set('camhelp'); });
  }
  findCamera() { return this.#openCamera(); }
  async #openCamera() {
    try { await Promise.race([this.camera.open(), wait(20000).then(() => { throw new CameraError('virtual', 'keine Antwort', []); })]); if (await this.camera.black()) { const l = this.camera.track?.label || ''; this.camera.close(); throw new CameraError('virtual', 'schwarzes Bild', [l]); } }
    catch (e) { this.camFail = e; return false; }
    this.camFail = null; this.manual = this.reopen = false; if (this.camera.changed && this.base) { saveCam(null); this.camera.changed = false; this.#seek(); } return true;
  }

  // ---------- Zustände ----------
  #set(state, msg = null) {
    this.state = state; this.msg = msg; this.askAuto = false; this.drag = null; this.pick = null;
    const setup = ['search', 'place', 'adjust'].includes(state); if (state === 'search') this.searchFrom = performance.now();
    this.board.setup(setup); this.board.visible = !setup || state === 'adjust'; this.hint.mesh.visible = setup; this.side.visible = !setup;
    this.handles.forEach((h) => { h.visible = state === 'adjust'; });
    this.board.focus(null); this.board.mark(this.board.cursor, null); this.tag.mesh.visible = !setup && !!this.lines?.length;
    if (setup) this.#showLines(null);
    this.draw();
  }
  #say(msg, tone = 'soft') { this.msg = { text: msg, tone }; this.draw(); }

  // ---------- Controller ----------
  #hand(i) {
    const c = this.renderer.xr.getController(i); this.scene.add(c);
    const ray = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]), new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.8, depthTest: false })); ray.renderOrder = 30; c.add(ray);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.006, 16, 12), new THREE.MeshBasicMaterial({ color: '#ffcf5c', depthTest: false, transparent: true })); dot.renderOrder = 31; this.scene.add(dot);
    const h = { c, ray, dot, src: null, hit: null, btn: false }; this.hands[i] = h;
    c.addEventListener('connected', (e) => { h.src = e.data; }); c.addEventListener('disconnected', () => { h.src = null; });
    c.addEventListener('selectstart', () => this.#down(h)); c.addEventListener('selectend', () => this.#up(h));
  }
  /** Mit bloßen Händen ist jedes Greifen einer Figur für die Brille ein Klick. Solange die App selbst zusieht, zählt das nicht als Tippen. */
  #grasping(h) {
    if (!this.auto || !this.camera.live || !this.calibrated || !['play', 'ask', 'promo'].includes(this.state) || !(h.src?.hand || h.src?.profiles?.some((p) => /hand/.test(p)))) return false;
    const p = this.board.worldToLocal(this.#tip(h)), over = Math.abs(p.x) < 5 && Math.abs(p.z) < 5 && p.y > -2 && p.y < 5; return over || !h.hit?.surface;
  }
  #tip(h) { return new THREE.Vector3(0, 0, -0.03).applyMatrix4(h.c.matrixWorld); }
  #buzz(h, v = 0.4, ms = 30) { try { h?.src?.gamepad?.hapticActuators?.[0]?.pulse(v, ms); } catch { /* egal */ } }
  #aim(h) {
    const o = new THREE.Vector3().setFromMatrixPosition(h.c.matrixWorld), d = new THREE.Vector3(0, 0, -1).transformDirection(h.c.matrixWorld), rc = new THREE.Raycaster(o, d, 0, 5);
    // Trifft der Strahl vorher das Brett, zählt das Brett: Die Tafel kann dahinter liegen
    let table = Infinity; if (this.board.visible && this.state === 'play') { const p = rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -this.board.position.y), new THREE.Vector3()), l = p && this.board.worldToLocal(p.clone()); if (l && Math.abs(l.x) < 4 && Math.abs(l.z) < 4) table = p.distanceTo(o); }
    for (const s of [this.hint, this.panel]) {
      if (!s.mesh.visible || (s === this.panel && !this.side.visible)) continue;
      const [x] = rc.intersectObject(s.mesh); if (x && !(x.distance > table) && (s === this.panel || s.at(x.uv))) return { surface: s, button: s.at(x.uv), uv: x.uv, point: x.point, dist: x.distance };
    }
    if (this.board.visible && !['place', 'adjust'].includes(this.state)) {
      // Gerade erst gewählt und kaum bewegt: Es bleibt bei der Figur. Sonst würde schon das Loslassen den Zug aufs Feld dahinter auslösen.
      const k = this.pickRay; if (this.pick !== null && k?.h === h && k.s === this.pick && k.dir.angleTo(d) < 0.03 && k.tip.distanceTo(this.#tip(h)) < 0.012) { const y = this.board.localToWorld(sqLocal(this.pick, 0.6)); return { square: this.pick, point: y, dist: y.distanceTo(o) }; }
      const m = this.#meant(this.board.worldToLocal(o.clone()), d.clone().transformDirection(this.board.matrixWorld.clone().invert()), this.board.worldToLocal(this.#tip(h)));
      if (m) { const point = this.board.localToWorld(m.point); return { square: m.square, touch: m.touch, point, dist: m.touch ? 0.03 : point.distanceTo(o) }; }
    }
    return null;
  }
  /**
   * Welches Feld ist gemeint? Alles in Feldbreiten. Echte Figuren sind hoch: Wer auf eine Figur zielt, dessen Strahl trifft
   * die Brettfläche erst ein bis zwei Felder dahinter. Deshalb zählt, an welcher Figur oder welchem erlaubten Zielfeld
   * der Strahl am nächsten vorbeigeht. Mit der Controller-Spitze direkt über dem Brett gilt das Feld unter der Spitze.
   */
  #meant(o, d, tip) {
    const at = (x, z) => { const f = Math.floor(x + 4), r = Math.floor(4 - z); return f >= 0 && f < 8 && r >= 0 && r < 8 ? r * 8 + f : null; };
    const touch = tip.y > -1 && tip.y < 2.6 && Math.abs(tip.x) < 4.3 && Math.abs(tip.z) < 4.3, down = d.y < -0.02 ? -o.y / d.y : -1, hit = down > 0 ? o.clone().addScaledVector(d, down) : null;
    const plain = touch ? at(tip.x, tip.z) : hit && at(hit.x, hit.z); let best = null;
    if (this.state === 'play') {
      const near = !touch && typeof plain === 'number' && !this.game.get(sqName(plain)) ? 0.42 : 0.62; // auf ein leeres Feld gezielt: Figuren am Rand des Strahls nicht einfangen
      const turn = this.game.turn(), goals = new Set(this.targets), able = this.#able(), p = new THREE.Vector3();
      for (let s = 0; s < 64; s++) {
        const m = this.game.get(sqName(s)), goal = goals.has(s); if (!m && !goal) continue;
        const c = sqLocal(s); let q = 9, point = c;
        if (touch) q = Math.hypot(tip.x - c.x, tip.z - c.z);
        else if (!m) { if (hit) q = Math.hypot(hit.x - c.x, hit.z - c.z); }
        else for (let y = 0.1; y <= TALL[m.type]; y += 0.15) { p.copy(c).setY(y); const t = p.clone().sub(o).dot(d), e = t > 0 ? p.distanceTo(o.clone().addScaledVector(d, t)) : 9; if (e < q) { q = e; point = p.clone(); } }
        if (q > (goal && !m ? 0.85 : near)) continue; // flach gezielt wandert der Strahl schon bei kleinem Zittern weit
        // Bei Gleichstand gewinnt die vordere Figur. Ist schon eine gewählt, haben ihre Zielfelder Vorrang.
        const v = q + (touch ? 0 : 0.03 * point.distanceTo(o)) + (this.pick !== null && !goal ? 0.3 : 0) + (m && !goal ? (m.color !== turn ? 0.25 : able.has(s) ? 0 : 0.2) : 0);
        if (!best || v < best.v) best = { v, square: s, point };
      }
    }
    if (best) return { square: best.square, point: touch ? tip.clone() : best.point, touch };
    return plain === null || plain === undefined ? null : { square: plain, point: touch ? tip.clone() : hit, touch };
  }
  #down(h) {
    h.hit = this.#aim(h); if (this.#grasping(h)) { h.hit = null; return; }
    if (h.hit?.surface) { if (h.hit.button) { this.#buzz(h); this.#click(h.hit.button, h); } return; }
    if (this.state === 'place') { this.drag = { h, from: this.#tip(h) }; this.#buzz(h); return; }
    if (this.state === 'adjust') {
      const t = this.#tip(h); let k = -1, best = 0.06;
      for (let i = 0; i < 4; i++) { const d = this.board.corner(i).distanceTo(t); if (d < best) { best = d; k = i; } }
      if (k >= 0) { this.drag = { h, corner: k, opp: this.board.corner((k + 2) % 4), off: this.board.corner(k).sub(t) }; this.#buzz(h); }
      return;
    }
    if (h.hit?.square !== undefined && !this.busy) { this.#buzz(h, 0.25, 20); this.#tapSquare(h.hit.square); h.from = this.state === 'play' ? this.pick : null; this.pickRay = { h, s: this.pick, dir: new THREE.Vector3(0, 0, -1).transformDirection(h.c.matrixWorld), tip: this.#tip(h) }; }
  }
  #up(h) {
    // Figur mit gedrückter Taste aufs Zielfeld ziehen geht auch
    const from = h.from; h.from = null; if (from !== null && from !== undefined && this.pick === from && !this.busy) { const a = this.#aim(h), s = a?.square ?? (a?.button?.id === 'sq' ? a.button.data : null); if (s !== null && s !== from && this.targets.includes(s)) { this.#buzz(h, 0.25, 20); this.#tapSquare(s); return; } }
    const d = this.drag; if (this.gridDrag?.h === h) { this.gridDrag = null; return; }
    if (!d || d.h !== h) return; this.drag = null;
    if (this.state === 'place') {
      const side = this.board.scale.x * 8;
      if (side < 0.12) { this.board.visible = false; this.#say('Das war zu klein. Halte die Taste gedrückt und zieh bis zur gegenüberliegenden Ecke.', 'warn'); return; }
      this.#orient(); this.#buzz(h, 0.7, 60); this.#set('adjust');
    }
  }
  #dragMove() {
    const d = this.drag; if (!d) return; const t = this.#tip(d.h);
    if (this.state === 'place') { if (t.distanceTo(d.from) > 0.04) { this.board.place(d.from, t); this.board.visible = true; } }
    else { const p = t.add(d.off), m = p.clone().add(d.opp).multiplyScalar(0.5), v = p.clone().sub(m).applyAxisAngle(new THREE.Vector3(0, 1, 0), -d.corner * Math.PI / 2); this.board.place(m.clone().add(v), m.clone().sub(v)); }
  }
  /** Die Brettseite, die dem Nutzer am nächsten ist, gehört ihm. */
  #orient() {
    const head = this.#head(), c = [0, 1, 2, 3].map((i) => this.board.corner(i)); let best = [1e9, 0];
    for (let k = 0; k < 4; k++) { const m = c[k].clone().add(c[(k + 1) % 4]).multiplyScalar(0.5), d = Math.hypot(m.x - head.x, m.z - head.z); if (d < best[0]) best = [d, k]; }
    const a = this.white ? best[1] : (best[1] + 2) % 4; this.board.place(c[a], c[(a + 2) % 4]);
  }
  #head() { return new THREE.Vector3().setFromMatrixPosition(this.poses.at(-1)?.m || this.renderer.xr.getCamera().matrixWorld); }
  #dock() {
    // Tafel rechts und Balken links neben das Brett stellen, aus Sicht des Nutzers
    const s = this.board.scale.x, half = 4 * s; this.side.position.copy(this.board.position); this.side.quaternion.copy(this.board.quaternion); this.side.rotateY((this.seat ?? (this.white ? 0 : 2)) * Math.PI / 2);
    const p = this.panel.mesh; p.position.set(half + 0.225, 0.13, 0.0); p.rotation.set(-0.72, -0.42, 0, 'YXZ');
    const b = this.bar.mesh, len = Math.max(0.2, half * 1.9), base = 0.05 * 1300 / 180; b.scale.setScalar(len / base); b.position.set(-half - 0.045 - 0.025 * len / base, 0.03, 0); b.rotation.set(-1.15, 0, 0);
  }

  // ---------- Rahmen am echten Brett halten ----------
  /** Selbst gefundenes oder verrücktes Brett übernehmen. pose.m: Matrix neues Brettsystem -> bisheriges. */
  #adopt(pose) {
    this.base = (this.base || new THREE.Matrix4()).clone().multiply(new THREE.Matrix4().fromArray(pose.m)); this.size0 = pose.cell; this.ref = refOf(pose.cell); this.corr = { ...NO_SHIFT }; this.shift = { ...NO_SHIFT };
    this.anchor?.delete?.(); this.anchor = null; this.wantAnchor = true; this.#lay(); this.#sit();
  }
  /** Auf welcher Seite des Bretts sitzt der Nutzer? 0 = bei Reihe 1, 2 = bei Reihe 8. Tafel und Balken kommen dorthin. */
  #sit() { const p = this.board.worldToLocal(this.#head()); this.seat = (Math.round(Math.atan2(p.x, p.z) / (Math.PI / 2)) + 4) & 3; if (this.seat % 2 === 0) this.white = (this.seat === 0) !== this.mirror; this.#dock(); if (this.tag.mesh.visible) this.#placeTag(); }
  /** Rahmen an seine Stelle setzen: feste Ausgangslage plus eingerastete Korrektur. */
  #lay() {
    const c = this.shift; new THREE.Matrix4().compose(new THREE.Vector3(c.dx, c.dy, c.dz), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), c.turn), new THREE.Vector3().setScalar(this.size0 * Math.exp(c.size))).premultiply(this.base).decompose(this.board.position, this.board.quaternion, this.board.scale);
    this.board.updateMatrixWorld(true);
  }
  /** Merkt sich das gezogene Viereck als Ausgangslage. Ab hier hält ein Raumanker es fest, und die Kamera rückt es nach. */
  #fix() {
    const s = this.board.scale.x; this.size0 = s; this.seat = null; this.base = new THREE.Matrix4().compose(this.board.position, this.board.quaternion, new THREE.Vector3(1, 1, 1));
    this.ref = [[-4, 4], [4, 4], [4, -4], [-4, -4]].map(([x, z]) => [x * s, 0, z * s]); this.corr = { ...NO_SHIFT }; this.shift = { ...NO_SHIFT };
    this.anchor?.delete?.(); this.anchor = null; this.wantAnchor = true; this.calibrated = false; this.relearn = true; this.lost = this.fails = 0; this.judge.fresh(); this.nextAuto = 0; this.vision.call('init').catch(console.warn);
  }
  /** Von vorn: Brett selbst suchen. Die laufende Partie bleibt. */
  #seek() { this.base = null; this.anchor?.delete?.(); this.anchor = null; this.calibrated = false; this.relearn = true; this.lost = this.fails = 0; this.judge.fresh(); this.judge.usual = 1; this.nextAuto = 0; this.manual = false; this.held = false; this.scan = null; this.board.hint([]); this.board.live(false); this.vision.call('init', { camera: loadCam(), size: loadSize() }).catch(console.warn); this.#set('search'); }
  #follow(f) {
    if (!this.base || ['search', 'place', 'adjust'].includes(this.state)) return; const ref = this.renderer.xr.getReferenceSpace();
    if (this.wantAnchor) {
      this.wantAnchor = false; const b = this.base, p = new THREE.Vector3(), q = new THREE.Quaternion(); b.decompose(p, q, new THREE.Vector3());
      try { f.createAnchor?.(new XRRigidTransform({ x: p.x, y: p.y, z: p.z }, { x: q.x, y: q.y, z: q.z, w: q.w }), ref)?.then((a) => { if (this.base === b) this.anchor = a; else a.delete(); }, () => {}); } catch { /* ohne Anker geht es auch */ }
    }
    let dirty = false;
    if (this.anchor) {
      // Der Anker zittert selbst um Bruchteile von Millimetern. Folgen nur, wenn er sich wirklich verlagert hat, und dann weich.
      const p = f.getPose(this.anchor.anchorSpace, ref); if (p) {
        const to = new THREE.Matrix4().fromArray(p.transform.matrix), p0 = new THREE.Vector3(), q0 = new THREE.Quaternion(), p1 = new THREE.Vector3(), q1 = new THREE.Quaternion(), s = new THREE.Vector3(); this.base.decompose(p0, q0, s); to.decompose(p1, q1, s); const d = p0.distanceTo(p1), a = q0.angleTo(q1);
        if (d > 0.003 || a > 0.006) this.anchorOff = (this.anchorOff || 0) + 1; else if (d < 0.0004 && a < 0.0008) this.anchorOff = 0; if (this.anchorOff > 20) { const k = d > 0.05 ? 1 : 0.12; this.base.compose(p0.lerp(p1, k), q0.slerp(q1, k), new THREE.Vector3(1, 1, 1)); dirty = true; }
      }
    }
    for (const k in this.corr) { const e = this.corr[k] - this.shift[k]; if (e) { this.shift[k] = Math.abs(e) < 1e-4 ? this.corr[k] : this.shift[k] + e * 0.08; dirty = true; } }
    if (!dirty && this.laid === this.base) return; this.laid = this.base; const was = this.board.matrixWorld.clone(); this.#lay(); if (this.board.matrixWorld.elements.some((v, i) => Math.abs(v - was.elements[i]) > 2e-4)) { this.#dock(); this.#placeTag(); }
  }
  /** Foto machen und dazu merken, wo das Viereck dabei aus Sicht des Kopfes lag. */
  async #shoot(base = this.base, soft = false) { const { image, bitmap, time } = await this.camera.grab(soft); this.sharp = this.#still(0.03, 0.09);
    // Dazu, wie schnell sich der Kopf gerade bewegt: Damit rechnet der Worker heraus, wie stark das Kamerabild hinterherhinkt
    this.lag ??= loadCam()?.lag ?? 0; const off = Math.max(-0.35, Math.min(0.09, this.lag)), { v, dv, dw } = this.#motion(time + off * 1000); return { image, bitmap, off, view: v.multiply(base).toArray(), dv: dv.multiply(base).toArray(), dw: dw.multiply(base).toArray(), ref: this.ref }; }
  /** Kopfbewegung rund um einen Zeitpunkt: Lage, Geschwindigkeit und halbe Beschleunigung, als Kurve durch viele Messungen gelegt. Das glättet Zittern und Zeitfehler. */
  #motion(time) {
    const near = this.poses.filter((p) => p.t > time - 130 && p.t < time + 70), zero = () => new THREE.Matrix4().multiplyScalar(0);
    if (near.length >= 6 && near[0].t < time - 60) {
      const S = [0, 0, 0, 0, 0], x = near.map((p) => (p.t - time) / 1000); for (const t of x) for (let k = 0; k < 5; k++) S[k] += t ** k;
      const N = new THREE.Matrix3().set(S[0], S[1], S[2], S[1], S[2], S[3], S[2], S[3], S[4]); if (Math.abs(N.determinant()) > 1e-12) {
        const e = N.invert().elements, out = [0, 1, 2].map(() => new Array(16).fill(0));
        near.forEach((p, i) => { p.inv ||= p.m.clone().invert().elements; for (let k = 0; k < 3; k++) { const w = e[k] + e[3 + k] * x[i] + e[6 + k] * x[i] * x[i]; for (let q = 0; q < 16; q++) out[k][q] += w * p.inv[q]; } });
        const [v, dv, dw] = out.map((m) => new THREE.Matrix4().fromArray(m)); return { v, dv, dw };
      }
    }
    const a = this.#viewAt(time - 30), b = this.#viewAt(time + 30); return { v: this.#viewAt(time), dv: new THREE.Matrix4().fromArray(b.elements.map((x, i) => (x - a.elements[i]) / 0.06)), dw: zero() };
  }
  /** Matrix Raum -> Kopf zu einem Zeitpunkt, zwischen zwei Bildern gemittelt. */
  #viewAt(t) { const n = this.poses, i = n.findIndex((p) => p.t >= t); if (i <= 0) return (i < 0 ? n.at(-1) : n[0]).m.clone().invert(); const a = n[i - 1], b = n[i], k = (t - a.t) / Math.max(1e-3, b.t - a.t), A = a.m.clone().invert().elements, B = b.m.clone().invert().elements; return new THREE.Matrix4().fromArray(A.map((x, j) => x + (B[j] - x) * k)); }
  #take(k) { if (!k) return; this.corr = { dx: k.dx, dy: k.dy, dz: k.dz, turn: k.turn, size: k.size }; }
  async #accept(px, score = 0, keep = this.sharp) {
    const r = await this.vision.call('accept', { px, score, keep }); this.#seat(r, keep); return r;
  }
  /** Ergebnis der Einmessung anzeigen und merken. */
  #seat(r, keep) {
    if (r.pose) this.#adopt(r.pose); this.#take(r.show || (r.pose ? null : this.corr));
    if (r.moved) this.#say('Brett verschoben. Die Linien sind wieder drauf.', 'good'); else if (keep && r.n >= 8 && r.sd < 0.9 && r.odd < 2.5) { saveCam(r.camera); saveSize(r.size); }
    // Die Rechnung ist beim Spielen in eine unmögliche Lage gerutscht: Linien wären daneben, also neu einmessen
    if (r.odd !== undefined) { this.oddN = r.odd > 3.2 ? (this.oddN || 0) + 1 : 0; if (this.oddN >= 5 && !this.manual) { this.oddN = 0; saveCam(null); this.#note('Lage unmöglich, messe neu'); this.nextSeek = true; } }
  }

  // ---------- Knöpfe ----------
  #click(b, h) {
    const id = b.id;
    if (id === 'ok') { saveCam(null); this.#fix(); this.#dock(); this.board.reveal(); if (this.manual) this.#byHand(); else if (this.camFail) this.#set('camhelp'); else this.#set('play', { text: this.#startHint(), tone: 'soft' }); }
    else if (id === 'camretry') this.#findCamera();
    else if (id === 'nocam') { if (this.state === 'search') { this.manual = true; this.#set('place'); } else this.#byHand(); }
    else if (id === 'seek') this.#seek();
    else if (id === 'tune') { this.#set('adjust'); }
    else if (id === 'lines') { this.linesOn = !this.linesOn; this.#set('play'); }
    else if (id === 'redraw' || id === 'replace') { this.board.visible = false; this.calibrated = false; this.base = null; this.#set('place'); }
    else if (id === 'side') { this.white = !this.white; this.#orient(); this.draw(); }
    else if (id === 'analyse') this.analyse();
    else if (id === 'turn') this.turnBoard();
    else if (id === 'undo') { this.#note('Zurückgenommen'); this.vision.call('mark', { fen: this.game.fen(), text: 'FALSCH, zurückgenommen' }).catch(() => {}); this.judge.undo(); this.msg = null; this.#evaluate(); }
    else if (id === 'auto') { this.auto = !this.auto; this.nextAuto = 0; try { localStorage.setItem('brettblick-auto', this.auto ? '1' : '0'); } catch { /* egal */ } this.#say(this.auto ? 'Live an: Ich sehe jeden Zug von selbst.' : 'Live aus: Drück nach jedem Zug Analysieren.', 'good'); }
    else if (id === 'more') this.#set('menu');
    else if (id === 'back') { if (this.scan && this.calibrated) this.vision.call('excuse', { fen: this.game.fen() }).catch(() => {}); this.scan = null; this.quiet = performance.now(); this.#set('play'); }
    else if (id === 'new') { this.#newGame(START); this.#showLines(null); if (this.manual) this.#byHand(); else this.#set('play', { text: this.#startHint(), tone: 'soft' }); }
    else if (id === 'recal') { saveCam(null); this.#fix(); this.#set('play'); this.analyse(); }
    else if (id === 'edit') { this.setup = posOf(this.game.fen()); this.brush = null; this.spot = null; this.scan = null; this.#set('edit'); }
    else if (id === 'reread') this.#reread();
    else if (id === 'who') this.#setTurn(b.data);
    else if (id === 'wipe') { if (this.spot !== null) this.#putPiece(this.spot, '.'); else { this.brush = '.'; this.draw(); } }
    else if (id === 'sq' && this.state === 'play') { this.#tapSquare(b.data); h.from = this.pick; }
    else if (id === 'sq') this.#editSquare(b.data);
    else if (id === 'brush') { if (this.spot !== null) this.#putPiece(this.spot, b.data); else { this.brush = this.brush === b.data ? null : b.data; this.draw(); } }
    else if (id === 'clear') { this.setup.fill('.'); this.scan = null; this.spot = null; this.draw(); }
    else if (id === 'turnw' || id === 'turnb') this.#finishEdit(id === 'turnw' ? 'w' : 'b');
    else if (id === 'around') this.turnBoard();
    else if (id === 'cand') { const c = this.cands[b.data]; if (c.tag) this.#took(this.judge.accept(c)); else this.#apply(c.moves); }
    else if (id === 'none') this.cands.forEach((c) => (c.moves.length || c.tag) && this.judge.reject(c.fen)), this.#set('play', { text: ['frei', 'flip'].includes(this.cands[0]?.tag) ? 'Gut, ich lasse alles so.' : 'Zeig den Zug selbst: erst auf die Figur tippen, dann auf das Zielfeld.', tone: 'soft' });
    else if (id === 'gridok') this.#acceptGrid();
    else if (id === 'gridno') { this.#set('play'); this.analyse(); }
    else if (id === 'corner') this.gridDrag = { h, i: b.data };
    else if (id === 'promo') this.#move({ ...this.promo, promotion: b.data });
  }
  #startHint() { const s = this.startFen === START ? 'Stell die Figuren in die Grundstellung' : 'Stell die Figuren so auf wie hier'; return s + (this.auto ? '. Dann geht es von selbst los.' : ' und drück Analysieren.'); }
  // ---------- Stellung ablesen und ausbessern ----------
  /** Feld antippen: mit gewählter Figur sofort setzen, sonst erst das Feld wählen und dann die Figur. */
  #editSquare(s) { if (this.brush) return this.#putPiece(s, this.setup[s] === this.brush ? '.' : this.brush); this.spot = this.spot === s ? null : s; this.draw(); }
  #putPiece(s, c) { this.setup[s] = c; if (this.scan) this.scan.fixed.set(s, c); this.spot = null; this.msg = null; this.draw(); }
  /** Von der Kamera ablesen, was auf dem Brett steht. Geht jederzeit, auch mitten in der Partie. */
  #reread() {
    if (!this.camera.live || !this.base) return this.#set('play', { text: 'Dafür brauche ich die Kamera und dein Brett.', tone: 'warn' });
    this.vision.call('forget').catch(() => {}); this.#openScan({ pos: this.game.fen() ? posOf(this.game.fen()).join('') : '.'.repeat(64), doubt: [], n: 0 });
  }
  #openScan(seen) { this.unread = 0; this.scan = { fixed: new Map(), n: 0, same: 0 }; this.brush = null; this.spot = null; this.setup = [...seen.pos]; this.#set('edit'); this.#showScan(seen); }
  #showScan(seen) {
    const k = this.scan; if (!k || !seen) return; k.n = seen.n; k.doubt = seen.doubt.filter((d) => !k.fixed.has(d.s)).map((d) => d.s); const p = [...seen.pos]; for (const [i, c] of k.fixed) p[i] = c;
    const text = p.join(''); k.same = text === k.text ? k.same + 1 : 0; k.text = text; if (k.n >= 2) this.setup = p; k.turns = turns(text); const now = text + k.doubt + k.turns + (k.n >= 2); if (now !== k.drawn) { k.drawn = now; this.draw(); }
    // Alles steht in der Grundstellung: Da ist klar, wer anfängt
    if (seen.start && k.n >= 3 && k.same >= 2 && !k.fixed.size && !k.doubt.length) this.#finishEdit('w');
  }
  #setTurn(c) {
    if (this.game.turn() === c) return; const name = c === 'w' ? 'Weiß' : 'Schwarz';
    if (!this.judge.setTurn(c)) return this.#say(`${name} kann gerade nicht dran sein, der andere König steht im Schach.`, 'warn');
    this.result = null; if (this.state === 'ask') this.#set('play'); this.msg = { text: `Jetzt ist ${name} dran.`, tone: 'good' }; this.#evaluate();
  }
  async #finishEdit(turn) {
    const pos = this.setup.join(''), fen = fenOf(pos, turn), can = turns(pos), kings = [...pos].filter((c) => c === 'K').length === 1 && [...pos].filter((c) => c === 'k').length === 1;
    if (!can.includes(turn)) return this.#say(!kings ? 'Es fehlt ein König, oder es sind zu viele. Tipp auf das Feld und dann auf den König.' : can ? `${turn === 'w' ? 'Weiß' : 'Schwarz'} kann nicht dran sein, der andere König steht im Schach.` : 'Diese Stellung geht nicht. Schau noch einmal auf die Figuren.', 'warn');
    const live = !!this.scan; this.scan = null; await this.reading; this.#newGame(fen); this.#set('play');
    // Gerade abgelesen: Die Kamera hat das Brett vor sich, die Farben lassen sich sofort lernen
    if (live && this.camera.live) try { this.busy = true; let r = null; for (let i = 0; i < 9 && !r?.ok; i++) { if (i) await wait(120); r = await this.vision.call('confirm', { ...await this.#shoot(this.base, true), fen, force: i > 6 }); } this.busy = false; if (r.ok && this.game.fen() === fen) this.#ready(r, 'Alles klar. Spiel einfach weiter.'); } catch (e) { this.busy = false; console.info('Bestätigen: ' + e.message); }
    this.#evaluate();
  }
  /** Brett und Stellung sind bekannt: ab jetzt wird mitgelesen. */
  #ready(r, text) {
    this.fails = 0; this.board.hint([]); this.loc = r; this.gridRef = Math.max(4, r.score); this.calibrated = true; this.relearn = false; this.relearnAt = 0; this.judge.fresh(); this.judge.usual = 1; this.lost = 0; if (r.show) this.#take(r.show); if (this.seat !== null && this.seat !== undefined) this.#sit();
    this.msg = { text, tone: 'good' }; this.#live('Live: ich sehe dein Brett', true);
  }
  #tapSquare(s) {
    if (this.state === 'edit') return this.#editSquare(s);
    if (this.state !== 'play' || this.result) return;
    const p = this.game.get(sqName(s)), white = this.game.turn() === 'w';
    if (this.pick === s) return this.#choose(null);
    if (p && p.color === this.game.turn()) return this.#choose(s);
    if (this.pick === null) return this.#say(p ? `${white ? 'Weiß' : 'Schwarz'} ist am Zug. Tippe eine ${white ? 'weiße' : 'schwarze'} Figur an.` : 'Tippe zuerst eine Figur an, dann das Zielfeld.', 'warn');
    const m = this.game.moves({ square: sqName(this.pick), verbose: true }).filter((x) => x.to === sqName(s));
    if (!m.length) return this.#say('Dieser Zug ist nicht erlaubt. Die gelben Punkte zeigen, wohin.', 'warn');
    if (m[0].promotion) { this.promo = { from: m[0].from, to: m[0].to }; return this.#set('promo'); }
    this.#move({ from: m[0].from, to: m[0].to });
  }
  #move(m) { this.judge.play([m]); this.#set('play', { text: `Zug eingetragen: ${de(this.game.history().at(-1))}`, tone: 'good' }); this.#evaluate(); }
  /** Felder, deren Figur gerade ziehen darf. */
  #able() { const f = this.game.fen(); if (this.ableFen !== f) { this.ableFen = f; this.ableSet = new Set(this.game.moves({ verbose: true }).map((m) => sqIndex(m.from))); } return this.ableSet; }
  get targets() { return this.pick === null || this.pick === undefined ? [] : this.goals || []; }
  /** Figur wählen (oder mit null loslassen) und zeigen, wohin sie darf. */
  #choose(s) {
    this.pick = s; this.pickedAt = performance.now(); this.goals = s === null ? [] : [...new Set(this.game.moves({ square: sqName(s), verbose: true }).map((m) => sqIndex(m.to)))];
    if (s !== null && !this.goals.length) { this.pick = null; this.board.focus(null); return this.#say(`${NAME[this.game.get(sqName(s)).type]} auf ${sqName(s)} kann gerade nicht ziehen.`, 'warn'); }
    this.board.focus(s, this.goals, (t) => !!this.game.get(sqName(t))); if (this.lines) this.tag.mesh.visible = s === null;
    if (s === null) { this.msg = null; return this.draw(); } this.#say(`${NAME[this.game.get(sqName(s)).type]} auf ${sqName(s)} gewählt. Jetzt das Zielfeld.`, 'good');
  }
  /** Ohne Kamera: Stockfish rechnet sofort los, Züge kommen per Tippen. */
  #byHand() { this.manual = true; this.#set('play', { text: 'Ohne Kamera sehe ich deine Züge nicht. Tippe sie an oder schalte die Kamera ein.', tone: 'warn' }); if (!this.lines) this.#evaluate(); }
  async #findCamera() {
    if (this.busy) return; this.busy = true; const search = this.state === 'search'; if (search) this.draw(); else this.#set(this.state === 'camhelp' ? 'camhelp' : 'play', { text: 'Ich suche die Kamera …', tone: 'soft' });
    const ok = await this.#openCamera(); this.busy = false; if (search) return this.#set('search'); if (!ok) return this.#set('camhelp', { text: 'Noch keine Kamera frei.', tone: 'warn' });
    this.#showLines(null); this.#set('play', { text: 'Kamera gefunden. ' + this.#startHint(), tone: 'good' });
  }

  // ---------- Analysieren ----------
  #still(way = 0.008, turn = 0.02) { const n = this.poses, b = n.at(-1); if (!b) return false; const a = n.find((p) => b.t - p.t < 250); if (!a || b.t - a.t < 120) return false; const pa = new THREE.Vector3().setFromMatrixPosition(a.m), pb = new THREE.Vector3().setFromMatrixPosition(b.m), za = new THREE.Vector3(0, 0, -1).transformDirection(a.m), zb = new THREE.Vector3(0, 0, -1).transformDirection(b.m); return pa.distanceTo(pb) < way && za.angleTo(zb) < turn; }

  /** Brett drehen, jederzeit. Liegt es auf dem Tisch andersherum, lernt die App das um. Sonst dreht sich nur die Ansicht auf der Tafel. */
  async turnBoard() {
    if (!this.base || this.busy || this.turning) return; this.turning = true; this.#choose(null);
    try {
      let r = null; if (!this.manual && this.camera.live) { await this.reading; r = await this.vision.call('turn', { ...await this.#shoot(this.base, true), fen: this.game.fen(), ask: this.calibrated && !this.relearn && !this.scan }); }
      if (!r || (r.blind && !this.calibrated)) { // ohne Kamera, oder das Brett ist noch nicht eingemessen
        const c = [0, 1, 2, 3].map((i) => this.board.corner(i)); this.white = !this.white; this.board.place(c[2], c[0]); this.#fix(); this.#dock(); if (this.manual) { this.calibrated = true; this.relearn = false; }
      } else if (r.turned) { this.mirror = false; this.#adopt(r.pose); this.#take(r.show); this.judge.fresh(); }
      else { this.mirror = !this.mirror; this.white = !this.white; }
      this.held = true; if (this.scan) { this.scan.fixed.clear(); this.scan.n = 0; this.vision.call('forget').catch(() => {}); } else if (this.state === 'edit') this.setup.reverse(); this.ghostFen = null; if (this.state === 'edit') this.draw(); else this.#say(`Gedreht. Jetzt ist ${this.white ? 'Weiß' : 'Schwarz'} auf deiner Seite.`, 'good'); if (this.lines) this.#showLines(this.lines); this.draw();
    } catch (e) { console.info('Drehen: ' + e.message); } finally { this.turning = false; }
  }
  async analyse() {
    if (this.busy || this.state !== 'play') return;
    if (this.auto && this.calibrated && this.camera.live) { this.#choose(null); this.nextAuto = 0; this.judge.hurry(); this.#say('Ich schaue genau hin …'); return this.#evaluate(); }
    if (!this.camera.live) { await this.#findCamera(); if (!this.camera.live || this.auto) return; }
    this.busy = true; this.pick = null; this.board.focus(null); this.#showLines(null);
    await this.reading; // eine laufende automatische Ablesung erst zu Ende bringen
    try {
      this.#say('Schau aufs Brett und halt den Kopf kurz ruhig …');
      let loc = null;
      for (let tryN = 0; tryN < 3; tryN++) {
        for (let k = 0; k < 40 && !this.#still(); k++) await wait(50);
        const pic = await this.#shoot(); this.#say('Ich lese das Brett …');
        loc = await this.vision.call('locate', { ...pic, wide: !this.calibrated, fen: this.game.fen() });
        if (loc && (!this.calibrated || loc.score > this.gridRef * MIN_GRID)) break;
        loc = null; if (!this.calibrated) break;
      }
      if (!loc) throw new Error('Ich finde das Brett im Bild nicht. Schau direkt darauf und versuch es noch einmal.');
      this.loc = loc;
      if (!this.calibrated) { this.busy = false; this.#snapshot(); this.crop = null; return this.#set('grid'); }
      await this.#accept(loc.corners); await this.#read();
    } catch (e) { console.info(e.message); this.busy = false; this.#set('play', { text: e.message.split('\n')[0], tone: 'warn' }); }
  }
  #snapshot() { const s = this.camera.canvas, c = (this.snap ||= document.createElement('canvas')); c.width = s.width; c.height = s.height; c.getContext('2d').drawImage(s, 0, 0); }
  async #acceptGrid() {
    this.busy = true; this.#set('play', { text: 'Ich lerne dein Brett kennen …', tone: 'soft' });
    try {
      if (this.loc.edited) await this.vision.call('setH', { H: cornersToH(this.loc.corners) });
      await this.#accept(this.loc.corners, this.loc.score, true); this.calibrated = true; this.gridRef = Math.max(4, this.loc.score); await this.#read();
    } catch (e) { console.warn(e); this.busy = false; this.#say('Das hat nicht geklappt: ' + e.message.split('\n')[0], 'warn'); }
  }
  async #read() {
    if (this.relearn) { await this.vision.call('learn', { fen: this.game.fen(), weight: 1 }); this.relearn = false; this.busy = false; this.msg = { text: this.auto ? 'Brett erkannt. Spiel einfach los.' : 'Brett gelernt. Drück nach jedem Zug Analysieren.', tone: 'good' }; return this.#evaluate(); }
    const r = await this.vision.call('explain', { fen: this.game.fen(), maxPlies: 3 }), b = r.best[0]; this.last = r; this.busy = false;
    if (r.quality < MIN_QUALITY) return this.#set('play', { text: 'Ich erkenne die Figuren gerade nicht sicher. Drück noch einmal oder tippe den Zug selbst.', tone: 'warn' });
    if (b.margin < MIN_MARGIN) { this.cands = r.best; return this.#set('ask'); }
    this.#apply(b.moves);
  }
  // ---------- Live ----------
  /** Kurzes Protokoll für die Fehlersuche. Bleibt auf dem Headset, die Seite zeigt es nach dem Beenden. */
  #note(text) { const l = this.last, b = l?.best?.[0]; (this.notes ||= []).push(`${(performance.now() / 1000).toFixed(0)}s ${text}${b ? ` [${[b.tag, ...b.moves].filter(Boolean).join(' ') || '='} m${b.margin.toFixed(1)} q${l.quality.toFixed(2)} f${b.misfit.map((x) => x.toFixed(1)).join('/')}${b.net ? ' n' + (b.net.covered ? '#' : b.net.least.toFixed(1)) : ''} ${Math.round(this.vision.ms || 0)}ms]` : ''}`); if (this.notes.length > 40) this.notes.shift(); }
  /** Gesammelte Kamerabilder als ein großes Bild, damit man sie mit einem Tipp sichern kann. Es verlässt das Headset nicht von selbst. */
  async album() {
    const all = await this.vision.call('album').catch(() => []); if (!all.length) return null; const list = all.length <= 12 ? all : [...all.filter((e) => e.must).slice(-6), ...all.filter((e) => !e.must)].slice(0, 12).sort((a, b) => a.t - b.t);
    const pics = await Promise.all(list.map((e) => createImageBitmap(e.blob))), w = pics[0].width, h = pics[0].height, cols = Math.min(3, list.length), rows = Math.ceil(list.length / cols), c = document.createElement('canvas'), x = c.getContext('2d'); c.width = cols * w; c.height = rows * (h + 44); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#000';
    list.forEach((e, i) => { const X = (i % cols) * w, Y = (i / cols | 0) * (h + 44); x.drawImage(pics[i], X, Y); x.font = '15px monospace'; x.fillText(`${e.t}s v${VERSION} ${e.text}`.slice(0, 76), X + 4, Y + h + 17, w - 8); x.fillText(`${e.fen.split(' ').slice(0, 2).join(' ')} ${e.px ? e.px.flat().join(',') : ''}`, X + 4, Y + h + 37, w - 8); });
    return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
  }
  get report() { return [`Brettblick ${VERSION}, ${navigator.userAgent.match(/Quest[^;)]*/)?.[0] || 'anderes Gerät'}, ${this.camera.video.videoWidth}x${this.camera.video.videoHeight}`, ...(this.notes || [])].join('\n'); }
  /** Kurzer Zustand für die Tafel. good = läuft, sonst steht da, was gerade fehlt. */
  #live(text, good = false) {
    if (this.why === text && this.liveGood === good) { this.soon = null; return; }
    // Eine neue Meldung erst zeigen, wenn sie kurz stehen bleibt. Sonst flackert der Text bei jedem Bild.
    const now = performance.now(); if (this.soon?.text !== text) this.soon = { text, t: now }; if (this.why && now - this.soon.t < 700) return; this.soon = null; this.why = text; this.liveGood = good; this.#note(text); if (this.state === 'play') this.draw(); }
  #autoTick() {
    const now = performance.now(); if (this.pick !== null && now - this.pickedAt > 8000) this.#choose(null); // vergessene Auswahl darf nichts anhalten
    if (this.busy || this.reading) return;
    if (this.state === 'search' && this.camera.live) { if (now < this.nextAuto || this.poses.length < 5 || !this.#still(0.12, 0.3)) return; this.nextAuto = now + 40; this.reading = this.#autoFind().then(() => { this.noPic = 0; }, (e) => { console.info('Suche: ' + e.message); this.#wake(e); }).finally(() => { this.reading = null; }); return; }
    // Kamera fehlt oder ging verloren: von selbst wieder holen, sobald der Browser sie anbietet
    if (!this.camera.live) { if ((this.base || (this.state === 'search' && (this.camFail || this.reopen))) && now > (this.nextOpen || 0) && ['play', 'camhelp', 'search'].includes(this.state)) { this.nextOpen = now + 3000; this.#regainCamera(); } return; }
    if (this.seat !== null && this.seat !== undefined && this.state === 'play') { const p = this.board.worldToLocal(this.#head()), a = (Math.round(Math.atan2(p.x, p.z) / (Math.PI / 2)) + 4) & 3; if (a === this.seat) this.moveAt = 0; else if (now - (this.moveAt ||= now) > 3000) { this.moveAt = 0; this.#sit(); this.draw(); } }
    const scan = this.state === 'edit' && this.scan; if (!(this.auto || scan) || !this.base || this.pick !== null || now < this.nextAuto || !(this.state === 'play' || scan || (this.state === 'ask' && this.askAuto))) return;
    const m = this.poses.at(-1)?.m; if (!m) return; const look = new THREE.Vector3(0, 0, -1).transformDirection(m), to = this.board.position.clone().sub(this.#head()).normalize();
    if (look.angleTo(to) > 0.75) return this.#live('Schau zum Brett');
    const late = now - (this.steadyAt || now) > 700; if (!this.#still(late ? 0.12 : 0.06, late ? 0.35 : 0.16)) { if (now - (this.steadyAt || now) > 2500) this.#live('Kopf kurz ruhig halten'); return; }
    this.steadyAt = now; this.nextAuto = now + AUTO_MS;
    this.reading = (scan && this.calibrated && !this.relearn ? this.#autoScan() : !this.calibrated || this.relearn ? this.#autoBegin(this.game.fen()) : this.#autoRead()).then(() => { this.noPic = 0; }, (e) => {
      this.#live(/Kamera/.test(e.message) ? 'Warte auf das Kamerabild' : 'Einen Moment …'); console.info('Live: ' + e.message); this.#wake(e);
    }).finally(() => { this.reading = null; });
  }
  async #regainCamera() {
    if (this.regaining) return; this.regaining = true;
    try { if (!(await this.camera.offered())) return; if (await this.#openCamera()) { if (this.state === 'search') return this.draw(); if (this.state === 'camhelp') this.#set('play'); this.#say('Kamera ist da. Ab jetzt sehe ich live mit.', 'good'); } } finally { this.regaining = false; }
  }
  /** Brett ohne Markieren finden. Zwei Bilder müssen dieselbe Stelle zeigen, dann liegen die Linien darauf. */
  async #autoFind() {
    const pic = await this.#shoot(new THREE.Matrix4(), true), r = await this.vision.call('find', { ...pic, ref: undefined, floor: this.floor, since: performance.now() - this.searchFrom }); if (r.lag !== undefined && r.sd < 4) this.lag = r.lag; else if (r.camera) this.lag = r.camera.lag; if (this.state !== 'search') return; this.finds = (this.finds || 0) + 1;
    if (!r.found) { const n = r.near ? 'near' : performance.now() - this.searchFrom > 9000 ? 'tips' : ''; this.part = r.near ? Math.max(this.part || 0, Math.min(1, 0.8 / (r.sd || 9))) : 0; if (n !== this.searching || (r.near && Math.abs(this.part - (this.drawn || 0)) > 0.03)) { this.drawn = this.part; this.searching = n; this.draw(); } return; }
    if (r.sd <= 1.1) { saveCam(r.camera); saveSize(r.pose.cell); }
    this.searching = ''; this.base = null; this.linesOn = true; this.calibrated = false; this.relearn = true; this.lost = this.fails = 0; this.judge.fresh(); this.nextAuto = 0; this.#adopt(r.pose); this.board.live(false); this.board.pieces(null); this.#set('play', { text: this.#startHint(), tone: 'soft' }); this.board.reveal(); this.hands.forEach((h) => this.#buzz(h, 0.6, 80)); this.#live('Brett gefunden', true); this.#note(`Lage: ${r.sd.toFixed(2)} | ${r.fit.join(' ')}`);
  }
  /** Fängt von selbst an, sobald die Figuren richtig stehen. */
  async #autoBegin(fen) {
    const base = this.base, was = this.game.fen(), pic = await this.#shoot(base, true), still = this.sharp, anew = this.fails % 4 === 3 && fen !== START, r = await this.vision.call('begin', { ...pic, fen: anew ? START : fen, still, hold: this.held });
    if (this.busy || this.base !== base || this.game.fen() !== was || !(this.state === 'play' || (this.state === 'edit' && this.scan))) return;
    if (r.pose) this.#adopt(r.pose); this.#take(r.show || (r.pose ? null : this.corr));
    if (r.swap && fen === START) { // Weiß steht auf der anderen Seite: Brett umdrehen statt zu fragen
      this.white = !this.white; const c = [0, 1, 2, 3].map((i) => this.board.corner(i)); this.board.place(c[2], c[0]); this.#dock(); this.#fix(); this.nextAuto = 0; return;
    }
    if (r.ok) {
      if (this.state === 'edit') { this.scan = null; this.#set('play'); }
      this.fails = 0; this.board.hint([]); if (anew) this.#newGame(START); this.loc = r; this.gridRef = Math.max(4, r.score); this.calibrated = true; this.relearn = false; this.relearnAt = 0; this.judge.fresh(); this.judge.usual = 1; this.lost = 0; if (this.seat !== null && this.seat !== undefined) this.#sit();
      if (r.played) { this.#apply([r.played].flat()); return this.#live('Live: ich sehe dein Brett', true); }
      this.msg = { text: r.sd > 1.1 ? 'Brett erkannt. Beweg den Kopf noch kurz im Kreis, dann sitzen die Linien genau.' : 'Brett erkannt. Spiel einfach los.', tone: 'good' }; this.#live('Live: ich sehe dein Brett', true); return this.#evaluate();
    }
    // Es steht etwas anderes da als erwartet: zeigen, was auf dem Brett steht. Dann fehlt nur noch, wer dran ist.
    if (r.seen) {
      if (this.state === 'edit') { this.fails++; return this.#showScan(r.seen); }
      const men = [...r.seen.pos].filter((c) => c !== '.').length; this.unread = r.seen.n >= 3 && men >= 3 && !r.seen.start ? (this.unread || 0) + 1 : 0; if (this.unread && (r.seen.kings || this.unread > 3) && performance.now() - (this.quiet || -1e9) > 20000) { this.#note('Abgelesen: ' + r.seen.pos); return this.#openScan(r.seen); }
    }
    if (this.fails % 5 === 4) this.#note('Start: ' + r.guess);
    // Neu lernen klappt nicht? Dann das Brett ganz neu suchen
    if (this.relearnAt && performance.now() - this.relearnAt > 9000) { this.relearnAt = 0; return this.#seek(); }
    this.fails = (this.fails || 0) + 1; if (this.fails < 2) return this.#live('Ich suche dein Brett …');
    const few = r.bad.length && r.bad.length <= 5 && r.mid > 5; this.board.hint(few ? r.bad : []);
    this.#live(r.score < 9 ? 'Ich finde das Brett noch nicht' : r.hidden > 2 ? 'Schau etwas tiefer aufs Brett' : few ? 'Prüf ' + r.bad.map(sqName).join(', ') : this.startFen === START && !this.game.history().length ? 'Warte auf die Grundstellung' : 'Warte auf die Stellung');
  }
  /** Mitten in der Partie neu ablesen: Das Brett ist eingemessen, es fehlt nur die Stellung. */
  async #autoScan() { const pic = await this.#shoot(this.base, true), seen = await this.vision.call('scan', pic); if (this.state === 'edit' && this.scan) this.#showScan(seen); }
  async #autoRead() {
    const plan = this.judge.plan(performance.now()), { fen } = plan, valid = () => this.auto && !this.busy && this.game.fen() === fen && this.pick === null && (this.state === 'play' || (this.state === 'ask' && this.askAuto));
    const pic = await this.#shoot(this.base, true), { loc, acc, read: r } = await this.vision.call('look', { ...pic, keep: this.sharp, least: this.gridRef * MIN_GRID, ...plan }); if (acc) this.#seat(acc, this.sharp); if (!valid()) return;
    if (!r) {
      if (++this.lost >= 3) this.#live('Ich sehe das Brett nicht ganz'); this.lostAt ||= performance.now(); if (performance.now() - this.lostAt > 5000) { this.lostAt = 0; this.#seek(); } return;
    }
    this.lost = this.lostAt = 0; this.loc = loc; this.last = r; const now = performance.now(), a = this.judge.hear(r, now, this.vision.ms);
    // Lange unklar, und das Netz sieht mehrere Felder anders als die Partie: neu ablesen statt raten
    if (r.belief && !a.take && r.belief.n > 58 && r.belief.bad.length >= 2 && !r.covered && r.moving.length <= 2) { this.oddAt ||= now; if (now - this.oddAt > 9000 && now - (this.quiet || -1e9) > 45000 && this.state === 'play') { this.oddAt = 0; this.#note('Neu ablesen: ' + r.belief.bad.map(sqName).join(' ')); return this.#reread(); } } else this.oddAt = 0;
    if (a.search || this.nextSeek) { this.nextSeek = false; this.#note(a.text); return this.#seek(); }
    if (a.relearn) { this.relearn = true; this.relearnAt = now; this.fails = this.nextAuto = 0; return this.#live(a.text); }
    if (a.soon) this.nextAuto = now + 30; if (a.take) return this.#took(a);
    if (a.idle && this.state === 'ask') this.#set('play'); this.#live(a.text, a.good); if (a.learn) await this.vision.call('learn', { fen, weight: a.learn });
    // Unsicher: lieber fragen als etwas Falsches eintragen
    if (a.ask && this.state === 'play') { const top = r.best[0]; this.cands = top.tag === 'frei' || top.tag === 'flip' ? [top] : r.best.filter((c) => !c.tag && !this.judge.rejected.has(place(c.fen))); if (this.cands.length) { this.#set('ask'); this.askAuto = true; } }
  }
  /** Der Schiedsrichter hat etwas übernommen: anzeigen und neu rechnen. */
  async #took({ take }) {
    this.#note('>> ' + take.text); this.vision.call('mark', { fen: this.game.fen(), text: take.text }).catch(() => {});
    // Seiten getauscht oder Brett umgedreht: Es gilt ab jetzt andersherum
    if (take.tag === 'wende' || take.tag === 'dreh') { const r = await this.vision.call('turn', { fen: this.game.fen() }); this.mirror = false; if (r.pose) this.#adopt(r.pose); this.#take(r.show); }
    this.#set('play', { text: take.text, tone: take.odd ? 'warn' : 'good' }); this.#live('Live: ich sehe dein Brett', true); this.#evaluate();
  }
  /** Kommt länger kein neues Bild, die Kamera schließen. Sie wird gleich danach von selbst neu geöffnet. */
  #wake(e) { if (!/Kamera/.test(e.message)) return; const now = performance.now(); this.noPic ||= now; if (now - this.noPic > 2000) { this.noPic = this.nextOpen = 0; this.reopen = true; this.camera.close(); } }
  #apply(moves, text = null) {
    this.judge.play(moves);
    this.#set('play', { text: text || (moves.length ? 'Gesehen: ' + moves.map(de).join(', ') : 'Stellung unverändert.'), tone: 'good' }); this.#evaluate();
  }
  async #evaluate() {
    const fen = this.game.fen(), turn = this.game.turn(), sign = turn === 'w' ? 1 : -1; this.#showLines(null);
    // Nur wenn es wirklich keinen Zug mehr gibt, ist Schluss. Bei dreimal derselben Stellung spielen viele einfach weiter. Zugeschaut wird immer.
    this.result = this.game.isCheckmate() ? `Schachmatt. ${turn === 'w' ? 'Schwarz' : 'Weiß'} gewinnt.` : this.game.isStalemate() ? 'Patt, also Remis.' : this.game.isInsufficientMaterial() ? 'Remis: Zum Mattsetzen sind zu wenige Figuren da.' : null; this.judge.over = !!this.result;
    if (this.result) { this.lines = null; this.thinking = false; return this.draw(); }
    if (hangs(fen)) { this.lines = null; this.thinking = false; this.msg = { text: `Der ${turn === 'w' ? 'schwarze' : 'weiße'} König steht im Schach. Das muss er zuerst lösen.`, tone: 'warn' }; return this.draw(); } this.thinking = true; this.draw();
    const conv = (ls) => ls.filter(Boolean).slice(0, 3).map((l) => { const g = new Chess(fen), u = l.pv[0], m = g.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); return { san: de(m.san), from: sqIndex(m.from), to: sqIndex(m.to), cp: l.cp === null ? null : l.cp * sign, mate: l.mate === null ? null : l.mate * sign, depth: l.depth }; });
    let first = false; const show = (ls) => { if (this.game.fen() === fen) { this.#showLines(conv(ls)); this.draw(); } };
    try { const ls = await this.engine.analyse(fen, { ms: 1000, onInfo: (l) => { if (!first && l[0].depth >= 7) { first = true; show(l); } } }); if (ls && this.game.fen() === fen) { this.thinking = false; show(ls); } }
    catch (e) { this.thinking = false; this.#say(e.message, 'warn'); }
  }
  #showLines(ls) {
    this.lines = ls; const b = ls?.[0]; this.board.showMove(b?.from, b?.to); this.tag.mesh.visible = !!b;
    if (b) { const towards = ((b.to >> 3) - (b.from >> 3)) * (this.white ? 1 : -1) < 0, ev = evalText(b.cp, b.mate); // kommt der Pfeil auf den Nutzer zu, hängt das Schild höher
      drawTag(this.tag, b.san, ev.replace('Matt in ', '#')); this.tagAt = { to: b.to, up: towards ? 2.7 : 1.8 }; this.#placeTag(); drawEvalBar(this.bar, winShare(b.cp, b.mate), ev.replace('Matt in ', '#'), !this.white); }
  }

  #placeTag() { const t = this.tagAt; if (!t) return; this.tag.mesh.position.copy(sqLocal(t.to, 0).applyMatrix4(this.board.matrixWorld)); this.tag.mesh.position.y += Math.max(0.095, this.board.scale.x * t.up); }

  // ---------- Zeichnen ----------
  draw() { this.board.live(this.manual || (this.calibrated && this.liveGood)); this.board.lines.visible = this.linesOn !== false && !['search', 'place', 'adjust'].includes(this.state); const f = this.calibrated || this.manual ? this.game.fen() : null; if (f !== this.ghostFen) { this.ghostFen = f; this.board.pieces(f && posOf(f)); } if (['search', 'place', 'adjust'].includes(this.state)) this.#drawHint(); else this.#drawPanel(); }
  #drawHint() {
    const s = this.hint; s.begin(); s.card();
    if (this.state === 'search') {
      const f = this.camFail, near = this.searching === 'near', tips = this.searching === 'tips', c = s.ctx;
      if (f) {
        s.text('Ich komme noch nicht an die Kamera', 60, 112, 54, { w: 800, max: 980 }); s.wrap(noCameraHeadset() ? 'Diese Quest gibt dem Browser keine Kamera. Das können nur Quest 3 und 3S.' : 'Meta-Taste, Einstellungen, Datenschutz und Sicherheit, Browser: dort „Headset-Kameras“ einschalten. Danach geht es hier von selbst weiter.', 60, 182, 38, 980, 50, { color: C.soft });
        s.button('camretry', this.busy ? 'Ich suche …' : 'Nochmal versuchen', 60, 332, 520, 104, { primary: true, size: 44, disabled: this.busy }); s.button('nocam', 'Ohne Kamera', 600, 332, 440, 104, { size: 42 });
      } else {
        s.text(near ? 'Gefunden! Beweg den Kopf im Kreis' : 'Schau auf dein Schachbrett', 60, 116, near ? 54 : 62, { w: 800, max: 980 });
        s.wrap(near ? 'Langsam, so groß wie ein Teller, das Brett bleibt im Blick. So messe ich genau aus, wo es steht.' : tips ? 'Noch nichts gefunden. Geh etwas näher ran, mach mehr Licht an und schau von schräg oben, bis du das ganze Brett siehst.' : 'Ich finde es von selbst und lege jede Linie darauf. Du musst nichts drücken.', 60, 188, 40, 980, 52, { color: C.soft });
        if (near) { rr(c, 60, 352, 580, 64, 32); c.fillStyle = 'rgba(255,255,255,.14)'; c.fill(); rr(c, 60, 352, Math.max(64, 580 * (this.part || 0)), 64, 32); c.fillStyle = C.good; c.fill(); }
        else { c.beginPath(); c.arc(84, 386, 18, 0, 7); c.fillStyle = C.warn; c.fill(); } s.text(near ? 'Ich messe …' : this.camera.live ? 'Ich suche das Brett …' : 'Kamera startet …', 122, 402, 44, { w: 750, max: 520 }); s.button('redraw', 'Selbst markieren', 680, 332, 360, 104, { size: 38 });
      }
    } else if (this.state === 'place') {
      s.text('Zieh ein Viereck über dein Brett', 60, 112, 58, { w: 800, max: 980 });
      const y = s.wrap('Halt die Controller-Spitze an eine Ecke der 64 Felder. Drück den Zeigefinger-Knopf, zieh zur gegenüberliegenden Ecke und lass los.', 60, 186, 40, 980, 54, { color: C.soft });
      if (this.msg) s.wrap(this.msg.text, 60, y + 20, 36, 980, 46, { color: C.warn, w: 650 }); else s.text('Der Holzrand gehört nicht dazu.', 60, y + 24, 40, { w: 700, color: C.accent });
    } else {
      s.text('Liegt das Gitter genau auf den Feldern?', 60, 112, 54, { w: 800, max: 980 });
      s.wrap('Wenn nicht: Greif eine weiße Kugel mit dem Controller und zieh sie auf die Ecke.', 60, 182, 40, 980, 52, { color: C.soft });
      s.button('ok', 'Passt', 60, 312, 300, 108, { primary: true, size: 46 }); s.button('redraw', 'Neu ziehen', 380, 312, 290, 108); s.button('side', this.white ? 'Ich spiele Weiß' : 'Ich spiele Schwarz', 690, 312, 350, 108, { size: 36 });
    }
    s.end();
  }
  #drawPanel() {
    const s = this.panel; s.begin(); s.card(); const st = this.state, c = s.ctx, P = 56, W = s.w - 2 * P, flip = !this.white;
    if (st === 'grid') { this.#drawGrid(s, P, W); return s.end(); }
    if (st === 'camhelp') { this.#drawCamHelp(s, P, W); return s.end(); }
    if (st === 'edit') { this.#drawEdit(s, P, W, flip); return s.end(); }
    if (st === 'menu') {
      s.text('Mehr', P, 120, 64, { w: 800 }); s.text('Version ' + VERSION, s.w - P, 118, 34, { color: C.soft, align: 'right', max: 260 }); let y = 180;
      for (const [id, l] of [['new', 'Neue Partie'], ['reread', 'Brett neu ablesen'], ['seek', 'Brett neu suchen'], ['tune', 'Linien von Hand zurechtziehen'], ['lines', this.linesOn === false ? 'Linien einblenden' : 'Linien ausblenden'], ['edit', 'Stellung selbst eingeben'], ['replace', 'Brett selbst markieren'], ['recal', 'Kameragitter prüfen']]) { s.button(id, l, P, y, W, 100, { size: 42 }); y += 113; }
      s.button('back', 'Zurück zur Partie', P, s.h - 190, W, 130, { primary: true, size: 48 }); return s.end();
    }
    if (st === 'ask' || st === 'promo') {
      const odd = this.cands?.[0]?.tag === 'frei', twice = this.cands?.[0]?.tag === 'flip', who = this.game.turn() === 'w' ? 'Schwarz' : 'Weiß';
      s.text(st === 'ask' ? (odd || twice ? 'Stimmt das so?' : 'Welcher Zug war es?') : 'Worin umwandeln?', P, 124, 64, { w: 800 }); let y = 180;
      if (st === 'ask') {
        s.wrap(odd ? this.judge.tell(this.cands[0]) : twice ? `${who} hat ${this.cands[0].moves.map(de).join(', ')} gezogen, obwohl ${who === 'Weiß' ? 'Schwarz' : 'Weiß'} dran war.` : 'Zwei Züge sehen im Bild fast gleich aus.', P, 184, 40, W, 50, { color: C.soft }); y = odd || twice ? 340 : 240;
        this.cands.slice(0, 4).forEach((k, i) => { s.button('cand', odd ? 'Ja, so steht es' : twice ? 'Ja, das stimmt' : k.moves.map(de).join(', ') || 'Kein Zug', P, y, W, 130, { size: 52, primary: i === 0 }); s.buttons.at(-1).data = i; y += 156; }); s.button('none', odd || twice ? 'Nein, nichts ändern' : 'Keiner davon', P, s.h - 190, W, 130, { size: 44 });
      }
      else for (const [t, l] of [['q', 'Dame'], ['n', 'Springer'], ['r', 'Turm'], ['b', 'Läufer']]) { s.button('promo', l, P, y, W, 130, { size: 48 }); s.buttons.at(-1).data = t; y += 156; }
      return s.end();
    }
    // Partieansicht
    const b = this.lines?.[0], turn = this.game.turn() === 'w' ? 'Weiß' : 'Schwarz';
    if (b) {
      s.text(`Bester Zug für ${turn}`, P, 100, 40, { w: 650, color: C.soft });
      const pc = this.game.get(sqName(b.from)); rr(c, P, 128, 150, 150, 34); c.fillStyle = C.light; c.fill(); if (pc) drawPiece(c, pc.color === 'w' ? pc.type.toUpperCase() : pc.type, P + 13, 140, 124);
      s.text(b.san, P + 182, 252, 150, { w: 850, max: 420 }); s.text(evalText(b.cp, b.mate), s.w - P, 244, 84, { w: 800, color: C.accent, align: 'right', max: 280 });
    } else {
      s.text(this.result ? 'Partie beendet' : this.busy ? 'Moment …' : this.thinking ? 'Stockfish rechnet …' : `${turn} ist am Zug`, P, 128, 70, { w: 800, max: W });
      if (this.result) { const y = s.wrap(this.result, P, 194, 44, W, 50, { color: C.accent, w: 700 }); if (!this.manual) s.wrap('Stell neu auf, dann geht es von selbst weiter.', P, y + 2, 36, W, 44, { color: C.soft }); }
      else if (this.msg) s.wrap(this.msg.text, P, 194, 40, W, 50, { color: this.msg.tone === 'warn' ? C.warn : this.msg.tone === 'good' ? C.good : C.soft, w: 600 });
    }
    const h = this.game.history({ verbose: true }), lm = h.at(-1), by = 312, bs = 540;
    drawMiniBoard(s, posOf(this.game.fen()), P, by, bs, { flip, zones: st === 'play' && !this.busy && !this.result, pick: this.pick, targets: this.targets, move: b && this.pick === null ? [b.from, b.to] : null, last: lm ? [sqIndex(lm.from), sqIndex(lm.to)] : null });
    // Zugliste
    const lx = P + bs + 36, lw = s.w - P - lx; s.text('Züge', lx, by + 38, 38, { w: 750, color: C.soft });
    const rows = []; let n = 1; h.forEach((m) => { if (m.color === 'w') rows.push([n++, de(m.san), '']); else if (rows.length) rows.at(-1)[2] = de(m.san); else rows.push([n++, '…', de(m.san)]); });
    if (!rows.length) s.text('Noch keine', lx, by + 100, 36, { w: 500, color: C.soft });
    rows.slice(-6).forEach((r, i, a) => { const y = by + 100 + i * 54, on = i === a.length - 1; s.text(r[0] + '.', lx, y, 30, { color: C.soft }); s.text(r[1], lx + 58, y, 36, { w: 750, max: lw / 2 - 40, color: on && !r[2] ? C.accent : C.ink }); s.text(r[2], lx + 58 + (lw - 58) / 2 + 6, y, 36, { w: 750, max: lw / 2 - 34, color: on && r[2] ? C.accent : C.ink }); });
    // Wer ist dran? Antippen ändert es, von selbst ändert es sich nur durch einen Zug
    const wy = by + bs - 96, ww = (lw - 12) / 2; s.text('Am Zug', lx, wy - 20, 34, { w: 700, color: C.soft });
    for (const [i, k] of [[0, 'w'], [1, 'b']]) { const x = lx + i * (ww + 12), on = this.game.turn() === k; rr(c, x, wy, ww, 96, 26); c.fillStyle = on ? C.accent : '#8d877c'; c.fill(); drawPiece(c, k === 'w' ? 'K' : 'k', x + ww / 2 - 38, wy + 10, 76); if (!this.busy) s.zone('who', x, wy, ww, 96, k); }
    // Alternativen
    const ay = by + bs + 22, alt = this.lines?.slice(1) || [], bw = (W - 20) / 2;
    alt.forEach((l, i) => { rr(c, P + i * (bw + 20), ay, bw, 88, 28); c.fillStyle = C.panel2; c.fill(); s.text(`${i + 2}.`, P + i * (bw + 20) + 26, ay + 58, 34, { color: C.soft }); s.text(l.san, P + i * (bw + 20) + 72, ay + 60, 44, { w: 800, max: 170 }); s.text(evalText(l.cp, l.mate), P + i * (bw + 20) + bw - 26, ay + 59, 38, { w: 700, color: C.soft, align: 'right', max: 170 }); });
    if (b && this.msg) s.text(this.msg.text, P, ay + 128, 34, { w: 600, max: W, color: this.msg.tone === 'warn' ? C.warn : C.good });
    if (this.result) s.button('new', 'Neue Partie', P, s.h - 258, W, 122, { primary: true, size: 58 });
    else if (this.manual) s.button('camretry', this.busy ? 'Ich suche …' : 'Kamera einschalten', P, s.h - 238 - 20, W, 122, { primary: true, size: 52, disabled: this.busy });
    else if (this.auto && !this.busy) {
      // Live-Anzeige statt Knopf. Antippen liest sofort.
      const y = s.h - 258, on = this.liveGood, t = this.why || 'Ich suche dein Brett …'; rr(c, P, y, W, 122, 34); c.fillStyle = on ? '#12382a' : '#3a3113'; c.fill(); c.lineWidth = 4; c.strokeStyle = s.hover === 'analyse' ? '#ffffff' : on ? C.good : C.warn; c.stroke();
      c.beginPath(); c.arc(P + 58, y + 61, 20, 0, 7); c.fillStyle = on ? C.good : C.warn; c.fill(); s.text(t, P + 104, y + 78, 48, { w: 800, max: W - 140 }); s.zone('analyse', P, y, W, 122);
    }
    else s.button('analyse', this.busy ? 'Ich schaue …' : 'Analysieren', P, s.h - 238 - 20, W, 122, { primary: true, size: 58, disabled: this.busy });
    const ty = s.h - 118, w1 = 214, w3 = 146, w4 = 176, w2 = W - w1 - w3 - w4 - 48; s.button('undo', 'Zug zurück', P, ty, w1, 82, { size: 34, disabled: !(h.length || this.judge.older.length) || this.busy });
    if (this.manual) s.button('auto', 'Ohne Kamera', P + w1 + 16, ty, w2, 82, { size: 34, disabled: true });
    else { s.button('auto', this.auto ? '    Live an' : '    Live aus', P + w1 + 16, ty, w2, 82, { size: 34 }); c.beginPath(); c.arc(P + w1 + 16 + 54, ty + 41, 14, 0, 7); c.fillStyle = this.auto ? C.good : '#6b7485'; c.fill(); }
    s.button('turn', 'Drehen', P + W - w3 - w4 - 16, ty, w4, 82, { size: 34, disabled: this.busy });
    s.button('more', 'Mehr', P + W - w3, ty, w3, 82, { size: 34, disabled: this.busy });
    s.end();
  }
  #drawCamHelp(s, P, W) {
    const f = this.camFail, old = noCameraHeadset(); let y = 200; s.text('Die Kamera ist noch zu', P, 124, 64, { w: 800, max: W });
    if (old) y = s.wrap(`${old} gibt dem Browser keine Kamera. Das können nur Quest 3 und Quest 3S. Du kannst die Züge aber antippen.`, P, y, 44, W, 58, { color: C.soft });
    else if (f?.kind === 'busy') y = s.wrap('Eine andere App benutzt gerade die Kamera, zum Beispiel eine Aufnahme oder ein Anruf. Schließ sie und versuch es noch einmal.', P, y, 44, W, 58, { color: C.soft });
    else {
      y = s.wrap('Die Quest hat dem Browser nur die virtuelle Kamera erlaubt. Zum Brettsehen braucht er die Headset-Kameras.', P, y, 40, W, 52, { color: C.soft }) + 34;
      for (const [i, t] of ['Meta-Taste drücken, dann Einstellungen (Settings).', 'Datenschutz und Sicherheit (Privacy & safety), dann Browser.', 'Headset-Kameras (Headset cameras) einschalten.', 'Hierher zurück und „Nochmal versuchen“.'].entries()) { s.text(String(i + 1), P, y, 52, { w: 850, color: C.accent }); y = s.wrap(t, P + 60, y, 42, W - 60, 52, { w: 650, color: C.ink }) + 22; }
    }
    if (this.msg) s.text(this.msg.text, P, y + 24, 38, { w: 700, color: this.msg.tone === 'warn' ? C.warn : C.soft, max: W });
    s.wrap('Angaben: ' + (f?.info || f?.message || 'keine'), P, s.h - 356, 26, W, 34, { color: C.soft });
    s.button('camretry', this.busy ? 'Ich suche …' : 'Nochmal versuchen', P, s.h - 262, W, 110, { primary: true, size: 52, disabled: this.busy }); s.button('nocam', 'Ohne Kamera spielen', P, s.h - 136, W, 90, { size: 42, disabled: this.busy });
  }
  #drawGrid(s, P, W) {
    const c = s.ctx, im = this.snap, pc = this.loc.corners; s.text('Sitzt das Gitter?', P, 116, 64, { w: 800 });
    s.wrap('Die blauen Linien sollen auf den Feldern liegen. Wenn nicht, zieh die Punkte an die Ecken.', P, 180, 38, W, 48, { color: C.soft });
    // Ausschnitt rund ums Brett
    if (!this.crop) { const xs = pc.map((p) => p[0]), ys = pc.map((p) => p[1]), m = 0.22 * (Math.max(...xs) - Math.min(...xs)); let w = Math.max(Math.max(...xs) - Math.min(...xs) + 2 * m, (Math.max(...ys) - Math.min(...ys) + 2 * m) * W / 700); this.crop = [(Math.max(...xs) + Math.min(...xs)) / 2 - w / 2, (Math.max(...ys) + Math.min(...ys)) / 2 - w * 350 / W, w]; }
    const [cx, cy, cw] = this.crop, k = W / cw, oy = 270, hh = 700, X = (p) => [P + (p[0] - cx) * k, oy + (p[1] - cy) * k];
    c.save(); rr(c, P, oy, W, hh, 30); c.clip(); c.fillStyle = '#000'; c.fillRect(P, oy, W, hh); c.drawImage(im, P - cx * k, oy - cy * k, im.width * k, im.height * k);
    const H = cornersToH(pc), at = (x, y) => { const w = H[6] * x + H[7] * y + H[8]; return X([(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w]); };
    for (const [col, lw] of [['rgba(0,20,30,.6)', 8], [C.accent, 4]]) { c.strokeStyle = col; c.lineWidth = lw; c.beginPath(); for (let i = 0; i <= 8; i++) { c.moveTo(...at(i, 0)); c.lineTo(...at(i, 8)); c.moveTo(...at(0, i)); c.lineTo(...at(8, i)); } c.stroke(); }
    c.restore(); const name = ['a1', 'h1', 'h8', 'a8'];
    pc.forEach((p, i) => { const [x, y] = X(p); c.beginPath(); c.arc(x, y, 24, 0, 7); c.fillStyle = '#fff'; c.fill(); c.lineWidth = 6; c.strokeStyle = '#0a9fe0'; c.stroke(); s.text(name[i], x, y + 9, 24, { w: 800, color: '#15181f', align: 'center' }); s.zone('corner', x - 46, y - 46, 92, 92, i); });
    s.button('gridok', 'Passt', P, s.h - 260, W, 122, { primary: true, size: 56 }); s.button('gridno', 'Neues Bild', P, s.h - 118, W, 82, { size: 38 });
  }
  #drawEdit(s, P, W, flip) {
    const k = this.scan, c = s.ctx, busy = k && k.n < 2, doubt = k?.doubt || [], men = this.setup.filter((x) => x !== '.').length;
    s.text(!k ? 'Stellung eingeben' : busy ? 'Ich lese dein Brett …' : 'So sehe ich dein Brett', P, 100, 58, { w: 800 });
    if (this.msg) s.wrap(this.msg.text, P, 150, 30, W, 36, { color: C.warn, w: 650 });
    else if (this.spot !== null) s.text(`${sqName(this.spot)}: Welche Figur steht hier?`, P, 154, 36, { w: 650, color: C.accent, max: W });
    else if (!k) s.text('Feld antippen, dann die Figur. Oder erst die Figur, dann Felder.', P, 154, 34, { w: 500, color: C.soft, max: W });
    else s.text(busy ? 'Halt den Kopf kurz ruhig und nimm die Hände vom Brett.' : doubt.length ? 'Gelbe Felder sind unsicher. Antippen und Figur wählen.' : 'Passt alles? Dann sag nur noch, wer dran ist.', P, 154, 36, { w: 600, color: doubt.length || busy ? C.warn : C.good, max: W });
    const x0 = P + (W - 620) / 2, y0 = 186, q = 620 / 8; drawMiniBoard(s, this.setup, x0, y0, 620, { flip, zones: true, pick: this.spot });
    for (const d of doubt) { const f = d & 7, r = d >> 3; rr(c, x0 + (flip ? 7 - f : f) * q + 4, y0 + (flip ? r : 7 - r) * q + 4, q - 8, q - 8, 12); c.lineWidth = 7; c.strokeStyle = C.warn; c.stroke(); }
    const n = (W - 6 * 12) / 7; [...'PNBRQK.pnbrqk'].forEach((t, i) => { if (t === '.') return; const j = i > 6 ? i - 7 : i, x = P + j * (n + 12), y = 830 + (i > 6 ? 1 : 0) * 98, on = this.brush === t; rr(c, x, y, n, 88, 22); c.fillStyle = on ? C.accent : C.light; c.fill(); drawPiece(c, t, x + n / 2 - 38, y + 6, 76); s.zone('brush', x, y, n, 88, t); });
    s.button('wipe', 'Leer', P + 6 * (n + 12), 830, n, 186, { size: 34, primary: this.brush === '.' });
    const can = k ? k.turns ?? 'wb' : 'wb', y = s.h - 236; s.button('turnw', 'Weiß ist dran', P, y, W / 2 - 8, 116, { primary: can.includes('w'), size: 44, disabled: busy || men < 2 }); s.button('turnb', 'Schwarz ist dran', P + W / 2 + 8, y, W / 2 - 8, 116, { primary: can.includes('b'), size: 44, disabled: busy || men < 2 });
    const w = (W - 32) / 3; s.button('around', 'Brett drehen', P, y + 134, w, 72, { size: 32 }); s.button('clear', 'Leeren', P + w + 16, y + 134, w, 72, { size: 32 }); s.button('back', 'Abbrechen', P + 2 * (w + 16), y + 134, w, 72, { size: 32 });
  }

  // ---------- Bild für Bild ----------
  #frame(f) {
    const xr = this.renderer.xr;
    if (f && xr.isPresenting) {
      const vp = f.getViewerPose(xr.getReferenceSpace());
      if (vp) { this.poses.push({ t: performance.now(), m: new THREE.Matrix4().fromArray(vp.transform.matrix) }); if (this.poses.length > 90) this.poses.shift(); }
      this.scene.updateMatrixWorld(); this.#dragMove(); this.#follow(f);
      const head = this.poses.length ? this.#head() : new THREE.Vector3(0, 1.5, 0), t = performance.now() / 1000;
      for (const h of this.hands) this.#updateHand(h);
      this.#hover(); this.#autoTick();
      if (this.hint.mesh.visible) this.#floatHint(head);
      this.handles.forEach((m, i) => { if (m.visible) m.position.copy(this.board.corner(i)); });
      if (this.tag.mesh.visible) { this.tag.mesh.lookAt(head); this.tag.mesh.scale.setScalar(1 + 0.02 * Math.sin(t * 3)); }
      this.board.tick(t);
    }
    this.renderer.render(this.scene, this.cam3);
  }
  #floatHint(head) {
    const m = this.poses.at(-1)?.m; if (!m) return; const fwd = new THREE.Vector3(0, 0, -1).transformDirection(m), flat = new THREE.Vector3(fwd.x, 0, fwd.z); if (flat.lengthSq() < 0.01) return; flat.normalize();
    const tilt = Math.max(-0.75, Math.min(0.2, Math.asin(fwd.y) + 0.36)), target = head.clone().addScaledVector(flat, 0.82 * Math.cos(tilt)); target.y += 0.82 * Math.sin(tilt);
    const p = this.hint.mesh.position, holding = this.hands.some((h) => h.aim?.surface === this.hint);
    if (!this.hintInit) { p.copy(target); this.hintInit = true; } else if (!holding && p.distanceTo(target) > 0.25) p.lerp(target, 0.05);
    this.hint.mesh.lookAt(head);
  }
  #updateHand(h) {
    const on = !!h.src && h.src.targetRayMode === 'tracked-pointer'; h.c.visible = on; h.dot.visible = on; h.aim = on ? this.#aim(h) : null; if (!on) return;
    const tipMode = (this.state === 'place' || this.state === 'adjust') && !h.aim;
    if (tipMode) { h.dot.position.copy(this.#tip(h)); h.ray.scale.z = 0.03; } else if (h.aim) { h.dot.position.copy(h.aim.point); h.ray.scale.z = h.aim.dist; } else { h.dot.visible = false; h.ray.scale.z = 0.25; }
    if (this.gridDrag?.h === h && h.aim?.surface === this.panel && this.state === 'grid') { const [cx, cy, cw] = this.crop, k = (this.panel.w - 112) / cw; this.loc.corners[this.gridDrag.i] = [(h.aim.uv.x * this.panel.w - 56) / k + cx, ((1 - h.aim.uv.y) * this.panel.h - 270) / k + cy]; this.loc.edited = true; this.draw(); }
    // A oder X = Analysieren
    const a = !!h.src.gamepad?.buttons?.[4]?.pressed; if (a && !h.btn) { this.#buzz(h); this.analyse(); } h.btn = a;
  }
  #hover() {
    for (const s of [this.hint, this.panel]) { const a = this.hands.find((h) => h.aim?.surface === s && h.aim.button && h.aim.button.data === undefined)?.aim.button.id || null; if (a !== s.hover) { s.hover = a; if (s.mesh.visible) this.draw(); } }
    const q = this.hands.find((h) => h.aim?.square !== undefined)?.aim.square; this.board.mark(this.board.cursor, this.state === 'play' || this.state === 'edit' ? q : null);
  }
}
