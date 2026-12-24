// Analizzatore di spettro (FFT con finestra di Hann).
const fftTables = new Map();

function fft(re, im) {
  const n = re.length;
  let t = fftTables.get(n);
  if (!t) {
    t = { cos: new Float64Array(n / 2), sin: new Float64Array(n / 2), rev: new Uint32Array(n) };
    for (let i = 0; i < n / 2; i++) { t.cos[i] = Math.cos((2 * Math.PI * i) / n); t.sin[i] = -Math.sin((2 * Math.PI * i) / n); }
    for (let i = 1; i < n; i++) t.rev[i] = (t.rev[i >> 1] >> 1) | (i & 1 ? n >> 1 : 0);
    fftTables.set(n, t);
  }
  for (let i = 0; i < n; i++) {
    const j = t.rev[i];
    if (j > i) { let v = re[i]; re[i] = re[j]; re[j] = v; v = im[i]; im[i] = im[j]; im[j] = v; }
  }
  for (let half = 1; half < n; half *= 2) {
    const step = n / (2 * half);
    for (let i = 0; i < n; i += 2 * half) {
      for (let k = 0; k < half; k++) {
        const c = t.cos[k * step], s = t.sin[k * step], a = i + k, b = a + half;
        const x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c;
        re[b] = re[a] - x; im[b] = im[a] - y;
        re[a] += x; im[a] += y;
      }
    }
  }
}

const fftSize = (rate) => (rate > 100000 ? 32768 : rate > 50000 ? 16384 : 8192);

// Potenza per riga, media dei canali (uno o due): una sinusoide a fondo scala dà 1 (0 dB).
function powers(ch, size) {
  const n = Math.min(size, ch[0].length), re = new Float64Array(size), im = new Float64Array(size);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n);
    sum += w;
    re[i] = ch[0][i] * w;
    if (ch[1]) im[i] = ch[1][i] * w; // due canali reali in una sola trasformata
  }
  fft(re, im);
  const out = new Float64Array(size / 2 + 1), scale = 4 / (sum * sum || 1) / (ch[1] ? 2 : 1);
  for (let k = 0; k <= size / 2; k++) {
    const j = (size - k) % size;
    out[k] = ((re[k] ** 2 + im[k] ** 2 + re[j] ** 2 + im[j] ** 2) / 2) * scale;
  }
  return out;
}

const spectrum = {
  low: 20, floor: -120, rate: 48000, size: 8192, now: null, hold: null, touch: null,

  reset() { this.now = this.hold = null; },

  // live: scende con dolcezza e tiene i massimi; altrimenti mostra la misura così com'è
  set(power, rate, size, live) {
    const db = Float32Array.from(power, (p) => 10 * Math.log10(p + 1e-15));
    if (!live || !this.now || this.now.length !== db.length || this.rate !== rate) { this.now = db; this.hold = live ? db.slice() : null; }
    else {
      this.hold ??= db.slice();
      for (let k = 0; k < db.length; k++) {
        this.now[k] = Math.max(db[k], this.now[k] - 2);
        this.hold[k] = Math.max(db[k], this.hold[k] - 0.15);
      }
    }
    this.rate = rate; this.size = size;
  },

  at(list, f0, f1) { // massimo fra due frequenze, interpolando dove le righe sono rade
    const k0 = Math.min(list.length - 1, (f0 * this.size) / this.rate), k1 = (f1 * this.size) / this.rate;
    if (k1 - k0 < 1) {
      const i = Math.min(list.length - 2, Math.floor(k0)), t = Math.min(1, k0 - i);
      return list[i] * (1 - t) + list[i + 1] * t;
    }
    let m = -200;
    for (let k = Math.ceil(k0); k <= Math.min(list.length - 1, k1); k++) m = Math.max(m, list[k]);
    return m;
  },

  draw(g, w, h, d) {
    const left = 46 * d, right = w - 10 * d, top = 24 * d, bottom = h - 20 * d, high = this.rate / 2;
    const span = Math.log(high / this.low), freq = (x) => this.low * Math.exp(((x - left) / (right - left)) * span);
    const px = (f) => left + (Math.log(f / this.low) / span) * (right - left), py = (v) => top + (Math.min(0, Math.max(this.floor, v)) / this.floor) * (bottom - top);
    g.font = `${10 * d}px system-ui`;
    g.textBaseline = 'middle';
    g.textAlign = 'right';
    for (let v = 0; v >= this.floor; v -= 20) {
      g.fillStyle = '#262c37'; g.fillRect(left, py(v), right - left, d);
      g.fillStyle = '#8d95a3'; g.fillText(String(v), left - 6 * d, py(v));
    }
    g.textAlign = 'center';
    for (const f of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000]) {
      if (f > high) break;
      g.fillStyle = '#262c37'; g.fillRect(px(f), top, d, bottom - top);
      g.fillStyle = '#8d95a3'; g.fillText(f < 1000 ? String(f) : `${f / 1000}k`, px(f), h - 9 * d);
    }
    if (!this.now) return;
    const line = (list) => {
      g.beginPath();
      for (let x = left; x <= right; x += d) g.lineTo(x, py(this.at(list, freq(x), freq(x + d))));
    };
    const fill = g.createLinearGradient(0, top, 0, bottom);
    for (const [p, c] of [[0, '#cf6f7e'], [0.2, '#dea36f'], [0.4, '#cfd27c'], [0.6, '#5ccf9a'], [1, '#2a7fa6']]) fill.addColorStop(p, c);
    line(this.now);
    g.lineTo(right, bottom); g.lineTo(left, bottom); g.closePath();
    g.globalAlpha = 0.75; g.fillStyle = fill; g.fill(); g.globalAlpha = 1;
    if (this.hold) { line(this.hold); g.strokeStyle = '#eef0f4'; g.lineWidth = d; g.stroke(); }
    // lettura: il punto toccato, altrimenti la frequenza più forte
    let text = '';
    if (this.touch !== null) {
      const x = Math.max(left, Math.min(right, this.touch * w)), v = this.at(this.now, freq(x), freq(x + d));
      g.fillStyle = '#ffcc4d'; g.fillRect(x, top, d, bottom - top);
      text = `${Math.round(freq(x))} Hz   ${v.toFixed(1)} dB`;
    } else {
      let best = Math.ceil((this.low * this.size) / this.rate);
      for (let k = best; k < this.now.length; k++) if (this.now[k] > this.now[best]) best = k;
      if (this.now[best] > this.floor) text = `Più forte: ${((best * this.rate) / this.size).toFixed(best * this.rate / this.size < 1000 ? 1 : 0)} Hz   ${this.now[best].toFixed(1)} dB`;
    }
    g.fillStyle = '#ffcc4d'; g.textAlign = 'right'; g.font = `bold ${13 * d}px system-ui`;
    g.fillText(text, right, 12 * d);
  },
};

if (typeof module !== 'undefined') module.exports = { fft, powers, fftSize, spectrum };
