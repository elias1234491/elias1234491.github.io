// Alles, was auf dem echten Brett liegt: Rahmen, Gitter, Pfeil, Zielring.
import * as THREE from 'three';
import { SHAPES } from './vision.js';

const flat = (o, order) => { o.renderOrder = order; return o; };
const basic = (color, opacity = 1) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });

/** Lokale Koordinaten in Feldbreiten: x nach rechts (a->h), -z zu Reihe 8, y nach oben; Mitte = Brettmitte. */
export const sqLocal = (s, y = 0) => new THREE.Vector3((s & 7) - 3.5, y, 3.5 - (s >> 3));

export class BoardView extends THREE.Group {
  constructor() {
    super();
    const bar = (x, z, w, d, mat, o) => { const m = flat(new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat), o); m.rotation.x = -Math.PI / 2; m.position.set(x, 0.01, z); return m; };
    // Jede Linie des Bretts: 9 längs, 9 quer, mit dunklem Saum, damit sie auf hellem und dunklem Holz zu sehen sind
    this.lineMat = new THREE.ShaderMaterial({
      transparent: true, depthTest: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, uniforms: { sweep: { value: 1 }, live: { value: 0 }, glow: { value: 0 } },
      vertexShader: 'varying vec2 p; void main(){ p = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
      fragmentShader: `uniform float sweep, live, glow; varying vec2 p;
        float line(vec2 q, float w, vec2 aa){ vec2 d = abs(fract(q + .5) - .5), a = 1. - smoothstep(vec2(w) - aa * .5, vec2(w) + aa, d); return max(a.x, a.y); }
        float edge(vec2 q, float w, vec2 aa){ vec2 d = abs(abs(q) - 4.), a = 1. - smoothstep(vec2(w) - aa * .5, vec2(w) + aa, d); return max(a.x * step(abs(q.y), 4. + w), a.y * step(abs(q.x), 4. + w)); }
        void main(){
          vec2 aa = fwidth(p); float in4 = step(max(abs(p.x), abs(p.y)), 4.02), l = max(line(p, .013, aa) * in4, edge(p, .045, aa)), h = max(line(p, .05, aa) * in4, edge(p, .1, aa));
          vec2 c = abs(abs(p) - 4.); float corner = step(3.25, min(abs(p.x), abs(p.y))) * edge(p, .06, aa);
          float front = sweep * 9.6 - 4.8, on = smoothstep(front + .05, front - .25, p.y), band = exp(-pow((p.y - front) * 2.2, 2.)) * step(sweep, .999) * step(max(abs(p.x), abs(p.y)), 4.);
          vec3 col = mix(vec3(1., .72, .22), vec3(.16, .8, 1.), live); col = mix(col, vec3(1.), max(corner, .25 + .5 * glow));
          float a = max(l * .95, h * .32); vec3 rgb = mix(vec3(0., .06, .1), col, l); gl_FragColor = vec4(mix(rgb, vec3(.6, .95, 1.), band), max(a * on, band * .55));
          #include <colorspace_fragment>
        }`,
    });
    this.lines = flat(new THREE.Mesh(new THREE.PlaneGeometry(8.6, 8.6), this.lineMat), 1); this.lines.rotation.x = -Math.PI / 2; this.lines.position.y = 0.008; this.lines.frustumCulled = false; this.add(this.lines);
    // Unsichtbare Figuren an den echten Plätzen: Sie verdecken die Linien dahinter, so liegen die Linien wirklich AUF dem Brett
    this.ghosts = new THREE.Group(); this.add(this.ghosts); const hide = new THREE.MeshBasicMaterial({ colorWrite: false });
    this.ghost = Object.fromEntries(Object.entries(SHAPES).map(([k, v]) => { const g = new THREE.LatheGeometry([new THREE.Vector2(0, 0), ...v.map(([h, r]) => new THREE.Vector2(r * 0.92, h)), new THREE.Vector2(0, v.at(-1)[0])], 14), m = flat(new THREE.InstancedMesh(g, hide, 20), -1); m.count = 0; m.frustumCulled = false; this.ghosts.add(m); return [k, m]; }));
    // Gitter nur beim Einrichten
    const pts = []; for (let i = -4; i <= 4; i++) pts.push(i, 0.01, -4, i, 0.01, 4, -4, 0.01, i, 4, 0.01, i);
    this.grid = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)), new THREE.LineBasicMaterial({ color: '#29c5ff', transparent: true, opacity: 0.9, depthTest: false, toneMapped: false }));
    this.grid.renderOrder = 2; this.add(this.grid);
    this.fill = bar(0, 0, 8, 8, basic('#29c5ff', 0.12), 1); this.add(this.fill);
    // Pfeil
    this.arrow = new THREE.Group(); this.add(this.arrow);
    this.time = { value: 0 };
    this.arrowMat = new THREE.ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, uniforms: { t: this.time, len: { value: 1 } },
      vertexShader: 'varying float vX; void main(){ vX = position.x; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
      fragmentShader: `uniform float t; uniform float len; varying float vX;
        void main(){ float p = fract(t*.55); float d = vX/len - p*1.4 + .2; float sweep = exp(-d*d*60.);
          vec3 c = mix(vec3(.0,.42,.95), vec3(.05,.78,1.), clamp(vX/len,0.,1.)); gl_FragColor = vec4(mix(c, vec3(1.), sweep*.65), .96); 
          #include <colorspace_fragment>
        }`,
    });
    this.ring = flat(new THREE.Mesh(new THREE.RingGeometry(0.4, 0.49, 48), basic('#ffffff', 0.95)), 5); this.ring.rotation.x = -Math.PI / 2; this.ring.visible = false; this.add(this.ring);
    this.tiles = [0, 1].map((i) => { const m = bar(0, 0, 0.98, 0.98, basic(i ? '#29c5ff' : '#ffffff', i ? 0.42 : 0.35), 2); m.visible = false; this.add(m); return m; });
    this.cursor = bar(0, 0, 0.98, 0.98, basic('#ffcf5c', 0.5), 3); this.cursor.visible = false; this.add(this.cursor);
    this.goals = new THREE.Group(); this.warn = null; this.add(this.goals); this.dotGeo = new THREE.CircleGeometry(0.17, 32); this.hitGeo = new THREE.RingGeometry(0.36, 0.47, 40); this.goalMat = basic('#ffcf5c', 0.95);
    this.picked = bar(0, 0, 0.98, 0.98, basic('#ffcf5c', 0.8), 3); this.picked.visible = false; this.add(this.picked);
  }
  /** Setzt die Gruppe aus zwei gegenüberliegenden Ecken (a1 und h8, Weltkoordinaten) auf das Brett. */
  place(a1, h8) {
    const mid = a1.clone().add(h8).multiplyScalar(0.5), dx = h8.x - a1.x, dz = h8.z - a1.z, side = Math.hypot(dx, dz) / Math.SQRT2;
    // Diagonale a1->h8 zeigt lokal nach (+x, -z)
    this.position.copy(mid); this.rotation.set(0, Math.atan2(-dz, dx) - Math.PI / 4, 0); this.scale.setScalar(Math.max(1e-3, side / 8)); this.updateMatrixWorld(true);
  }
  corner(i) { const [x, z] = [[-4, 4], [4, 4], [4, -4], [-4, -4]][i]; return new THREE.Vector3(x, 0, z).applyMatrix4(this.matrixWorld); }
  /** Gewählte Figur: mögliche Zielfelder zeigen (Punkt = leeres Feld, Ring = Schlagen) und den Tipp-Pfeil so lange ausblenden. */
  focus(from, targets = [], taken = () => false) {
    this.goals.clear(); const on = from !== null; this.mark(this.picked, from); this.arrow.visible = !on; for (const m of [this.ring, ...this.tiles]) m.material.visible = !on;
    for (const s of targets) { const m = flat(new THREE.Mesh(taken(s) ? this.hitGeo : this.dotGeo, this.goalMat), 4); m.rotation.x = -Math.PI / 2; m.position.copy(sqLocal(s, 0.02)); this.goals.add(m); }
  }
  /** Stellung, deren Figuren die Linien verdecken. null = unbekannt. */
  pieces(pos) { for (const m of Object.values(this.ghost)) m.count = 0; if (pos) pos.forEach((c, s) => { if (c !== '.') { const m = this.ghost[c.toLowerCase()]; if (m.count < 20) m.setMatrixAt(m.count++, new THREE.Matrix4().setPosition(sqLocal(s))); } }); for (const m of Object.values(this.ghost)) m.instanceMatrix.needsUpdate = true; }
  /** Linien von vorn nach hinten aufziehen. */
  reveal() { this.from = this.time.value; this.lineMat.uniforms.sweep.value = 0; }
  live(on) { this.want = on ? 1 : 0; }
  /** Felder zeigen, auf denen etwas nicht stimmt. */
  hint(list) {
    if (!this.warn) { this.warn = new THREE.Group(); this.add(this.warn); this.warnGeo = new THREE.RingGeometry(0.4, 0.5, 4, 1, Math.PI / 4); this.warnMat = basic('#ff9d3c', 0.95); }
    this.warn.clear(); for (const s of list) { const m = flat(new THREE.Mesh(this.warnGeo, this.warnMat), 4); m.rotation.x = -Math.PI / 2; m.position.copy(sqLocal(s, 0.02)); m.scale.setScalar(1.35); this.warn.add(m); }
  }
  setup(on) { this.grid.visible = this.fill.visible = on; this.lines.visible = !on; }
  mark(mesh, s) { mesh.visible = s !== null && s !== undefined; if (mesh.visible) { const p = sqLocal(s, 0.012); mesh.position.copy(p); } }
  showMove(from, to) {
    for (const c of [...this.arrow.children]) { c.geometry.dispose(); this.arrow.remove(c); }
    const on = from !== null && from !== undefined; this.ring.visible = on; this.mark(this.tiles[0], on ? from : null); this.mark(this.tiles[1], on ? to : null);
    if (!on) return;
    const a = sqLocal(from), b = sqLocal(to), L = a.distanceTo(b) - 0.12;
    const shape = (g) => { const w = 0.16 + g, hh = 0.4 + g * 1.25, hl = Math.min(0.62, L * 0.62) + g, s = new THREE.Shape(); s.moveTo(0.1 - g, -w); s.lineTo(L - hl, -w); s.lineTo(L - hl, -hh); s.lineTo(L + g * 1.3, 0); s.lineTo(L - hl, hh); s.lineTo(L - hl, w); s.lineTo(0.1 - g, w); s.closePath(); return new THREE.ShapeGeometry(s); };
    this.arrowMat.uniforms.len.value = L;
    for (const [g, mat, y, o] of [[0.15, basic('#001824', 0.3), 0.1, 4], [0.07, basic('#ffffff', 1), 0.16, 6], [0, this.arrowMat, 0.165, 7]]) {
      const m = flat(new THREE.Mesh(shape(g), mat), o); m.rotation.x = -Math.PI / 2; m.position.y = y; this.arrow.add(m);
    }
    this.arrow.position.copy(a); this.arrow.rotation.y = Math.atan2(-(b.z - a.z), b.x - a.x); this.ring.position.copy(b).setY(0.02);
  }
  tick(t) {
    const u = this.lineMat.uniforms, dt = Math.min(0.1, t - this.time.value); this.time.value = t; if (u.sweep.value < 1) u.sweep.value = Math.min(1, (t - this.from) / 0.9);
    u.live.value += ((this.want || 0) - u.live.value) * Math.min(1, dt * 5); u.glow.value = u.sweep.value < 1 ? 1 : u.glow.value * Math.exp(-dt * 2);
    const k = (t * 0.9) % 1; this.ring.scale.setScalar(0.85 + 0.3 * k); this.ring.material.opacity = 0.95 * (1 - k * k); }
}
