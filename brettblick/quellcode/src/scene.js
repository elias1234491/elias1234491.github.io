// Alles, was auf dem echten Brett liegt: Rahmen, Gitter, Pfeil, Zielring.
import * as THREE from 'three';

const flat = (o, order) => { o.renderOrder = order; return o; };
const basic = (color, opacity = 1) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });

/** Lokale Koordinaten in Feldbreiten: x nach rechts (a->h), -z zu Reihe 8, y nach oben; Mitte = Brettmitte. */
export const sqLocal = (s, y = 0) => new THREE.Vector3((s & 7) - 3.5, y, 3.5 - (s >> 3));

export class BoardView extends THREE.Group {
  constructor() {
    super();
    // Rahmen mit kräftigen Ecken
    this.frame = new THREE.Group(); this.add(this.frame);
    const bar = (x, z, w, d, mat, o) => { const m = flat(new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat), o); m.rotation.x = -Math.PI / 2; m.position.set(x, 0.01, z); return m; };
    const thin = basic('#29c5ff', 0.75), thick = basic('#ffffff', 0.95);
    for (const s of [-1, 1]) { this.frame.add(bar(0, s * 4.05, 8.1, 0.045, thin, 2), bar(s * 4.05, 0, 0.045, 8.1, thin, 2)); }
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) this.frame.add(bar(sx * 3.7, sz * 4.08, 0.86, 0.1, thick, 3), bar(sx * 4.08, sz * 3.7, 0.1, 0.86, thick, 3));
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
    this.goals = new THREE.Group(); this.add(this.goals); this.dotGeo = new THREE.CircleGeometry(0.17, 32); this.hitGeo = new THREE.RingGeometry(0.36, 0.47, 40); this.goalMat = basic('#ffcf5c', 0.95);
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
  setup(on) { this.grid.visible = this.fill.visible = on; }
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
  tick(t) { this.time.value = t; const k = (t * 0.9) % 1; this.ring.scale.setScalar(0.85 + 0.3 * k); this.ring.material.opacity = 0.95 * (1 - k * k); }
}
