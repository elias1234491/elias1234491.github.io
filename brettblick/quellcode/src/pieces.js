// Eigene, schlichte Figurensilhouetten für das kleine Brett auf der Tafel (Zeichenfläche 100 x 100).
const B = 'M22 90 Q22 80 32 79 L68 79 Q78 80 78 90 Z ';
const P = {
  p: B + 'M34 77 Q44 66 43 52 L57 52 Q56 66 66 77 Z M36 51 Q36 46 41 46 L59 46 Q64 46 64 51 Z M50 16 A15 15 0 1 0 50.01 16 Z',
  r: B + 'M32 77 L36 44 L64 44 L68 77 Z M28 42 L28 18 L38 18 L38 27 L45 27 L45 18 L55 18 L55 27 L62 27 L62 18 L72 18 L72 42 Z',
  n: B + 'M32 77 Q34 60 48 51 Q38 52 32 58 Q26 62 21 55 Q19 50 25 44 Q33 34 38 24 L38 12 L48 20 Q74 24 75 52 Q75 66 69 77 Z',
  b: B + 'M34 77 Q43 70 43 60 L57 60 Q57 70 66 77 Z M35 59 Q35 54 40 54 L60 54 Q65 54 65 59 Z M50 14 Q70 32 64 47 Q62 52 57 52 L43 52 Q38 52 36 47 Q30 32 50 14 Z M50 5 A5 5 0 1 0 50.01 5 Z',
  q: B + 'M31 77 Q36 66 33 54 L67 54 Q64 66 69 77 Z M33 52 L18 24 L35 38 L37 15 L50 36 L63 15 L65 38 L82 24 L67 52 Z M18 17 A4.5 4.5 0 1 0 18.01 17 Z M37 8 A4.5 4.5 0 1 0 37.01 8 Z M63 8 A4.5 4.5 0 1 0 63.01 8 Z M82 17 A4.5 4.5 0 1 0 82.01 17 Z',
  k: B + 'M31 77 Q36 67 33 58 L67 58 Q64 67 69 77 Z M33 56 Q14 44 22 32 Q32 22 50 38 Q68 22 78 32 Q86 44 67 56 Z M46 32 L46 23 L38 23 L38 15 L46 15 L46 7 L54 7 L54 15 L62 15 L62 23 L54 23 L54 32 Z',
};
const cache = {};
export function drawPiece(ctx, ch, x, y, size) {
  const t = ch.toLowerCase(), white = ch !== t, path = (cache[t] ||= new Path2D(P[t]));
  ctx.save(); ctx.translate(x, y); ctx.scale(size / 100, size / 100); ctx.lineJoin = 'round';
  ctx.lineWidth = 7; ctx.strokeStyle = white ? '#20242c' : '#f6f1e6'; ctx.stroke(path);
  ctx.fillStyle = white ? '#fffdf6' : '#20242c'; ctx.fill(path);
  ctx.restore();
}
