// Elaborazioni lunghe, eseguite fuori dalla pagina (Web Worker): tempo, tono,
// riduzione del rumore, ricerca degli attacchi. Usa fft() di spectrum.js.
const hann = (n) => Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
const frameSize = (rate) => (rate > 100000 ? 4 : rate > 50000 ? 2 : 1);
const pairs = (ch, fn) => { // due canali per volta
  const out = [];
  for (let c = 0; c < ch.length; c += 2) out.push(...fn(ch.slice(c, c + 2)));
  return out;
};

// Legge un quadro centrato in c, con finestra; il secondo canale va nella parte immaginaria.
function frame(ch, c, w, re, im) {
  const N = w.length, x = ch[0], y = ch[1], n = x.length;
  for (let i = 0, p = c - N / 2; i < N; i++, p++) {
    const inside = p >= 0 && p < n;
    re[i] = inside ? x[p] * w[i] : 0;
    im[i] = inside && y ? y[p] * w[i] : 0;
  }
  fft(re, im);
}

// Antitrasforma e somma il quadro all'uscita.
function overlap(out, weight, c, w, re, im) {
  const N = w.length, m = weight.length;
  fft(im, re);
  for (let i = 0, p = c - N / 2; i < N; i++, p++) {
    if (p < 0 || p >= m) continue;
    out[0][p] += (re[i] * w[i]) / N;
    if (out[1]) out[1][p] += (im[i] * w[i]) / N;
    weight[p] += w[i] * w[i];
  }
}
const finish = (out, weight) => { for (const x of out) for (let i = 0; i < x.length; i++) x[i] /= Math.max(1e-6, weight[i]); return out; };

// Durata per ratio senza cambiare tono: phase vocoder con le fasi agganciate ai picchi.
// La rotazione di fase è la stessa per i due canali, così l'immagine stereo non si sposta.
function stretchMusic(all, ratio, rate, progress) {
  const N = 4096 * frameSize(rate), H = N / 4, w = hann(N), n = all[0].length, m = Math.max(1, Math.round(n * ratio));
  return pairs(all, (ch) => {
    const out = ch.map(() => new Float32Array(m)), weight = new Float32Array(m), last = Math.ceil(m / H);
    let ar = new Float64Array(N), ai = new Float64Array(N), pr = new Float64Array(N), pi = new Float64Array(N);
    const br = new Float64Array(N), bi = new Float64Array(N), power = new Float64Array(N / 2 + 1);
    const rr = new Float64Array(N / 2 + 1).fill(1), ri = new Float64Array(N / 2 + 1), nr = rr.slice(), ni = ri.slice();
    for (let k = 0; k <= last; k++) {
      const c = Math.round((k * H) / ratio);
      frame(ch, c, w, ar, ai);
      if (k) {
        frame(ch, c - H, w, br, bi); // un passo prima: dà l'avanzamento di fase esatto
        for (let i = 1; i < N / 2; i++) power[i] = ar[i] ** 2 + ai[i] ** 2 + ar[N - i] ** 2 + ai[N - i] ** 2;
        const peaks = [];
        for (let i = 2; i < N / 2 - 2; i++) if (power[i] > power[i - 1] && power[i] >= power[i + 1] && power[i] > power[i - 2] && power[i] >= power[i + 2]) peaks.push(i);
        for (let q = 0, from = 1; q < peaks.length; q++) {
          const p = peaks[q], to = q + 1 < peaks.length ? (p + peaks[q + 1]) >> 1 : N / 2 - 1, s = N - p;
          let x = pr[p] * br[p] + pi[p] * bi[p] + pr[s] * br[s] + pi[s] * bi[s];
          let y = pi[p] * br[p] - pr[p] * bi[p] - pi[s] * br[s] + pr[s] * bi[s];
          const a = Math.hypot(x, y);
          if (a > 1e-20) { x /= a; y /= a; } else { x = 1; y = 0; }
          let u = rr[p] * x - ri[p] * y, v = rr[p] * y + ri[p] * x;
          const size = Math.hypot(u, v);
          u /= size; v /= size;
          for (let i = from; i <= to; i++) { nr[i] = u; ni[i] = v; }
          from = to + 1;
        }
        rr.set(nr); ri.set(ni);
      }
      pr.set(ar); pi.set(ai);
      for (let i = 1; i < N / 2; i++) {
        const u = rr[i], v = ri[i], s = N - i, x = ar[i], y = ar[s];
        ar[i] = x * u - ai[i] * v; ai[i] = x * v + ai[i] * u;
        ar[s] = y * u + ai[s] * v; ai[s] = ai[s] * u - y * v;
      }
      overlap(out, weight, k * H, w, ar, ai);
      if (k % 20 === 0) progress?.(k / last);
    }
    return finish(out, weight);
  });
}

// Durata per ratio ricucendo pezzetti simili (WSOLA): conserva gli attacchi di voce e percussioni.
function stretchRhythm(ch, ratio, rate, progress) {
  const n = ch[0].length, m = Math.max(1, Math.round(n * ratio));
  const H = Math.round(rate * 0.02), S = Math.round(rate * 0.012), step = Math.max(1, Math.round(rate / 12000)), w = hann(2 * H);
  const mono = new Float32Array(n);
  // pesi diversi: due canali in controfase non si annullano
  ch.forEach((x, c) => { for (let i = 0; i < n; i++) mono[i] += x[i] * 0.7 ** c; });
  const at = (p) => (p >= 0 && p < n ? mono[p] : 0);
  const out = ch.map(() => new Float32Array(m)), last = Math.ceil(m / H);
  let before = 0;
  for (let k = 0; k <= last; k++) {
    let c = Math.round((k * H) / ratio);
    if (k) {
      const natural = before + H, target = c;
      const score = (d) => {
        let xy = 0, yy = 1e-9;
        for (let i = -H; i < 0; i += step) { const y = at(target + d + i); xy += at(natural + i) * y; yy += y * y; }
        return xy / Math.sqrt(yy);
      };
      let best = 0, top = score(0) + 1e-9;
      const look = (d) => { const s = score(d); if (s > top) { top = s; best = d; } };
      if (natural !== target) {
        for (let d = -S; d <= S; d += step) look(d);
        for (let d = best - step + 1, end = best + step; d < end; d++) look(d);
      }
      c += best;
    }
    for (let j = 0; j < ch.length; j++) {
      for (let i = 0; i < 2 * H; i++) {
        const p = c - H + i, q = k * H - H + i;
        if (q >= 0 && q < m && p >= 0 && p < n) out[j][q] += ch[j][p] * w[i];
      }
    }
    before = c;
    if (k % 20 === 0) progress?.(k / last);
  }
  return out;
}

const stretch = (ch, { ratio, rhythm }, rate, progress) => (rhythm ? stretchRhythm : stretchMusic)(ch, ratio, rate, progress);

// Rilegge l'audio a passo diverso (sinc con finestra), m campioni in uscita.
function reread(ch, step, m) {
  const cut = Math.min(1, 1 / step) * 0.97, W = Math.ceil(24 / cut), fine = 256, table = new Float32Array((W + 1) * fine + 2);
  for (let i = 0; i < table.length; i++) {
    const x = i / fine, a = Math.PI * x * cut;
    table[i] = x >= W ? 0 : (i ? Math.sin(a) / a : 1) * cut * (0.42 + 0.5 * Math.cos((Math.PI * x) / W) + 0.08 * Math.cos((2 * Math.PI * x) / W));
  }
  return ch.map((x) => {
    const out = new Float32Array(m);
    for (let i = 0; i < m; i++) {
      const p = i * step, from = Math.max(0, Math.ceil(p - W)), to = Math.min(x.length - 1, Math.floor(p + W));
      let sum = 0;
      for (let k = from; k <= to; k++) {
        const d = Math.abs(p - k) * fine, j = d | 0;
        sum += x[k] * (table[j] + (table[j + 1] - table[j]) * (d - j));
      }
      out[i] = sum;
    }
    return out;
  });
}

// Tono in semitoni, stessa durata.
function pitch(ch, { semitones, rhythm }, rate, progress) {
  const p = 2 ** (semitones / 12);
  return reread(stretch(ch, { ratio: p, rhythm }, rate, (v) => progress?.(v * 0.8)), p, ch[0].length);
}

// Riduzione del rumore: noise è un pezzo di solo rumore della stessa registrazione.
function denoise(all, { noise, db }, rate, progress) {
  const N = 2048 * frameSize(rate), H = N / 4, w = hann(N), n = all[0].length, floor = 10 ** (-db / 20);
  const re = new Float64Array(N), im = new Float64Array(N);
  const power = (i) => { const s = (N - i) % N; return re[i] ** 2 + im[i] ** 2 + re[s] ** 2 + im[s] ** 2; };
  const profile = pairs(noise, (ch) => {
    const sum = new Float64Array(N / 2 + 1);
    let count = 0;
    for (let c = Math.min(N / 2, ch[0].length >> 1); !count || c + N / 2 <= ch[0].length; c += H) {
      frame(ch, c, w, re, im);
      for (let i = 0; i <= N / 2; i++) sum[i] += power(i);
      count++;
    }
    return [sum.map((v, i) => { // media con le righe vicine
      let s = 0, k = 0;
      for (let j = Math.max(0, i - 2); j <= Math.min(N / 2, i + 2); j++) { s += sum[j]; k++; }
      return s / k / count + 1e-20;
    })];
  });
  let pair = 0;
  return pairs(all, (ch) => {
    const mean = profile[pair++], out = ch.map(() => new Float32Array(n)), weight = new Float32Array(n), last = Math.ceil(n / H);
    const clean = new Float64Array(N / 2 + 1), gain = new Float64Array(N / 2 + 1);
    for (let k = 0; k <= last; k++) {
      frame(ch, k * H, w, re, im);
      for (let i = 0; i <= N / 2; i++) {
        const snr = power(i) / (mean[i] * 1.5), prior = 0.96 * clean[i] + 0.04 * Math.max(0, snr - 1); // evita il rumore "musicale"
        const g = prior / (1 + prior);
        // un attacco forte passa subito, senza aspettare la media
        gain[i] = Math.max(floor, g, snr > 12 ? 1 - 1 / snr : 0);
        clean[i] = gain[i] ** 2 * snr;
      }
      for (let i = 0; i <= N / 2; i++) {
        re[i] *= gain[i]; im[i] *= gain[i];
        if (i && i < N / 2) { re[N - i] *= gain[i]; im[N - i] *= gain[i]; }
      }
      overlap(out, weight, k * H, w, re, im);
      if (k % 20 === 0) progress?.(k / last);
    }
    return finish(out, weight);
  });
}

// Cambio di frequenza di campionamento: filtro sinc con finestra di Kaiser, circa 120 dB
// di attenuazione, banda piatta fino a 0,45 volte la frequenza più bassa delle due.
// Le due frequenze stanno fra loro come L/M, quindi bastano L serie di coefficienti esatti.
function changeRate(ch, { to }, rate, progress) {
  if (to === rate) return ch;
  let g = rate, b = to;
  while (b) [g, b] = [b, g % b];
  const L = to / g, M = rate / g, n = ch[0].length, m = Math.max(1, Math.round((n * to) / rate));
  const scale = Math.min(1, to / rate), cut = 0.9515 * scale, W = Math.ceil(80 / scale), taps = 2 * W;
  if (L * taps > 1.6e7) return reread(ch, rate / to, m); // frequenze insolite: tabella interpolata
  const bessel = (x) => { let sum = 1, t = 1; for (let k = 1; t > 1e-14 * sum; k++) sum += t *= (x / (2 * k)) ** 2; return sum; };
  const beta = 12.27, top = bessel(beta), table = new Float64Array(L * taps);
  for (let p = 0; p < L; p++) {
    let sum = 0;
    for (let k = 0; k < taps; k++) {
      const x = k - W + 1 - p / L, y = Math.PI * x * cut, u = x / W;
      const v = Math.abs(u) >= 1 ? 0 : (y ? Math.sin(y) / y : 1) * bessel(beta * Math.sqrt(1 - u * u));
      table[p * taps + k] = v / top;
      sum += v / top;
    }
    for (let k = 0; k < taps; k++) table[p * taps + k] /= sum;
  }
  return ch.map((x, c) => {
    const out = new Float32Array(m);
    for (let i = 0, at = 0, p = 0; i < m; i++) {
      const first = at - W + 1, from = Math.max(0, -first), end = Math.min(taps, n - first), base = p * taps;
      let sum = 0;
      for (let k = from; k < end; k++) sum += x[first + k] * table[base + k];
      out[i] = sum;
      p += M;
      while (p >= L) { p -= L; at++; }
      if (i % 200000 === 0) progress?.((c + i / m) / ch.length);
    }
    return out;
  });
}

// Attacchi dei suoni, per tagliare un loop. hits li trova tutti con la loro forza,
// pickHits sceglie quelli abbastanza forti: sensitivity da 0 a 1.
const onsets = (ch, { sensitivity }, rate) => pickHits(hitsIn(ch, {}, rate), sensitivity);
const limitOf = (top, sensitivity) => top * 0.5 * 0.03 ** sensitivity;
function pickHits({ top, gap, list }, sensitivity) {
  const found = [], least = limitOf(top, sensitivity);
  for (const [at, force] of list) if (force >= least && (!found.length || at - found.at(-1) >= gap)) found.push(at);
  return found;
}
function hitsIn(ch, _, rate) {
  const n = ch[0].length, N = 1024 * frameSize(rate), H = N / 8, w = hann(N), frames = Math.floor(n / H) + 1;
  const re = new Float64Array(N), im = new Float64Array(N), old = new Float64Array(N / 2), flux = new Float64Array(frames);
  let loud = 0;
  for (const x of ch) for (let i = 0; i < n; i++) loud = Math.max(loud, Math.abs(x[i]));
  if (!loud) return { top: 0, gap: 0, list: [] };
  const scale = 200 / (N * loud);
  for (let k = 0; k < frames; k++) {
    frame(ch.slice(0, 2), k * H, w, re, im);
    // per bande larghe mezza ottava, così una cassa conta quanto un piatto
    for (let j = 0, i = 1; i < N / 2; j++) {
      const end = Math.min(N / 2, Math.max(i + 1, Math.round(i * 1.41)));
      let sum = 0;
      for (; i < end; i++) sum += re[i] ** 2 + im[i] ** 2 + re[N - i] ** 2 + im[N - i] ** 2;
      const v = Math.log1p(scale * Math.sqrt(sum));
      flux[k] += Math.max(0, v - old[j]);
      old[j] = v;
    }
  }
  const top = flux.reduce((a, b) => Math.max(a, b), 0), least = limitOf(top, 1), near = Math.round((0.05 * rate) / H), gap = 0.06 * rate;
  const found = [];
  for (let k = 0; k < frames; k++) {
    let mean = 0, count = 0, best = true;
    for (let j = Math.max(0, k - near); j <= Math.min(frames - 1, k + near); j++) {
      mean += flux[j]; count++;
      if (Math.abs(j - k) <= near / 2 && (flux[j] > flux[k] || (flux[j] === flux[k] && j < k))) best = false;
    }
    if (!best || flux[k] < least || flux[k] < 1.3 * (mean / count)) continue;
    // punto preciso: dove l'ampiezza comincia a salire
    const a = Math.max(0, k * H - N / 2), b = Math.min(n, k * H + N / 2);
    let peak = 0;
    for (let i = a; i < b; i++) for (const x of ch) peak = Math.max(peak, Math.abs(x[i]));
    let before = 0;
    for (let i = a; i < Math.min(b, a + N / 8); i++) for (const x of ch) before = Math.max(before, Math.abs(x[i]));
    const level = Math.max(peak * 0.1, before + (peak - before) * 0.1);
    let at = a;
    while (at < b && !ch.some((x) => Math.abs(x[at]) >= level)) at++;
    at = Math.max(0, at - Math.round(rate * 0.001));
    found.push([at, flux[k]]);
  }
  return { top, gap, list: found };
}

const jobs = { stretch, pitch, denoise, onsets, convert: changeRate, hits: hitsIn };
if (typeof importScripts === 'function') {
  onmessage = ({ data: { op, ch, args, rate } }) => {
    const result = jobs[op](ch, args, rate, (progress) => postMessage({ progress }));
    postMessage({ result }, result[0]?.buffer ? result.map((x) => x.buffer) : []);
  };
}
if (typeof module !== 'undefined') {
  globalThis.fft ??= require('./spectrum.js').fft;
  module.exports = { ...jobs, pickHits };
}
