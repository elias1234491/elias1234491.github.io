// Kamerabild der Quest über getUserMedia. Der Quest-Browser gibt die nach außen gerichteten Kameras nur her, wenn im
// Kamera-Fenster „Headset-Kameras“ erlaubt wurde. Voreingestellt ist dort nur „Virtuelle Kameras“ (der Avatar).
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const LATENCY = 100; // ms von der Aufnahme bis zum Bild, falls der Browser keine Aufnahmezeit nennt
const OUTWARD = /back|rear|environment|passthrough|rück/i;

export class CameraError extends Error { constructor(kind, name, cams) { super(kind); this.kind = kind; this.info = `${name}; Kameras: ${cams.length ? cams.join(' | ') : 'keine'}`; } }

export class Camera {
  constructor() {
    this.canvas = document.createElement('canvas'); this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    // Muss in der Seite hängen: Lose oder ausgeblendete Videos hält der Browser im AR-Modus an
    const v = this.video = document.createElement('video'); v.playsInline = v.muted = v.autoplay = true; v.setAttribute('aria-hidden', 'true');
    v.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:.01;pointer-events:none'; document.body.append(v);
  }
  get track() { return this.stream?.getVideoTracks()[0]; }
  get live() { return this.track?.readyState === 'live'; }
  open() { return this.live ? Promise.resolve() : (this.opening ||= this.#open().finally(() => { this.opening = null; })); }
  close() { this.stream?.getTracks().forEach((t) => t.stop()); this.stream = null; }
  async #open() {
    const md = navigator.mediaDevices; if (!md?.getUserMedia) throw new CameraError('none', 'kein getUserMedia', []);
    const size = { width: { ideal: 1280 }, height: { ideal: 960 } }, ask = (v) => md.getUserMedia({ audio: false, video: { ...v, ...size } });
    let err = null, stream = null;
    // Nach einer Unterbrechung dieselbe Kamera nehmen, sonst stimmt die gelernte Lage nicht mehr
    if (this.deviceId) stream = await ask({ deviceId: { exact: this.deviceId } }).catch(() => null);
    // „exact“, damit nie unbemerkt die Avatarkamera kommt
    if (!stream) stream = await ask({ facingMode: { exact: 'environment' } }).catch((e) => { err = e; return null; });
    const list = (await md.enumerateDevices().catch(() => [])).filter((d) => d.kind === 'videoinput');
    if (!stream && err.name !== 'NotAllowedError') { const d = list.find((x) => OUTWARD.test(x.label)); if (d) stream = await ask({ deviceId: { exact: d.deviceId } }).catch((e) => { err = e; return null; }); }
    if (!stream) {
      const kind = err.name === 'NotAllowedError' ? 'denied' : err.name === 'NotReadableError' || err.name === 'AbortError' ? 'busy' : 'virtual';
      throw new CameraError(kind, err.name, list.map((d) => d.label || 'ohne Namen'));
    }
    const id = stream.getVideoTracks()[0].getSettings?.().deviceId; this.changed = !!this.deviceId && id !== this.deviceId; this.deviceId = id;
    this.stream = stream; this.video.srcObject = stream; this.last = null;
    // Nicht ewig auf das erste Bild warten: Manche Headsets liefern es erst im AR-Modus
    await Promise.race([this.video.play().catch(() => {}), wait(2500)]);
  }
  /** Ist das Bild schwarz? Dann hat der Browser nur eine virtuelle Kamera bekommen. null = noch kein Bild. */
  async black() {
    const v = this.video; for (let i = 0; i < 30 && !v.videoWidth; i++) await wait(50); if (!v.videoWidth) return null;
    const c = document.createElement('canvas'); c.width = 32; c.height = 24; const x = c.getContext('2d');
    for (let i = 0; i < 12; i++) { x.drawImage(v, 0, 0, 32, 24); if (thumb(x).some((p) => p > 14)) return false; await wait(80); }
    return true;
  }
  #count() { return (this.video.getVideoPlaybackQuality?.().totalVideoFrames || 0) + this.video.currentTime; }
  #draw(src, w, h) { this.canvas.width = w; this.canvas.height = h; this.ctx.drawImage(src, 0, 0); }
  /** Nächstes frisches Bild mit geschätztem Aufnahmezeitpunkt. */
  async grab() {
    const v = this.video; if (v.paused) v.play().catch(() => {});
    // Im AR-Modus malt der Browser die Seite nicht, requestVideoFrameCallback meldet sich dann nie. Deshalb auch selbst nachsehen.
    let fresh = false, time = 0; const n = this.#count(), t0 = performance.now();
    v.requestVideoFrameCallback?.((now, m) => { if (!fresh) time = m.captureTime || 0; fresh = true; });
    while (!fresh && performance.now() - t0 < 400) { await wait(8); if (this.#count() !== n) { await wait(0); fresh = true; } }
    time ||= performance.now() - LATENCY;
    if (v.videoWidth) this.#draw(v, v.videoWidth, v.videoHeight);
    if (!fresh || !v.videoWidth) {
      // Video steht: Bild direkt vom Sensor holen, sonst nur nehmen, was sich wirklich verändert hat
      const b = globalThis.ImageCapture && this.live ? await Promise.race([new ImageCapture(this.track).grabFrame().catch(() => null), wait(900)]) : null;
      if (b) { time = performance.now() - LATENCY; this.#draw(b, b.width, b.height); b.close?.(); }
      else if (!v.videoWidth || this.last === this.#sign()) throw new Error('Die Kamera liefert gerade kein Bild. Versuch es gleich noch einmal.');
    }
    this.last = this.#sign(); const { width: w, height: h } = this.canvas;
    return { image: this.ctx.getImageData(0, 0, w, h), time };
  }
  /** Fingerabdruck: Kamerarauschen macht jedes echte neue Bild anders. */
  #sign() { const { width: w, height: h } = this.canvas, d = this.ctx.getImageData(w >> 2, h >> 1, w >> 1, 2).data; let s = 7; for (let i = 0; i < d.length; i++) s = (s * 31 + d[i]) | 0; return s; }
}
function thumb(x) { const d = x.getImageData(0, 0, 32, 24).data, o = []; for (let i = 0; i < d.length; i += 4) o.push(Math.max(d[i], d[i + 1], d[i + 2])); return o; }
