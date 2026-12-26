// Züge von Hand eingeben, so wie ein Mensch zielt: auf den Körper der echten Figur, aus verschiedenen Haltungen,
// ohne Kamera. Prüft auch das kleine Brett auf der Tafel, Ziehen und direktes Berühren.
import { createRequire } from 'module'; import { serve } from './serve.mjs'; import { Chess } from '../vendor/chess.js';
const require = createRequire(import.meta.url); let pw; try { pw = require('playwright'); } catch { pw = createRequire('/opt/node22/lib/node_modules/')('playwright'); }
const arg = Object.fromEntries(process.argv.slice(2).map((a) => a.split('='))), port = +(arg.port || 8140);
const srv = await serve(port), br = await pw.chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await br.newPage({ viewport: { width: 1000, height: 720 }, deviceScaleFactor: arg.shots ? 1 : 0.3 }), logs = []; page.on('pageerror', (e) => logs.push(e.message));
await page.goto(`http://127.0.0.1:${port}/tests/sim.html?single=${arg.single || ''}&cam=${arg.cam || 'virtual'}`); await page.waitForFunction(() => window.ready, null, { timeout: 20000 });
const shot = async (n) => { if (arg.shots) { await page.evaluate(() => new Promise((r) => setTimeout(r, 250)).then(() => simRoom())); await page.screenshot({ path: `${arg.shots}/${n}.png` }); } };
await page.evaluate(async () => {
  const { dev, THREE, B, S } = SIM, W = (ms) => new Promise((r) => setTimeout(r, ms)), c = dev.controllers.right; dev.controllers.left.connected = false;
  const q = (a, b) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(a, b, new THREE.Vector3(0, 1, 0))), set = (o, r, p) => { o.position.set(p.x, p.y, p.z); o.quaternion.set(r.x, r.y, r.z, r.w); };
  window.T = { W, look(a, b) { set(dev, q(a, b), a); }, from: new THREE.Vector3(.14, .98, .05), shake: 0, H: { p: .8, r: .85, n: 1, b: 1.15, q: 1.35, k: 1.45 },
    async aim(p) { const j = () => (Math.random() - .5) * 2 * T.shake; set(c, q(T.from, p.clone().add(new THREE.Vector3(j(), j(), j()))), T.from); await W(220); },
    async touch(p) { const d = new THREE.Vector3(0, -.8, -.6).normalize(), o = p.clone().addScaledVector(d, -.03); set(c, q(o, p), o); await W(130); },
    async trig(v) { c.updateButtonValue('trigger', v); await W(130); }, async press() { await T.trig(1); await T.trig(0); },
    at(n, h = 0) { B.updateWorldMatrix(true, false); return new THREE.Vector3('abcdefgh'.indexOf(n[0]) - 3.5, h, 4.5 - n[1]).multiplyScalar(S).applyMatrix4(B.matrixWorld); },
    btn(id, data, s = app.panel) { const b = s.buttons.find((x) => x.id === id && (data === undefined || x.data === data)); if (!b) return null; s.mesh.updateWorldMatrix(true, false); const g = s.mesh.geometry.parameters; return new THREE.Vector3(((b.x + b.w / 2) / s.w - .5) * g.width, (.5 - (b.y + b.h / 2) / s.h) * g.height, 0).applyMatrix4(s.mesh.matrixWorld); } };
  T.look(new THREE.Vector3(0, 1.27, .1), new THREE.Vector3(.07, .76, -.4)); await app.enter(); await W(900);
  { const b = T.btn('replace', undefined, app.hint) || T.btn('nocam', undefined, app.hint); if (b && app.state === 'search') { await T.aim(b); await T.press(); await W(300); } window.mode0 = app.state; }
  const co = (x, z) => new THREE.Vector3(x * 4 * S, 0, z * 4 * S).applyMatrix4(B.matrixWorld); B.updateWorldMatrix(true, false); await T.touch(co(-1, 1)); await T.trig(1); await T.touch(co(.2, -.2)); await T.touch(co(1, -1)); await T.trig(0); await W(700);
  await T.aim(T.btn('ok', undefined, app.hint)); await T.press(); await W(600);
});
console.log('Nach „Selbst markieren“:', await page.evaluate(() => window.mode0)); console.log('Zustand nach dem Markieren:', await page.evaluate(() => app.state)); await shot('kamera-hilfe');
await page.evaluate(async () => { const b = T.btn('nocam'); if (b) { await T.aim(b); await T.press(); await T.W(300); } });
console.log('ohne Kamera:', await page.evaluate(async () => { for (let i = 0; i < 80 && !app.lines?.length; i++) await T.W(100); return app.state + ', bester Zug sofort da: ' + (app.lines?.[0]?.san || 'nein'); })); await shot('ohne-kamera');
const LINE = 'e4 e5 Nf3 Nc6 Bc4 Bc5 O-O Nf6 d3 d6 Bg5 h6 Bxf6 Qxf6 Nc3 O-O Nd5 Qd8 c3 Be6'.split(' ');
for (const [name, mode, from, shake] of [['Zielen auf die Figur, sitzend', 'aim', [.14, .98, .05], 0], ['flach, Hand zittert, blind', 'aim', [.2, .9, .12], .008], ['flach, Hand zittert, mit Blick', 'look', [.2, .9, .12], .008], ['Ziehen mit gedrückter Taste', 'drag', [.1, 1.02, .08], .005], ['Berühren mit der Spitze', 'touch', [0, 1, 0], 0], ['kleines Brett auf der Tafel', 'mini', [.14, .98, .05], 0]]) {
  if (arg.only && !arg.only.split(',').includes(mode)) continue; const g = new Chess(); let ok = 0; const miss = [];
  for (const s of LINE) {
    const f0 = g.fen(), m = g.move(s);
    const r = await page.evaluate(async ({ f0, m, f1, mode, from, shake }) => {
      const C = app.game.constructor; app.judge.start(f0); app.pick = null; app.state = 'play'; app.draw(); SIM.setFen(f0); T.from = new SIM.THREE.Vector3(...from); T.shake = shake; await T.W(30);
      const pos = (n) => T.at(n, (T.H[new C(f0).get(n)?.type] || 0) * .75), ix = (n) => 'abcdefgh'.indexOf(n[0]) + (n[1] - 1) * 8;
      if (mode === 'look') { // wie ein Mensch: erst drücken, wenn die gelbe Markierung stimmt, sonst neu zielen
        for (const n of [m.from, m.to]) { for (let k = 0; k < 4; k++) { await T.aim(pos(n)); if (app.hands.some((h) => h.aim?.square === ix(n))) break; } await T.press(); } }
      else if (mode === 'aim') { await T.aim(pos(m.from)); await T.press(); await T.aim(pos(m.to)); await T.press(); }
      else if (mode === 'drag') { await T.aim(pos(m.from)); await T.trig(1); await T.aim(pos(m.to)); await T.W(150); await T.trig(0); }
      else if (mode === 'touch') { await T.touch(pos(m.from)); await T.press(); await T.touch(pos(m.to)); await T.press(); }
      else { const a = T.btn('sq', ix(m.from)); if (!a) return 'Brett auf der Tafel reagiert nicht'; await T.aim(a); await T.press(); await T.aim(T.btn('sq', ix(m.to))); await T.press(); }
      await T.W(60); const f = app.game.fen(); return f.split(' ')[0] === f1.split(' ')[0] ? 'ok' : (app.game.history().at(-1) || 'kein Zug');
    }, { f0, m: { from: m.from, to: m.to }, f1: g.fen(), mode, from, shake });
    r === 'ok' ? ok++ : miss.push(`${s}→${r}`); if (arg.shots && s === 'Nc3' && mode === 'aim' && !shake) { await page.evaluate(async () => { const C = app.game.constructor; await T.aim(T.at('f3', .8)); await T.press(); }); await shot('figur-gewaehlt'); }
  }
  console.log(`${name.padEnd(32)} ${ok}/${LINE.length}`, miss.slice(0, 5).join(', '));
}
if (!arg.only || arg.only.includes('turn')) console.log('Drehen ohne Kamera'.padEnd(32), await page.evaluate(async () => {
  app.judge.start(new app.game.constructor().fen()); app.state = 'play'; app.draw(); const c = app.board.corner(0), c2 = app.board.corner(2), w = app.white, near = (a, b) => a.distanceTo(b) < .004; await app.turnBoard(); await T.W(200);
  const ok = near(app.board.corner(0), c2) && near(app.board.corner(2), c) && app.white !== w && app.manual && app.state === 'play'; const ix = (n) => 'abcdefgh'.indexOf(n[0]) + (n[1] - 1) * 8; await T.aim(T.btn('sq', ix('e2'))); await T.press(); await T.aim(T.btn('sq', ix('e4'))); await T.press(); await T.W(100); return (ok ? 'ok ' : 'FEHLER ') + (app.game.history()[0] || 'kein Zug');
}));
if (logs.length) console.log('Fehler', [...new Set(logs)]); process.exit(0);
