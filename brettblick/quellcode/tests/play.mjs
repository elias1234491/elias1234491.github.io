// Spielt den kompletten Ablauf im Simulator durch: markieren, Gitter bestätigen, Partie verfolgen.
import { createRequire } from 'module'; import { serve } from './serve.mjs'; import { Chess } from '../vendor/chess.js';
const require = createRequire(import.meta.url); let pw; try { pw = require('playwright'); } catch { pw = createRequire('/opt/node22/lib/node_modules/')('playwright'); }
const arg = Object.fromEntries(process.argv.slice(2).map((a) => a.split('='))), port = +(arg.port || 8123), shots = arg.shots, black = arg.color === 'b';
const srv = await serve(port), br = await pw.chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await br.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: shots ? +(arg.dpr || 1) : 0.4 }); const logs = [];
page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/GPU stall|GL Driver|swiftshader/i.test(m.text())) logs.push(m.text()); }); page.on('pageerror', (e) => logs.push('PAGEERROR ' + e.message));
await page.goto(`http://127.0.0.1:${port}/tests/sim.html?single=${arg.single || ''}&theme=${arg.theme || 'wood'}&table=${encodeURIComponent(arg.table || '#3d3a38')}&nopaint=${arg.nopaint || ''}&rot=${arg.rot || (black ? Math.PI + .05 : .06)}`); try { await page.waitForFunction(() => window.ready, null, { timeout: 20000 }); } catch { console.log('Simulator startet nicht', logs); process.exit(1); }
await page.evaluate(() => {
  const { dev, THREE, B, S } = SIM, W = (ms) => new Promise((r) => setTimeout(r, ms)), c = dev.controllers.right;
  const lookQ = (from, to) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(from, to, new THREE.Vector3(0, 1, 0)));
  window.T = {
    W, look(from, to) { const q = lookQ(from, to); dev.position.set(from.x, from.y, from.z); dev.quaternion.set(q.x, q.y, q.z, q.w); },
    async tip(p) { const d = new THREE.Vector3(0, -.8, -.6).normalize(), o = p.clone().addScaledVector(d, -.03), q = lookQ(o, p); c.position.set(o.x, o.y, o.z); c.quaternion.set(q.x, q.y, q.z, q.w); await W(160); },
    async aim(p) { const o = new THREE.Vector3(.12, .98, .02), q = lookQ(o, p); c.position.set(o.x, o.y, o.z); c.quaternion.set(q.x, q.y, q.z, q.w); await W(260); },
    async trig(v) { c.updateButtonValue('trigger', v); await W(160); },
    btnPos(s, id, data) { const b = s.buttons.find((x) => x.id === id && (data === undefined || x.data === data)); if (!b) throw new Error('Knopf fehlt: ' + id + ' in ' + app.state); s.mesh.updateWorldMatrix(true, false); const g = s.mesh.geometry.parameters; return new THREE.Vector3(((b.x + b.w / 2) / s.w - .5) * g.width, (.5 - (b.y + b.h / 2) / s.h) * g.height, 0).applyMatrix4(s.mesh.matrixWorld); },
    async click(s, id, data) { await T.aim(T.btnPos(app[s], id, data)); await T.trig(1); await T.trig(0); },
    corner: (x, z, e = 0) => { B.updateWorldMatrix(true, false); return new THREE.Vector3(x * 4 * S + (Math.random() - .5) * e, 0.002, z * 4 * S + (Math.random() - .5) * e).applyMatrix4(B.matrixWorld); },
    async idle() { for (let i = 0; i < 400 && (app.busy || app.thinking); i++) await W(50); },
  };
  dev.controllers.left.connected = false; T.look(new THREE.Vector3(0, 1.27, .1), new THREE.Vector3(.07, .76, -.4));
});
const shot = async (n) => { if (shots) { await page.evaluate(() => { return T.W(250).then(() => simRoom()); }); await page.screenshot({ path: `${shots}/${n}.png` }); } };
await page.evaluate(async (auto) => { app.auto = auto; await app.enter(); await T.W(900); }, !!arg.auto); await shot('1-start');
const err = +(arg.err || .006); const frameErr = () => page.evaluate(() => Math.max(...[[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([x, z], i) => { const a = app.board.corner(i), b = T.corner(x, z); return Math.hypot(a.x - b.x, a.z - b.z) * 1000; })));
await page.evaluate(async (err) => { await T.tip(T.corner(-1, 1, err)); await T.trig(1); await T.tip(T.corner(.3, -.3)); }, err); await shot('2-ziehen');
await page.evaluate(async (err) => { await T.tip(T.corner(1, -1, err)); await T.trig(0); await T.W(900); }, err); if (black) await page.evaluate(() => T.click('hint', 'side')); await shot('3-pruefen');
console.log('nach dem Ziehen:', await page.evaluate(() => { const c = [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([x, z], i) => (app.board.corner(i).distanceTo(T.corner(x, z)) * 1000).toFixed(1) + ' mm'); return app.state + ' Eckabweichung ' + c.join(', '); }));
await page.evaluate(async () => { await T.click('hint', 'ok'); await T.W(300); }); await shot('4-bereit');
await page.evaluate(async () => { await T.click('panel', 'analyse'); for (let i = 0; i < 400 && app.state !== 'grid' && app.busy; i++) await T.W(50); await T.W(200); }); await shot('5-gitter');
const gridErr = () => page.evaluate(() => { const { THREE, dev, B, S } = SIM; const t = { f: .715, yaw: .012, pitch: -.215, roll: .006, tx: .034, ty: -.02, tz: -.05 }; const hm = new THREE.Matrix4().compose(new THREE.Vector3().copy(dev.position), new THREE.Quaternion(dev.quaternion.x, dev.quaternion.y, dev.quaternion.z, dev.quaternion.w), new THREE.Vector3(1, 1, 1)).multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(t.pitch, t.yaw, t.roll, 'YXZ')).setPosition(t.tx, t.ty, t.tz)).invert(); const px = [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([x, z]) => { const p = T.corner(x, z); p.y -= .002; p.applyMatrix4(hm); return [640 + t.f * 1280 * p.x / -p.z, 480 - t.f * 1280 * p.y / -p.z]; }); const sq = Math.hypot(px[0][0] - px[1][0], px[0][1] - px[1][1]) / 8; return Math.max(...px.map((p, i) => Math.hypot(p[0] - app.loc.corners[i][0], p[1] - app.loc.corners[i][1]) / sq)); });
console.log('Zustand', await page.evaluate(() => app.state + ' ' + (app.msg?.text || '')), 'Gitterfehler in Feldern:', (await gridErr()).toFixed(3), 'Güte', await page.evaluate(() => app.loc?.score.toFixed(1)));
await page.evaluate(async () => { await T.click('panel', 'gridok'); await T.idle(); await T.W(300); }); await shot('6-erster-zug');
if (arg.auto) {
  const mv = (arg.moves || 'e4 e5 Nf3 Nc6 Bc4 Nf6 d3 Be7 O-O O-O').split(' '), g = new Chess(), times = [], frame = [await frameErr()]; if (arg.bump) await page.evaluate((k) => { window.bumpAt = k; }, +arg.bump); let good = 0, bad = 0; const strip = (f, sq) => { const r = f.split(' ')[0].split('/').map((x) => x.replace(/\d/g, (d) => '.'.repeat(+d))), y = 8 - sq[1], x = sq.charCodeAt(0) - 97; r[y] = r[y].slice(0, x) + '.' + r[y].slice(x + 1); return r.map((q) => q.replace(/\.+/g, (z) => z.length)).join('/'); }, ix = (q) => q.charCodeAt(0) - 97 + (q[1] - 1) * 8;
  for (const [n, s] of mv.entries()) {
    const f0 = g.fen(), m = g.move(s), r = await page.evaluate(async ({ f0, lf, f1, from, to, side, k }) => {
      const { THREE } = SIM, cur = () => app.game.fen(), t = []; T.look(new THREE.Vector3(Math.sin(k * 1.7) * .12, 1.24 + Math.cos(k * 2) * .07, .08 + Math.cos(k * 1.3) * .06), new THREE.Vector3(.03 + Math.sin(k * 2.3) * .08, .76, -.42 + Math.cos(k * 1.9) * .06));
      if (window.bumpAt === k) { SIM.B.position.x += .016; SIM.B.position.z -= .011; SIM.B.rotation.y += .035; SIM.B.updateMatrixWorld(true); }
      setHand(from, side); await T.W(1500); t.push(cur() === f0); SIM.setFen(lf); setHand(to, side); await T.W(3200); t.push(cur() === f0); // Figur schwebt in der Hand
      SIM.setFen(f1); setHand(null); const s = performance.now(); while (performance.now() - s < 14000 && cur() === f0 && app.state === 'play') await T.W(50); return { t, dt: performance.now() - s, fen: cur(), state: app.state, last: app.last?.best[0] };
    }, { f0, lf: strip(f0, m.from), f1: g.fen(), from: ix(m.from), to: ix(m.to), side: m.color === 'w' ? 1 : -1, k: n + 1 });
    const e1 = await frameErr(); frame.push(e1); const ok = r.fen === g.fen() && r.t.every(Boolean); ok ? (good++, times.push(r.dt)) : bad++; if (!ok || arg.v) console.log(s, ok ? 'ok' : 'PROBLEM', r.state, 'ruhig bei Hand/Schweben:', r.t.join('/'), Math.round(r.dt) + 'ms', 'Rahmen ' + e1.toFixed(1) + ' mm', ok ? '' : r.fen + ' ' + JSON.stringify([r.last?.moves, 'm', r.last?.margin, 'a', r.last?.arrival, 'l', r.last?.overLifted, 'w', r.last?.misfit]));
    if (!ok) await page.evaluate((h) => { const C = app.game.constructor; app.game = new C(); h.forEach((x) => app.game.move(x)); app.state = 'play'; app.draw(); }, g.history());
    if (shots && n === mv.length - 1) { await page.evaluate(() => T.idle()); await shot('auto'); }
  }
  const back = await page.evaluate(async () => { await T.idle(); const n = app.game.history().length; await T.click('panel', 'undo'); await T.W(6500); const a = app.game.history().length === n - 1; await T.click('panel', 'auto'); const off = !app.auto; await T.click('panel', 'auto'); return [a, off, app.auto]; });
  console.log(back.every(Boolean) ? 'ok     Zug zurück bleibt zurück, Schalter geht' : 'FEHLER Zug zurück / Schalter ' + back);
  times.sort((a, b) => a - b); console.log(`Automatik ${arg.theme || 'wood'}: ${good}/${good + bad} Züge von selbst erkannt, Wartezeit Median ${(times[times.length >> 1] / 1000).toFixed(1)} s, längste ${(times.at(-1) / 1000).toFixed(1)} s`); console.log('Rahmenfehler (mm, schlechteste Ecke):', frame.map((x) => x.toFixed(0)).join(' ')); if (logs.length) console.log([...new Set(logs)].slice(0, 6)); process.exit(0);
}
const line = (arg.moves || 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d4 exd4 cxd4 Bb4+ Nc3 Nxe4 O-O Bxc3 d5 Bf6 Re1 Ne7 Rxe4 d6 Bg5 Bxg5 Nxg5 h6').split(' '), step = +(arg.step || 2), g = new Chess(); let ok = 0, ask = 0, n = 0;
for (let i = 0; i < line.length; i += step) {
  for (const m of line.slice(i, i + step)) g.move(m);
  const r = await page.evaluate(async ({ fen, k }) => { SIM.setFen(fen); const { THREE } = SIM; T.look(new THREE.Vector3(Math.sin(k) * .09, 1.27 + Math.cos(k * 2) * .05, .1 + Math.cos(k) * .04), new THREE.Vector3(.07 + Math.sin(k * 3) * .04, .76, -.4)); await T.W(500); app.last = null; const t = performance.now(); await T.click('panel', 'analyse'); for (let j = 0; j < 400 && app.busy; j++) await T.W(50); const dt = performance.now() - t; const cand = app.state === 'ask' ? app.cands.map((c) => c.moves.join(' ')) : null; return { fen: app.game.fen(), state: app.state, msg: app.msg?.text, m: app.last?.best[0].margin, q: app.last?.quality, grid: app.loc?.score, dt, cand, best: app.last?.best[0].moves }; }, { fen: g.fen(), k: i + 1 });
  n++; const right = r.fen === g.fen(); if (right) ok++; else if (r.state === 'ask') { ask++; } if (!right || arg.v) console.log(line.slice(i, i + step).join(' '), right ? 'ok' : r.state === 'ask' ? 'NACHFRAGE ' + JSON.stringify(r.cand) : 'FALSCH ' + r.msg + ' ' + r.best, 'Abstand', r.m?.toFixed(2), 'Güte', r.q?.toFixed(2), 'Gitter', r.grid?.toFixed(1), 'Gitterfehler', (await gridErr()).toFixed(2), Math.round(r.dt) + 'ms');
  if (!right) await page.evaluate(({ fen, hist }) => { const C = app.game.constructor; app.game = new C(); hist.forEach((m) => app.game.move(m)); app.state = 'play'; app.draw(); }, { hist: g.history() });
  await page.evaluate(() => T.idle()); if (shots && (i / step) % 3 === 2) await shot('zug-' + (i + step));
}
if (arg.hero) { await page.evaluate(async () => { const { THREE, dev } = SIM; dev.controllers.right.connected = false; T.look(new THREE.Vector3(.1, 1.25, .1), new THREE.Vector3(.125, .8, -.4)); await T.W(700); }); await shot('hero'); }
if (arg.ui) {
  const st = () => page.evaluate(() => app.state + ' | ' + (app.msg?.text || '') + ' | ' + app.game.fen()), check = (n, c) => console.log(c ? 'ok    ' : 'FEHLER', n);
  await page.evaluate(() => { T.sq = async (n) => { const i = 'abcdefgh'.indexOf(n[0]), r = n[1] - 1, { B, S, THREE } = SIM; await T.aim(new THREE.Vector3((i - 3.5) * S, 0, (3.5 - r) * S).applyMatrix4(B.matrixWorld)); await T.trig(1); await T.trig(0); }; });
  const before = await page.evaluate(() => app.game.fen());
  if (arg.v) console.log(await page.evaluate(async () => { const o = []; for (const n of ['h2', 'h3']) { await T.sq(n); o.push(n + ': gewählt ' + app.pick + ', gemeint ' + app.hands.map((h) => h.aim?.square ?? h.aim?.button?.id) + ', ' + app.state + ', ' + app.msg?.text); } await T.idle(); await T.click('panel', 'undo'); await T.idle(); return o.join('\n'); }));
  await page.evaluate(async () => { await T.sq('h2'); await T.sq('h3'); await T.idle(); }); check('Zug per Tippen', (await page.evaluate(() => app.game.history().at(-1))) === 'h3');
  await page.evaluate(async () => { await T.click('panel', 'undo'); await T.idle(); }); check('Zug zurück', (await page.evaluate(() => app.game.fen())) === before);
  await page.evaluate(async () => { await T.sq('h2'); await T.sq('h5'); }); check('Unerlaubter Zug wird abgelehnt', (await st()).includes('nicht erlaubt') && (await page.evaluate(() => app.game.fen())) === before);
  await page.evaluate(async () => { await T.click('panel', 'more'); }); await shot('menue'); await page.evaluate(async () => { await T.click('panel', 'edit'); }); await shot('eingabe');
  await page.evaluate(async () => { await T.click('panel', 'clear'); await T.click('panel', 'turnw'); }); check('Ungültige Stellung wird erklärt', (await st()).startsWith('edit | Diese Stellung'));
  await page.evaluate(async () => { for (const [b, q] of [['K', 4], ['k', 62], ['P', 48]]) { await T.click('panel', 'brush', b); await T.click('panel', 'sq', q); } await T.click('panel', 'turnw'); await T.idle(); }); check('Eigene Stellung', (await page.evaluate(() => app.game.fen())).startsWith('6k1/P7/8/8/8/8/8/4K3 w')); await shot('eigene');
  await page.evaluate(async () => { await T.sq('a7'); await T.sq('a8'); }); check('Umwandlung fragt nach', (await st()).startsWith('promo')); await shot('umwandlung');
  await page.evaluate(async () => { await T.click('panel', 'promo', 'n'); await T.idle(); }); check('Umwandlung in Springer', (await page.evaluate(() => app.game.fen())).startsWith('N5k1/'));
  check('Nach Remis: Neue Partie', (await page.evaluate(async () => { await T.click('panel', 'new'); return app.game.fen(); })).startsWith('rnbqkbnr/pppppppp/8'));
  await page.evaluate(async () => { app.camera.stream.getTracks().forEach((t) => t.stop()); navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('nein', 'NotAllowedError'); }; await T.click('panel', 'analyse'); await T.W(300); }); check('Gesperrte Kamera wird erklärt', (await st()).startsWith('camhelp') && (await page.evaluate(() => app.camFail.kind)) === 'denied'); await shot('kamera');
}
console.log(`${arg.theme || 'wood'} ${black ? 'Schwarz' : 'Weiß'}: ${ok}/${n} Schritte richtig, ${ask} Nachfragen`); if (logs.length) console.log('KONSOLE', [...new Set(logs)].slice(0, 12)); await br.close(); srv.close(); process.exit(0);
