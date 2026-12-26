// Kamerabild der Quest über getUserMedia. Im AR-Modus liefert der Browser die nach vorn gerichteten Kameras.
export class Camera {
  constructor() { this.video = document.createElement('video'); this.video.playsInline = true; this.video.muted = true; this.canvas = document.createElement('canvas'); this.ctx = this.canvas.getContext('2d', { willReadFrequently: true }); }
  get live() { return !!this.stream?.getVideoTracks().some((t) => t.readyState === 'live'); }
  async open() {
    if (this.live) return;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Dieser Browser gibt die Kamera nicht frei.');
    const size = { width: { ideal: 1280 }, height: { ideal: 960 } };
    // „exact“, damit nie die Avatar- oder Selfiekamera erwischt wird
    try { this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { exact: 'environment' }, ...size } }); }
    catch (e) {
      if (e.name === 'NotAllowedError') throw e;
      // Manche Browser-Versionen melden keine Blickrichtung: dann nach dem Namen gehen
      const dev = (await navigator.mediaDevices.enumerateDevices()).find((d) => d.kind === 'videoinput' && /back|rear|environment|passthrough|rück/i.test(d.label));
      if (!dev) throw e;
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { deviceId: { exact: dev.deviceId }, ...size } });
    }
    this.video.srcObject = this.stream;
    // Nicht ewig auf das erste Bild warten: Manche Headsets liefern es erst im AR-Modus
    await Promise.race([this.video.play().catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);
  }
  /** Nächstes frisches Bild mit geschätztem Aufnahmezeitpunkt. */
  async grab() {
    const v = this.video;
    const t = await new Promise((res) => {
      if (!v.requestVideoFrameCallback) return setTimeout(() => res(performance.now() - 60), 80);
      const to = setTimeout(() => res(performance.now() - 60), 1000);
      v.requestVideoFrameCallback((now, m) => { clearTimeout(to); res(m.captureTime || now - 60); });
    });
    const { videoWidth: w, videoHeight: h } = v;
    if (!w) throw new Error('Die Kamera liefert kein Bild.');
    this.canvas.width = w; this.canvas.height = h; this.ctx.drawImage(v, 0, 0);
    return { image: this.ctx.getImageData(0, 0, w, h), time: t };
  }
}
