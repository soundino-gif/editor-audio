// Indicatore di livello verticale, uno per canale. Riceve i campioni man mano
// che passano (in ascolto o in registrazione) e disegna in dBFS:
// barra piena = picco, barra chiara = RMS (300 ms), trattino = media da play/rec,
// linea = picco trattenuto, spia in alto = clip.
const FLOOR = -60;
const toDb = (v) => (v > 0 ? 20 * Math.log10(v) : -Infinity);
const fmtDb = (v) => (v > 0 ? toDb(v).toFixed(1) : '−∞');

const meter = {
  ch: [],
  reset(n = this.ch.length || 2) {
    this.ch = Array.from({ length: n }, () => ({ peak: 0, ms: 0, sum: 0, count: 0, max: 0, clip: false }));
  },
  feed(data, rate) {
    if (data.length !== this.ch.length) this.reset(data.length);
    data.forEach((x, c) => {
      if (!x.length) return;
      const m = this.ch[c];
      let peak = 0, sum = 0;
      for (let i = 0; i < x.length; i++) {
        const v = Math.abs(x[i]);
        if (v > peak) peak = v;
        sum += v * v;
      }
      const dt = x.length / rate, k = 1 - Math.exp(-dt / 0.3);
      m.peak = Math.max(peak, m.peak * 10 ** ((-24 * dt) / 20)); // ricade di 24 dB al secondo
      m.ms += (sum / x.length - m.ms) * k;
      m.sum += sum;
      m.count += x.length;
      m.max = Math.max(m.max, peak);
      if (peak >= 0.99999) m.clip = true;
    });
  },
  rest() { for (const m of this.ch) { m.peak = 0; m.ms = 0; } },
  values() {
    return this.ch.map((m) => ({ max: m.max, rms: Math.sqrt(m.ms), mean: m.count ? Math.sqrt(m.sum / m.count) : 0, clip: m.clip }));
  },
  draw(g, w, h, d) {
    if (!this.ch.length) this.reset(2);
    const n = this.ch.length, scaleW = 26 * d, top = 24 * d, foot = 62 * d;
    const barsH = h - top - foot, col = (w - scaleW) / n, bw = Math.min(col - 6 * d, 34 * d);
    const yOf = (v) => top + Math.max(0, Math.min(1, toDb(v) / FLOOR)) * barsH;
    const amp = (db) => 10 ** (db / 20);
    g.textBaseline = 'middle';
    g.textAlign = 'right';
    g.font = `${10 * d}px system-ui`;
    g.fillStyle = '#8d95a3';
    for (const v of [0, -3, -6, -9, -12, -18, -24, -30, -36, -48, -60]) {
      const y = yOf(amp(v));
      if (barsH < 300 * d && (v === -3 || v === -9)) continue;
      g.fillText(String(v), scaleW - 5 * d, y);
    }
    const grad = g.createLinearGradient(0, top + barsH, 0, top);
    for (const [at, color] of [[0, '#29c5ff'], [0.45, '#29c5ff'], [0.62, '#2bff88'], [0.8, '#ffe62b'], [0.93, '#ff3d55'], [1, '#ff1744']]) grad.addColorStop(at, color);
    g.textAlign = 'center';
    this.values().forEach((v, c) => {
      const m = this.ch[c], x = scaleW + c * col + (col - bw) / 2;
      g.fillStyle = '#0d0f12';
      g.fillRect(x, top, bw, barsH);
      // scala spenta sempre visibile, barra accesa con alone
      g.fillStyle = grad;
      g.globalAlpha = 0.14;
      g.fillRect(x, top, bw, barsH);
      g.globalAlpha = 0.75;
      g.fillRect(x, yOf(m.peak), bw, top + barsH - yOf(m.peak));
      g.globalAlpha = 1;
      const tip = yOf(v.rms);
      g.shadowColor = v.rms > amp(-6) ? '#ff3d55' : v.rms > amp(-14) ? '#ffe62b' : v.rms > amp(-30) ? '#2bff88' : '#29c5ff';
      g.shadowBlur = 16 * d;
      g.fillRect(x + bw * 0.2, tip, bw * 0.6, top + barsH - tip);
      g.shadowBlur = 0;
      g.fillStyle = '#5a96ff';
      if (v.mean > 0) g.fillRect(x - 2 * d, yOf(v.mean) - d, bw + 4 * d, 3 * d);
      g.fillStyle = '#fff';
      if (v.max > 0) g.fillRect(x, yOf(v.max) - d, bw, 2 * d);
      g.fillStyle = v.clip ? '#ff3b30' : '#343a44';
      g.fillRect(x, 6 * d, bw, 12 * d);
      g.font = `${10 * d}px system-ui`;
      for (const [i, value, color] of [[0, v.max, '#fff'], [1, v.rms, '#4fd1a5'], [2, v.mean, '#5a96ff']]) {
        g.fillStyle = color;
        g.fillText(fmtDb(value), x + bw / 2, top + barsH + (22 + i * 13) * d);
      }
      g.fillStyle = '#8d95a3';
      g.fillText(n === 2 ? 'LR'[c] : String(c + 1), x + bw / 2, top + barsH + 8 * d);
    });
    g.textAlign = 'right';
    for (const [i, label, color] of [[0, 'pk', '#fff'], [1, 'rms', '#4fd1a5'], [2, 'med', '#5a96ff']]) {
      g.fillStyle = color;
      g.fillText(label, scaleW - 3 * d, top + barsH + (22 + i * 13) * d);
    }
    g.textAlign = 'left';
  },
};
