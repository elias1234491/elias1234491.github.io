import * as THREE from 'three';
import { Chess, validateFen } from '../vendor/chess.js';
import { BoardView, sqLocal } from './scene.js';
import { Surface, C, rr, drawMiniBoard, drawEvalBar, drawTag, de, evalText, winShare } from './ui.js';
import { drawPiece } from './pieces.js';
import { Engine } from './engine.js';
import { Camera, CameraError } from './camera.js';
import { cornersToH } from './vision.js';
import { NO_SHIFT, refOf } from './camera-model.js';

const START = new Chess().fen(), MIN_MARGIN = 2, MIN_QUALITY = 0.45, MIN_GRID = 0.5, AUTO_MS = 100;
const sqName = (s) => 'abcdefgh'[s & 7] + ((s >> 3) + 1), sqIndex = (n) => 'abcdefgh'.indexOf(n[0]) + (n[1] - 1) * 8;
const posOf = (fen) => { const o = new Array(64).fill('.'); fen.split(' ')[0].split('/').forEach((row, r) => { let f = 0; for (const c of row) { if (c >= '1' && c <= '8') f += +c; else o[(7 - r) * 8 + f++] = c; } }); return o; };
const place = (fen) => fen.split(' ')[0];
const NAME = { p: 'Bauer', n: 'Springer', b: 'Läufer', r: 'Turm', q: 'Dame', k: 'König' };
const TALL = { p: 0.9, r: 1, n: 1.15, b: 1.35, q: 1.55, k: 1.7 }; // übliche Figurenhöhe in Feldbreiten
/** Quest 2 und Pro geben dem Browser keine Kamera. */
export const noCameraHeadset = () => navigator.userAgent.match(/Quest (2|Pro)\b/)?.[0] || null;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Einmal eingemessene Kamera merken: Beim nächsten Start sitzen die Linien sofort richtig
const SIZE_KEY = 'brettblick-feld', loadSize = () => { try { const v = +localStorage.getItem(SIZE_KEY); return v > 0.015 && v < 0.1 ? v : 0; } catch { return 0; } };
const saveSize = (v) => { try { localStorage.setItem(SIZE_KEY, v); } catch { /* egal */ } };
const CAM_KEY = 'brettblick-kamera', loadCam = () => { try { const c = JSON.parse(localStorage.getItem(CAM_KEY)); return c && ['f', 'yaw', 'pitch', 'roll', 'tx', 'ty', 'tz', 'lag'].every((k) => Number.isFinite(c[k])) && Math.abs(c.lag) < 0.34 && c.f > 0.5 && c.f < 0.95 && Math.abs(c.pitch) < 0.35 && Math.abs(c.yaw) < 0.12 ? c : null; } catch { return null; } };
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
    this.poses = []; this.hands = []; this.white = true; this.manual = false; this.camFail = null; this.base = null; this.corr = { ...NO_SHIFT }; this.shift = { ...NO_SHIFT };
    this.auto = true; try { this.auto = localStorage.getItem('brettblick-auto') !== '0'; } catch { /* ohne Speicher einfach an */ }
    this.nextAuto = 0; this.rejected = new Set(); this.engineError = null; this.engine.ready.catch((e) => { this.engineError = e.message; });
    for (const i of [0, 1]) this.#hand(i);
    this.#newGame(START);
    this.renderer.setAnimationLoop((t, f) => this.#frame(f));
  }
  #newGame(fen) { this.game = new Chess(fen); this.startFen = fen; this.lines = null; this.result = null; this.relearn = true; this.rejected?.clear(); this.seen = this.doubt = null; this.fails = 0; }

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
  #sit() { const p = this.board.worldToLocal(this.#head()); this.seat = (Math.round(Math.atan2(p.x, p.z) / (Math.PI / 2)) + 4) & 3; if (this.seat % 2 === 0) this.white = this.seat === 0; this.#dock(); if (this.tag.mesh.visible) this.#placeTag(); }
  /** Rahmen an seine Stelle setzen: feste Ausgangslage plus eingerastete Korrektur. */
  #lay() {
    const c = this.shift; new THREE.Matrix4().compose(new THREE.Vector3(c.dx, c.dy, c.dz), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), c.turn), new THREE.Vector3().setScalar(this.size0 * Math.exp(c.size))).premultiply(this.base).decompose(this.board.position, this.board.quaternion, this.board.scale);
    this.board.updateMatrixWorld(true);
  }
  /** Merkt sich das gezogene Viereck als Ausgangslage. Ab hier hält ein Raumanker es fest, und die Kamera rückt es nach. */
  #fix() {
    const s = this.board.scale.x; this.size0 = s; this.seat = null; this.base = new THREE.Matrix4().compose(this.board.position, this.board.quaternion, new THREE.Vector3(1, 1, 1));
    this.ref = [[-4, 4], [4, 4], [4, -4], [-4, -4]].map(([x, z]) => [x * s, 0, z * s]); this.corr = { ...NO_SHIFT }; this.shift = { ...NO_SHIFT };
    this.anchor?.delete?.(); this.anchor = null; this.wantAnchor = true; this.calibrated = false; this.relearn = true; this.lost = this.fails = this.blur = 0; this.doubt = null; this.nextAuto = 0; this.vision.call('init').catch(console.warn);
  }
  /** Von vorn: Brett selbst suchen. Die laufende Partie bleibt. */
  #seek() { this.base = null; this.anchor?.delete?.(); this.anchor = null; this.calibrated = false; this.relearn = true; this.lost = this.fails = this.blur = 0; this.doubt = this.seen = null; this.qOk = 1; this.nextAuto = 0; this.manual = false; this.board.hint([]); this.board.live(false); this.vision.call('init', { camera: loadCam(), size: loadSize() }).catch(console.warn); this.#set('search'); }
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
    if (r.moved) this.#say('Brett verschoben. Die Linien sind wieder drauf.', 'good'); else if (keep && r.n >= 8 && r.sd < 0.9) { saveCam(r.camera); saveSize(r.size); }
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
    else if (id === 'undo') { this.rejected.add(place(this.game.fen())); this.seen = null; this.game.undo(); this.doubt = null; this.msg = null; this.#evaluate(); }
    else if (id === 'auto') { this.auto = !this.auto; this.nextAuto = 0; try { localStorage.setItem('brettblick-auto', this.auto ? '1' : '0'); } catch { /* egal */ } this.#say(this.auto ? 'Live an: Ich sehe jeden Zug von selbst.' : 'Live aus: Drück nach jedem Zug Analysieren.', 'good'); }
    else if (id === 'more') this.#set('menu');
    else if (id === 'back') this.#set('play');
    else if (id === 'new') { this.#newGame(START); this.#showLines(null); if (this.manual) this.#byHand(); else this.#set('play', { text: this.#startHint(), tone: 'soft' }); }
    else if (id === 'recal') { saveCam(null); this.#fix(); this.#set('play'); this.analyse(); }
    else if (id === 'edit') { this.setup = posOf(this.game.fen()); this.brush = 'P'; this.#set('edit'); }
    else if (id === 'sq' && this.state === 'play') { this.#tapSquare(b.data); h.from = this.pick; }
    else if (id === 'sq') { this.setup[b.data] = this.setup[b.data] === this.brush ? '.' : this.brush; this.draw(); }
    else if (id === 'brush') { this.brush = b.data; this.draw(); }
    else if (id === 'clear') { this.setup.fill('.'); this.draw(); }
    else if (id === 'turnw' || id === 'turnb') this.#finishEdit(id === 'turnw' ? 'w' : 'b');
    else if (id === 'cand') { const c = this.cands[b.data]; this.#apply(c.moves); }
    else if (id === 'none') this.cands.forEach((c) => c.moves.length && this.rejected.add(place(c.fen))), this.#set('play', { text: 'Zeig den Zug selbst: erst auf die Figur tippen, dann auf das Zielfeld.', tone: 'warn' });
    else if (id === 'gridok') this.#acceptGrid();
    else if (id === 'gridno') { this.#set('play'); this.analyse(); }
    else if (id === 'corner') this.gridDrag = { h, i: b.data };
    else if (id === 'promo') this.#move({ ...this.promo, promotion: b.data });
  }
  #startHint() { const s = this.startFen === START ? 'Stell die Figuren in die Grundstellung' : 'Stell die Figuren so auf wie hier'; return s + (this.auto ? '. Dann geht es von selbst los.' : ' und drück Analysieren.'); }
  #finishEdit(turn) {
    let f = ''; for (let r = 7; r >= 0; r--) { let e = 0; for (let k = 0; k < 8; k++) { const c = this.setup[r * 8 + k]; if (c === '.') e++; else { if (e) f += e; e = 0; f += c; } } if (e) f += e; if (r) f += '/'; }
    const at = (n) => this.setup[sqIndex(n)]; let cr = '';
    if (at('e1') === 'K') { if (at('h1') === 'R') cr += 'K'; if (at('a1') === 'R') cr += 'Q'; } if (at('e8') === 'k') { if (at('h8') === 'r') cr += 'k'; if (at('a8') === 'r') cr += 'q'; }
    const fen = `${f} ${turn} ${cr || '-'} - 0 1`, v = validateFen(fen);
    let ok = v.ok; if (ok) { try { const g = new Chess(fen); const king = g.findPiece({ type: 'k', color: turn === 'w' ? 'b' : 'w' })[0]; ok = !g.isAttacked(king, turn); } catch { ok = false; } }
    if (!ok) return this.#say('Diese Stellung geht nicht. Es braucht genau einen König pro Seite, und wer nicht am Zug ist, darf nicht im Schach stehen.', 'warn');
    this.#newGame(fen); this.#set('play'); this.#evaluate();
  }
  #tapSquare(s) {
    if (this.state === 'edit') { this.setup[s] = this.setup[s] === this.brush ? '.' : this.brush; return this.draw(); }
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
  #move(m) { this.game.move(m); this.rejected.delete(place(this.game.fen())); this.seen = null; this.#set('play', { text: `Zug eingetragen: ${de(this.game.history().at(-1))}`, tone: 'good' }); this.#evaluate(); }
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

  async analyse() {
    if (this.busy || this.state !== 'play' || this.result) return;
    if (this.auto && this.calibrated && this.camera.live) { this.#choose(null); this.nextAuto = 0; this.stuckAt = 1; this.rejected.clear(); this.#say('Ich schaue genau hin …'); return this.#evaluate(); }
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
    if (r.quality < MIN_QUALITY) return this.#set('play', { text: 'Ich erkenne die Figuren gerade nicht sicher. Ist eine Hand im Bild? Drück noch einmal oder tippe den Zug selbst.', tone: 'warn' });
    if (b.margin < MIN_MARGIN) { this.cands = r.best; return this.#set('ask'); }
    this.#apply(b.moves);
  }
  // ---------- Live ----------
  /** Kurzer Zustand für die Tafel. good = läuft, sonst steht da, was gerade fehlt. */
  #live(text, good = false) {
    if (this.why === text && this.liveGood === good) { this.soon = null; return; }
    // Eine neue Meldung erst zeigen, wenn sie kurz stehen bleibt. Sonst flackert der Text bei jedem Bild.
    const now = performance.now(); if (this.soon?.text !== text) this.soon = { text, t: now }; if (this.why && now - this.soon.t < 700) return; this.soon = null; this.why = text; this.liveGood = good; if (this.state === 'play') this.draw(); }
  #autoTick() {
    const now = performance.now(); if (this.pick !== null && now - this.pickedAt > 8000) this.#choose(null); // vergessene Auswahl darf nichts anhalten
    if (this.busy || this.reading) return;
    if (this.state === 'search' && this.camera.live) { if (now < this.nextAuto || this.poses.length < 5 || !this.#still(0.12, 0.3)) return; this.nextAuto = now + 40; this.reading = this.#autoFind().then(() => { this.noPic = 0; }, (e) => { console.info('Suche: ' + e.message); this.#wake(e); }).finally(() => { this.reading = null; }); return; }
    // Kamera fehlt oder ging verloren: von selbst wieder holen, sobald der Browser sie anbietet
    if (!this.camera.live) { if ((this.base || (this.state === 'search' && (this.camFail || this.reopen))) && now > (this.nextOpen || 0) && ['play', 'camhelp', 'search'].includes(this.state)) { this.nextOpen = now + 3000; this.#regainCamera(); } return; }
    if (!this.auto || !this.base || this.pick !== null || now < this.nextAuto || !(this.state === 'play' || (this.state === 'ask' && this.askAuto))) return;
    const m = this.poses.at(-1)?.m; if (!m) return; const look = new THREE.Vector3(0, 0, -1).transformDirection(m), to = this.board.position.clone().sub(this.#head()).normalize();
    if (look.angleTo(to) > 0.75) return this.#live('Schau zum Brett');
    const late = now - (this.steadyAt || now) > 700; if (!this.#still(late ? 0.12 : 0.06, late ? 0.35 : 0.16)) { if (now - (this.steadyAt || now) > 2500) this.#live('Kopf kurz ruhig halten'); return; }
    this.steadyAt = now; this.nextAuto = now + AUTO_MS;
    this.reading = (!this.calibrated || this.relearn ? this.#autoBegin(this.game.fen()) : this.result ? this.#autoBegin(START) : this.#autoRead()).then(() => { this.noPic = 0; }, (e) => {
      this.#live(/Kamera/.test(e.message) ? 'Warte auf das Kamerabild' : 'Einen Moment …'); console.info('Live: ' + e.message); this.#wake(e);
    }).finally(() => { this.reading = null; });
  }
  async #regainCamera() {
    if (this.regaining) return; this.regaining = true;
    try { if (!(await this.camera.offered())) return; if (await this.#openCamera()) { if (this.state === 'search') return this.draw(); if (this.state === 'camhelp') this.#set('play'); this.#say('Kamera ist da. Ab jetzt sehe ich live mit.', 'good'); } } finally { this.regaining = false; }
  }
  /** Brett ohne Markieren finden. Zwei Bilder müssen dieselbe Stelle zeigen, dann liegen die Linien darauf. */
  async #autoFind() {
    const pic = await this.#shoot(new THREE.Matrix4(), true), r = await this.vision.call('find', { ...pic, ref: undefined, floor: this.floor, wait: performance.now() - this.searchFrom < 14000 }); if (r.lag !== undefined && r.sd < 4) this.lag = r.lag; else if (r.camera) this.lag = r.camera.lag; if (this.state !== 'search') return; this.finds = (this.finds || 0) + 1;
    if (!r.found) { const n = r.near ? 'near' : performance.now() - this.searchFrom > 9000 ? 'tips' : ''; this.part = r.near ? Math.max(this.part || 0, Math.min(1, 0.8 / (r.sd || 9))) : 0; if (n !== this.searching || (r.near && Math.abs(this.part - (this.drawn || 0)) > 0.03)) { this.drawn = this.part; this.searching = n; this.draw(); } return; }
    if (r.sd <= 1.1) { saveCam(r.camera); saveSize(r.pose.cell); }
    this.searching = ''; this.base = null; this.linesOn = true; this.calibrated = false; this.relearn = true; this.lost = this.fails = this.blur = 0; this.nextAuto = 0; this.#adopt(r.pose); this.board.live(false); this.board.pieces(null); this.#set('play', { text: this.#startHint(), tone: 'soft' }); this.board.reveal(); this.hands.forEach((h) => this.#buzz(h, 0.6, 80)); this.#live('Brett gefunden', true);
  }
  /** Fängt von selbst an, sobald die Figuren richtig stehen. Nach dem Partieende wartet das auf die neue Grundstellung. */
  async #autoBegin(fen) {
    const over = !!this.result, base = this.base, was = this.game.fen(), pic = await this.#shoot(base, true), still = this.sharp, r = await this.vision.call('begin', { ...pic, fen: over || this.fails % 4 !== 3 ? fen : START, still }), anew = !over && this.fails % 4 === 3 && fen !== START;
    if (this.busy || this.base !== base || this.game.fen() !== was || this.state !== 'play' || !this.auto) return;
    if (r.pose) this.#adopt(r.pose); this.#take(r.show || (r.pose ? null : this.corr));
    if (r.swap && fen === START) { // Weiß steht auf der anderen Seite: Brett umdrehen statt zu fragen
      this.white = !this.white; const c = [0, 1, 2, 3].map((i) => this.board.corner(i)); this.board.place(c[2], c[0]); this.#dock(); this.#fix(); this.nextAuto = 0; return;
    }
    if (r.ok) {
      this.fails = 0; this.board.hint([]); if (over || anew) this.#newGame(START); this.loc = r; this.gridRef = Math.max(4, r.score); this.calibrated = true; this.relearn = false; this.qOk = 1; this.learnNext = false; this.lost = 0; if (this.seat !== null && this.seat !== undefined) this.#sit();
      if (r.played) { this.#apply([r.played].flat()); return this.#live('Live: ich sehe dein Brett', true); }
      this.msg = { text: r.sd > 1.1 ? 'Brett erkannt. Beweg den Kopf noch kurz im Kreis, dann sitzen die Linien genau.' : 'Brett erkannt. Spiel einfach los.', tone: 'good' }; this.#live('Live: ich sehe dein Brett', true); return this.#evaluate();
    }
    if (over) return; this.fails = (this.fails || 0) + 1; if (this.fails < 2) return this.#live('Ich suche dein Brett …');
    const few = r.bad.length && r.bad.length <= 5 && r.mid > 5; this.board.hint(few ? r.bad : []);
    this.#live(r.score < 9 ? 'Ich finde das Brett noch nicht' : r.hidden > 2 ? 'Schau etwas tiefer aufs Brett' : few ? 'Prüf ' + r.bad.map(sqName).join(', ') : this.startFen === START && !this.game.history().length ? 'Warte auf die Grundstellung' : 'Warte auf die Stellung');
  }
  async #autoRead() {
    const fen = this.game.fen(), valid = () => this.auto && !this.busy && this.game.fen() === fen && this.pick === null && (this.state === 'play' || (this.state === 'ask' && this.askAuto));
    // Passt seit über einer Sekunde nichts, obwohl sich nichts bewegt: gründlich suchen, auch mehrere verpasste Züge oder eine neu aufgebaute Partie
    const deep = !!this.stuckAt && performance.now() - this.stuckAt > 1200;
    const past = this.game.history({ verbose: true }), check = this.doubt === fen, flip = this.game.inCheck() ? null : this.#flipped(fen), pic = await this.#shoot(this.base, true);
    const { loc, acc, read: r } = await this.vision.call('look', { ...pic, keep: this.sharp, least: this.gridRef * MIN_GRID, fen, maxPlies: (this.blur || 0) > 4 ? 3 : 2, back: past.slice(deep ? -8 : -2).reverse().map((m) => m.before), flip, sure: check, deep }); if (acc) this.#seat(acc, this.sharp); if (!valid()) return;
    if (!r) {
      if (++this.lost >= 3) this.#live('Ich sehe das Brett nicht ganz'); this.lostAt ||= performance.now(); if (performance.now() - this.lostAt > 5000) { this.lostAt = 0; this.#seek(); } return;
    }
    this.lost = this.lostAt = 0; this.loc = loc; const b = r.best[0]; this.last = r;
    // Wie gut passt ein freies Brett üblicherweise? Mit einer Hand im Bild passt nichts davon richtig, auch wenn ein Zug zufällig vorn liegt.
    const [w1, , w3, w4] = b.misfit, clean = w1 < 1.6 && w3 < 1.2, there = b.arrival >= 2 && b.overLifted >= 2, usual = Math.min(1, this.qOk || 1), free = r.quality > 0.86 * usual, calm = r.moving <= 2, strong = b.margin >= 5 && b.overLifted >= 5 && w1 < 1.35 && w3 < 1.05 && r.quality > 0.92 * usual, half = b.tag === 'halb', news = !half && (b.moves.length || b.tag);
    // Eine Hand bewegt sich. Ruht das Bild seit einer Sekunde, ist keine da, auch wenn es wegen Licht oder Blickwinkel schlechter passt als sonst.
    const now = performance.now(); if (!calm) { this.calmN = 0; this.stirAt = now; } else { this.calmN = (this.calmN || 0) + 1; if (this.calmN === 1) this.calmAt = now; } const rest = this.calmN >= 4 && now - this.calmAt > 1000, busy = now - (this.stirAt || 0) < 900 ? 'Du ziehst gerade …' : this.stuckAt && now - this.stuckAt > 6000 ? 'Prüf ' + b.where.map(sqName).join(' und ') : 'Ich schaue genau hin …';
    if (!calm || half || (!news && clean && free)) this.stuckAt = 0; else this.stuckAt ||= now;
    const settle = async () => { this.qOk = 0.7 * (this.qOk || 1) + 0.3 * Math.min(1, r.quality); if (this.learnNext || !free) { this.learnNext = false; await this.vision.call('learn', { fen, weight: free ? 0.2 : 0.12 }); } };
    if (r.quality < MIN_QUALITY && !(rest && b.margin >= MIN_MARGIN)) { this.blur = (this.blur || 0) + 1; this.seen = null; return this.#live(busy, true); }
    if (r.hidden.length > 10 || (news && this.#squaresOf(b.from, b.moves).some((s) => r.hidden.includes(s)))) return this.#live('Schau etwas tiefer aufs Brett');
    if (half) { this.seen = null; this.nextAuto = now + 60; if (calm && b.margin >= 1.5) this.#live('Rochade: Jetzt noch den Turm', true); return; }
    if (!news) { // nichts Neues
      this.seen = null; if (check && b.margin >= 4 && clean) this.doubt = null;
      if (!clean && b.margin < MIN_MARGIN) { this.blur = (this.blur || 0) + 1; return this.#live(busy, true); }
      this.blur = 0; this.rejected.clear(); if (this.state === 'ask') this.#set('play'); this.#live('Live: ich sehe dein Brett', true);
      // Farben nur am ruhigen Brett nachlernen. Mit Hand im Bild würde sich Falsches einprägen.
      // Passt das Bild überall gleichmäßig schlechter, liegt es am Licht. Passen nur ein, zwei Felder nicht, fehlt ein Zug: dann nichts lernen.
      if (calm && ((clean && free) || (rest && w1 - w4 < 0.9))) { await settle(); this.stuckAt = 0; } return;
    }
    const key = place(b.fen); if (this.rejected.has(key)) { if (now - (this.rejectAt ||= now) > 15000) { this.rejected.clear(); this.rejectAt = 0; } return; } this.rejectAt = 0;
    this.nextAuto = now + 30; // gleich noch einmal hinsehen
    if (!calm && !(strong && free)) { this.seen = null; this.blur = (this.blur || 0) + 1; return this.#live('Du ziehst gerade …', true); }
    this.seen = this.seen?.key === key ? { key, n: this.seen.n + 1 } : { key, n: 1 }; this.#live('Zug erkannt, ich prüfe …', true);
    // Zweimal hintereinander dasselbe, ohne Hand, Figur angekommen, kein Feld unerklärt: gilt. Knappe Fälle brauchen mehr Bilder und werden danach weiter geprüft.
    const ok = free && b.margin >= MIN_MARGIN && there && clean, need = b.tag ? 3 : 2;
    if (ok && calm && this.seen.n >= need && (!b.tag || b.margin >= 3)) return this.#accepted(b, null);
    if (!b.tag && there && ((free && this.seen.n >= 4 && b.margin >= 0.7 && w1 < 1.9 && w3 < 1.3) || (rest && this.seen.n >= 4 && b.margin >= MIN_MARGIN && w1 < 2.4 && w1 - w4 < 0.9))) return this.#accepted(b, b.fen);
    if (!free) this.blur = (this.blur || 0) + 1;
    if (this.seen.n >= 10 && there && this.state === 'play') { this.cands = r.best.filter((c) => !c.tag && !this.rejected.has(place(c.fen))); if (this.cands.length) { this.#set('ask'); this.askAuto = true; } }
  }
  /** Erkannten Zug übernehmen. tag sagt, von welcher Stellung aus er zählt: '' = jetzige, backN = N Züge vorher, flip = dieselbe Farbe noch einmal. */
  #accepted(b, doubt) {
    this.seen = null; this.blur = this.stuckAt = 0; this.doubt = doubt; this.learnNext = true; let text = null;
    if (b.tag === 'neu') { this.#newGame(START); this.relearn = false; text = 'Neue Partie.' + (b.moves.length ? ' Gesehen: ' + b.moves.map(de).join(', ') : ''); }
    else if (b.tag === 'recht') { this.game = new Chess(b.from); this.startFen = b.from; }
    else if (b.tag === 'flip') { const w = this.game.turn() === 'b'; this.game = new Chess(b.from); this.startFen = b.from; text = `${w ? 'Weiß' : 'Schwarz'} hat zweimal gezogen. Jetzt ist ${w ? 'Schwarz' : 'Weiß'} dran.`; }
    else if (b.tag) { for (let i = 0; i < +b.tag.slice(4); i++) this.game.undo(); text = b.moves.length ? 'Korrigiert: ' + b.moves.map(de).join(', ') : 'Zug zurückgenommen.'; }
    this.#apply(b.moves, text);
  }
  /** Dieselbe Stellung, aber die andere Farbe ist am Zug. */
  #flipped(fen) { const p = fen.split(' '); p[1] = p[1] === 'w' ? 'b' : 'w'; p[3] = '-'; const f = p.join(' '); return validateFen(f).ok ? f : null; }
  /** Start- und Zielfelder einer Zugfolge. */
  /** Kommt länger kein neues Bild, die Kamera schließen. Sie wird gleich danach von selbst neu geöffnet. */
  #wake(e) { if (!/Kamera/.test(e.message)) return; const now = performance.now(); this.noPic ||= now; if (now - this.noPic > 2000) { this.noPic = this.nextOpen = 0; this.reopen = true; this.camera.close(); } }
  #squaresOf(fen, moves) { const g = new Chess(fen), o = []; for (const x of moves) { const m = g.move(x); o.push(sqIndex(m.from), sqIndex(m.to)); } return o; }
  #apply(moves, text = null) {
    for (const m of moves) this.game.move(m); this.learnNext = true;
    this.#set('play', { text: text || (moves.length ? 'Gesehen: ' + moves.map(de).join(', ') : 'Stellung unverändert.'), tone: 'good' }); this.#evaluate();
  }
  async #evaluate() {
    const fen = this.game.fen(), turn = this.game.turn(), sign = turn === 'w' ? 1 : -1; this.#showLines(null);
    if (this.game.isGameOver()) { this.result = this.game.isCheckmate() ? `Schachmatt. ${turn === 'w' ? 'Schwarz' : 'Weiß'} gewinnt.` : this.game.isStalemate() ? 'Patt, also Remis.' : 'Remis.'; this.lines = null; return this.draw(); }
    this.result = null; this.thinking = true; this.draw();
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
      s.text('Mehr', P, 120, 64, { w: 800 }); let y = 180;
      for (const [id, l] of [['new', 'Neue Partie'], ['seek', 'Brett neu suchen'], ['tune', 'Linien von Hand zurechtziehen'], ['lines', this.linesOn === false ? 'Linien einblenden' : 'Linien ausblenden'], ['edit', 'Stellung selbst eingeben'], ['replace', 'Brett selbst markieren'], ['recal', 'Kameragitter prüfen']]) { s.button(id, l, P, y, W, 108, { size: 42 }); y += 126; }
      s.button('back', 'Zurück zur Partie', P, s.h - 190, W, 130, { primary: true, size: 48 }); return s.end();
    }
    if (st === 'ask' || st === 'promo') {
      s.text(st === 'ask' ? 'Welcher Zug war es?' : 'Worin umwandeln?', P, 124, 64, { w: 800 }); let y = 180;
      if (st === 'ask') { s.wrap('Zwei Züge sehen im Bild fast gleich aus.', P, 184, 40, W, 50, { color: C.soft }); y = 240; this.cands.slice(0, 4).forEach((k, i) => { s.button('cand', k.moves.map(de).join(', ') || 'Kein Zug', P, y, W, 130, { size: 52, primary: i === 0 }); s.buttons.at(-1).data = i; y += 156; }); s.button('none', 'Keiner davon', P, s.h - 190, W, 130, { size: 44 }); }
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
      if (this.result) s.wrap(this.result, P, 200, 46, W, 56, { color: C.accent, w: 700 });
      else if (this.msg) s.wrap(this.msg.text, P, 194, 40, W, 50, { color: this.msg.tone === 'warn' ? C.warn : this.msg.tone === 'good' ? C.good : C.soft, w: 600 });
    }
    const h = this.game.history({ verbose: true }), lm = h.at(-1), by = 312, bs = 540;
    drawMiniBoard(s, posOf(this.game.fen()), P, by, bs, { flip, zones: st === 'play' && !this.busy && !this.result, pick: this.pick, targets: this.targets, move: b && this.pick === null ? [b.from, b.to] : null, last: lm ? [sqIndex(lm.from), sqIndex(lm.to)] : null });
    // Zugliste
    const lx = P + bs + 36, lw = s.w - P - lx; s.text('Züge', lx, by + 38, 38, { w: 750, color: C.soft });
    const rows = []; let n = 1; h.forEach((m) => { if (m.color === 'w') rows.push([n++, de(m.san), '']); else if (rows.length) rows.at(-1)[2] = de(m.san); else rows.push([n++, '…', de(m.san)]); });
    if (!rows.length) s.text('Noch keine', lx, by + 100, 36, { w: 500, color: C.soft });
    rows.slice(-9).forEach((r, i, a) => { const y = by + 100 + i * 54, on = i === a.length - 1; s.text(r[0] + '.', lx, y, 30, { color: C.soft }); s.text(r[1], lx + 58, y, 36, { w: 750, max: lw / 2 - 40, color: on && !r[2] ? C.accent : C.ink }); s.text(r[2], lx + 58 + (lw - 58) / 2 + 6, y, 36, { w: 750, max: lw / 2 - 34, color: on && r[2] ? C.accent : C.ink }); });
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
    const ty = s.h - 118, w1 = 236, w3 = 170, w2 = W - w1 - w3 - 32; s.button('undo', 'Zug zurück', P, ty, w1, 82, { size: 34, disabled: !h.length || this.busy });
    if (this.manual) s.button('auto', 'Ohne Kamera', P + w1 + 16, ty, w2, 82, { size: 34, disabled: true });
    else { s.button('auto', this.auto ? '     Live an' : '     Live aus', P + w1 + 16, ty, w2, 82, { size: 34 }); c.beginPath(); c.arc(P + w1 + 16 + 54, ty + 41, 14, 0, 7); c.fillStyle = this.auto ? C.good : '#6b7485'; c.fill(); }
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
    s.text('Stellung eingeben', P, 108, 60, { w: 800 }); if (this.msg) s.wrap(this.msg.text, P, 158, 30, W, 36, { color: C.warn, w: 650 }); else s.text('Figur wählen, dann Feld antippen. Nochmal tippen löscht.', P, 160, 34, { w: 500, color: C.soft, max: W });
    drawMiniBoard(s, this.setup, P + (W - 640) / 2, 212 + 20, 640, { flip, zones: true });
    const q = (W - 5 * 14) / 6; [...'PNBRQKpnbrqk'].forEach((t, i) => { const x = P + (i % 6) * (q + 14), y = 892 + (i / 6 | 0) * 94, on = this.brush === t; rr(s.ctx, x, y, q, 84, 22); s.ctx.fillStyle = on ? C.accent : C.light; s.ctx.fill(); drawPiece(s.ctx, t, x + q / 2 - 37, y + 5, 74); s.zone('brush', x, y, q, 84, t); });
    const y = s.h - 200; s.button('turnw', 'Fertig, Weiß am Zug', P, y, W / 2 - 8, 82, { primary: true, size: 34 }); s.button('turnb', 'Fertig, Schwarz am Zug', P + W / 2 + 8, y, W / 2 - 8, 82, { primary: true, size: 34 });
    s.button('clear', 'Leeren', P, y + 94, W / 2 - 8, 66, { size: 32 }); s.button('back', 'Abbrechen', P + W / 2 + 8, y + 94, W / 2 - 8, 66, { size: 32 });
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
