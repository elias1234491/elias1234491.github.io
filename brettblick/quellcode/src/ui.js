// Zeichnet Tafel, Bewertungsbalken und Zug-Schild auf Canvas-Flächen, die im Raum schweben.
import * as THREE from 'three';
import { drawPiece } from './pieces.js';

export const C = { panel: '#15181f', panel2: '#212630', line: '#343b48', ink: '#ffffff', soft: '#b9c2d0', accent: '#29c5ff', accentInk: '#03202c', good: '#7be495', warn: '#ffcf5c', light: '#ecdcb9', dark: '#a9744a' };
export const FONT = (px, w = 600) => `${w} ${px}px Figtree, system-ui, sans-serif`;

export function rr(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }

export class Surface {
  constructor(w, h, meters) {
    this.w = w; this.h = h; this.canvas = document.createElement('canvas'); this.canvas.width = w; this.canvas.height = h;
    this.ctx = this.canvas.getContext('2d'); this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace; this.tex.anisotropy = 8;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(meters, meters * h / w), new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthWrite: false, toneMapped: false }));
    this.mesh.renderOrder = 20; this.buttons = []; this.hover = null;
  }
  begin() { this.buttons = []; this.ctx.clearRect(0, 0, this.w, this.h); this.ctx.textBaseline = 'alphabetic'; this.ctx.textAlign = 'left'; }
  end() { this.tex.needsUpdate = true; }
  text(s, x, y, px, { w = 600, color = C.ink, align = 'left', max } = {}) {
    const c = this.ctx; c.font = FONT(px, w); c.fillStyle = color; c.textAlign = align;
    if (max) while (px > 18 && c.measureText(s).width > max) c.font = FONT(--px, w);
    c.fillText(s, x, y); return c.measureText(s).width;
  }
  wrap(s, x, y, px, width, lh, opt = {}) {
    const c = this.ctx; c.font = FONT(px, opt.w || 500);
    let line = '';
    for (const word of s.split(' ')) { const t = line ? line + ' ' + word : word; if (c.measureText(t).width > width && line) { this.text(line, x, y, px, { w: 500, ...opt }); y += lh; line = word; } else line = t; }
    if (line) { this.text(line, x, y, px, { w: 500, ...opt }); y += lh; }
    return y;
  }
  button(id, label, x, y, w, h, { primary = false, size = 40, disabled = false, sub } = {}) {
    const c = this.ctx, hov = this.hover === id && !disabled;
    rr(c, x, y, w, h, Math.min(32, h / 2)); c.fillStyle = primary ? (hov ? '#8be1ff' : C.accent) : hov ? '#465062' : C.panel2; c.globalAlpha = disabled ? 0.45 : 1; c.fill();
    if (!primary) { c.lineWidth = 3; c.strokeStyle = hov ? '#ffffff' : C.line; c.stroke(); }
    const col = primary ? C.accentInk : C.ink;
    if (sub) { this.text(label, x + 34, y + h / 2 + size * 0.35, size, { w: 750, color: col }); this.text(sub, x + w - 34, y + h / 2 + size * 0.35, size * 0.85, { w: 600, color: primary ? col : C.soft, align: 'right' }); }
    else this.text(label, x + w / 2, y + h / 2 + size * 0.35, size, { w: 750, color: col, align: 'center', max: w - 36 });
    c.globalAlpha = 1;
    if (!disabled) this.buttons.push({ id, x, y, w, h });
  }
  zone(id, x, y, w, h, data) { this.buttons.push({ id, x, y, w, h, data }); }
  at(uv) { const x = uv.x * this.w, y = (1 - uv.y) * this.h; for (let i = this.buttons.length - 1; i >= 0; i--) { const b = this.buttons[i]; if (x >= b.x && y >= b.y && x <= b.x + b.w && y <= b.y + b.h) return { ...b, px: x, py: y }; } return null; }
  card(pad = 6, r = 56) {
    const c = this.ctx; rr(c, pad, pad, this.w - 2 * pad, this.h - 2 * pad, r); c.fillStyle = C.panel; c.fill(); c.lineWidth = 5; c.strokeStyle = '#4a5466'; c.stroke();
  }
}

/** Kleines Brett. pos: 64 Zeichen a1..h8. flip = Schwarz unten. */
export function drawMiniBoard(s, pos, x, y, size, { flip = false, move = null, zones = false, last = null, pick = null, targets = [] } = {}) {
  const c = s.ctx, q = size / 8, sx = (f) => x + (flip ? 7 - f : f) * q, sy = (r) => y + (flip ? r : 7 - r) * q;
  c.save(); rr(c, x, y, size, size, 20); c.clip();
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    c.fillStyle = (f + r) & 1 ? C.light : C.dark; c.fillRect(sx(f), sy(r), q + 1, q + 1);
    if (last && last.includes(r * 8 + f)) { c.fillStyle = 'rgba(255,214,80,.55)'; c.fillRect(sx(f), sy(r), q + 1, q + 1); }
    if (pick === r * 8 + f) { c.fillStyle = 'rgba(255,190,40,.85)'; c.fillRect(sx(f), sy(r), q + 1, q + 1); }
    if (zones) s.zone('sq', sx(f), sy(r), q, q, r * 8 + f);
  }
  for (let i = 0; i < 64; i++) if (pos[i] !== '.') drawPiece(c, pos[i], sx(i & 7) + q * 0.07, sy(i >> 3) + q * 0.04, q * 0.86);
  for (const t of targets) { const x0 = sx(t & 7) + q / 2, y0 = sy(t >> 3) + q / 2; c.beginPath(); if (pos[t] === '.') { c.arc(x0, y0, q * 0.17, 0, 7); c.fillStyle = '#ffbe28'; c.fill(); c.lineWidth = 3; c.strokeStyle = '#15181f'; c.stroke(); } else { c.arc(x0, y0, q * 0.42, 0, 7); c.lineWidth = 8; c.strokeStyle = '#ffbe28'; c.stroke(); } }
  if (move) {
    const [a, b] = move, x0 = sx(a & 7) + q / 2, y0 = sy(a >> 3) + q / 2, x1 = sx(b & 7) + q / 2, y1 = sy(b >> 3) + q / 2, an = Math.atan2(y1 - y0, x1 - x0), L = Math.hypot(x1 - x0, y1 - y0);
    for (const [col, k] of [['#ffffff', 7], ['#0a9fe0', 0]]) {
      c.save(); c.translate(x0, y0); c.rotate(an); c.fillStyle = col; c.beginPath();
      const hw = q * 0.13 + k * 0.6, hh = q * 0.33 + k, hl = q * 0.5 + k; c.moveTo(q * 0.12 - k * .5, -hw); c.lineTo(L - hl, -hw); c.lineTo(L - hl, -hh); c.lineTo(L + k, 0); c.lineTo(L - hl, hh); c.lineTo(L - hl, hw); c.lineTo(q * 0.12 - k * .5, hw); c.closePath(); c.fill(); c.restore();
    }
  }
  c.restore();
}

export const de = (san) => san.replace(/[KQRBN]/g, (m) => ({ K: 'K', Q: 'D', R: 'T', B: 'L', N: 'S' }[m]));
/** Bewertung aus Sicht von Weiß als Text. */
export function evalText(cp, mate) {
  if (mate !== null && mate !== undefined) return mate === 0 ? '#' : `Matt in ${Math.abs(mate)}`;
  const v = Math.round(cp / 10) / 10;
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1).replace('.', ',');
}
/** Gewinnaussicht für Weiß, 0..1 (Kurve wie bei Lichess). */
export const winShare = (cp, mate) => (mate !== null && mate !== undefined ? (mate > 0 ? 1 : 0) : 1 / (1 + Math.exp(-0.00368208 * cp)));

export function drawEvalBar(s, share, label, flip) {
  s.begin(); const c = s.ctx, x = 26, y = 26, w = s.w - 52, h = s.h - 52;
  rr(c, 4, 4, s.w - 8, s.h - 8, 60); c.fillStyle = C.panel; c.fill(); c.lineWidth = 5; c.strokeStyle = '#4a5466'; c.stroke();
  c.save(); rr(c, x, y, w, h, 40); c.clip();
  const white = h * share; c.fillStyle = '#2c313c'; c.fillRect(x, y, w, h); c.fillStyle = '#fbf8f0'; c.fillRect(x, flip ? y : y + h - white, w, white);
  c.fillStyle = C.accent; c.fillRect(x, y + h / 2 - 3, w, 6); c.restore();
  if (label) { const bottomWhite = !flip, whiteAhead = share >= 0.5, atBottom = whiteAhead === bottomWhite; s.text(label, s.w / 2, atBottom ? y + h - 34 : y + 76, 58, { w: 800, align: 'center', color: whiteAhead ? '#15181f' : '#ffffff', max: w - 16 }); }
  s.end();
}
export function drawTag(s, move, ev) {
  s.begin(); const c = s.ctx; rr(c, 8, 8, s.w - 16, s.h - 60, 60); c.fillStyle = C.accent; c.fill(); c.lineWidth = 10; c.strokeStyle = '#ffffff'; c.stroke();
  c.beginPath(); c.moveTo(s.w / 2 - 34, s.h - 56); c.lineTo(s.w / 2, s.h - 8); c.lineTo(s.w / 2 + 34, s.h - 56); c.closePath(); c.fillStyle = '#ffffff'; c.fill();
  s.text(move, 50, 142, 116, { w: 850, color: C.accentInk, max: s.w * 0.56 }); s.text(ev, s.w - 46, 136, 68, { w: 750, color: C.accentInk, align: 'right', max: s.w * 0.3 }); s.end();
}
