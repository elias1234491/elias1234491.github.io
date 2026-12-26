// Schneidet für jedes Feld ein aufrechtes kleines Bild aus dem Kamerabild: Fuß der Figur immer an derselben Stelle, immer gleich groß.
export const PW = 48, PH = 64, CELL = 24, FOOT = 47;
/** Zwei Ausschnitte: klein und schnell für „steht da etwas?“, groß und scharf für „welche Figur ist es?“. */
export const QUICK = { w: PW, h: PH, cell: CELL, foot: FOOT }, SHARP = { w: 64, h: 96, cell: 40, foot: 77 };

/** Helligkeit des ganzen Bretts: damit zählt „heller oder dunkler als das Brett“ und nicht die Lampe im Zimmer. */
export function boardLight(img, view) {
  const { width: W, height: H, data } = img, v = [];
  for (let y = 0.25; y < 8; y += 0.5) for (let x = 0.25; x < 8; x += 0.5) { const [u, w] = view.project(x, y, 0), a = Math.round(u), b = Math.round(w); if (a < 0 || b < 0 || a >= W || b >= H) continue; const p = (b * W + a) * 4; v.push(0.3 * data[p] + 0.59 * data[p + 1] + 0.11 * data[p + 2]); }
  if (v.length < 40) return { mid: 110, spread: 45 }; const m = v.reduce((a, b) => a + b, 0) / v.length; return { mid: m, spread: Math.max(12, Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length)) };
}
/**
 * Feld s als Bild (RGB, 0..255) in out ab at. Liefert { tilt, seen }: tilt = wie schräg geschaut wird (0 von oben, 1 von der Seite), seen = Anteil im Kamerabild.
 */
export function cut(img, view, s, out, at = 0, { w: PW, h: PH, cell: CELL, foot: FOOT } = QUICK) {
  const { width: W, height: H, data } = img, x = (s & 7) + 0.5, y = (s >> 3) + 0.5, c = view.project(x, y, 0), t = view.project(x, y, 1), a = view.project(x + 0.5, y, 0), b = view.project(x - 0.5, y, 0), d = view.project(x, y + 0.5, 0), e = view.project(x, y - 0.5, 0);
  // Feldbreite im Bild: lange Achse der Ellipse, zu der ein Kreis auf dem Brett wird
  const jx = [a[0] - b[0], a[1] - b[1]], jy = [d[0] - e[0], d[1] - e[1]], E = jx[0] ** 2 + jx[1] ** 2 + jy[0] ** 2 + jy[1] ** 2, det = jx[0] * jy[1] - jx[1] * jy[0], size = Math.sqrt((E + Math.sqrt(Math.max(0, E * E - 4 * det * det))) / 2), k = size / CELL;
  let ux = t[0] - c[0], uy = t[1] - c[1]; const l = Math.hypot(ux, uy), tilt = l / size; if (l < 1e-6) { ux = 0; uy = -1; } else { ux /= l; uy /= l; } const rx = -uy, ry = ux; let n = 0;
  // Ist das Bild größer als der Ausschnitt, über mehrere Punkte mitteln, sonst flimmert es
  const sub = k > 1.3 ? 2 : 1;
  for (let j = 0, q = at; j < PH; j++) for (let i = 0; i < PW; i++, q += 3) {
    let R = 0, G = 0, B = 0, m = 0;
    for (let g = 0; g < sub; g++) for (let h = 0; h < sub; h++) {
      const p = (i - (PW - 1) / 2 + (sub > 1 ? h * 0.5 - 0.25 : 0)) * k, z = (FOOT - j + (sub > 1 ? g * 0.5 - 0.25 : 0)) * k, u = c[0] + p * rx + z * ux, v = c[1] + p * ry + z * uy, i0 = Math.floor(u), j0 = Math.floor(v); if (i0 < 0 || j0 < 0 || i0 >= W - 1 || j0 >= H - 1) continue;
      const fu = u - i0, fv = v - j0, o = (j0 * W + i0) * 4, w0 = (1 - fu) * (1 - fv), w1 = fu * (1 - fv), w2 = (1 - fu) * fv, w3 = fu * fv, o2 = o + W * 4;
      R += data[o] * w0 + data[o + 4] * w1 + data[o2] * w2 + data[o2 + 4] * w3; G += data[o + 1] * w0 + data[o + 5] * w1 + data[o2 + 1] * w2 + data[o2 + 5] * w3; B += data[o + 2] * w0 + data[o + 6] * w1 + data[o2 + 2] * w2 + data[o2 + 6] * w3; m++;
    }
    if (m) { out[q] = R / m; out[q + 1] = G / m; out[q + 2] = B / m; n++; } else out[q] = out[q + 1] = out[q + 2] = 0;
  }
  return { tilt: Math.min(1.3, tilt), seen: n / (PW * PH) };
}
