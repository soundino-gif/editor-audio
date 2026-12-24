// Generatore di forme d'onda e rumori: un canale, valori fino a ±level.
// Quadra e dente di sega hanno gli spigoli corretti (polyBLEP) contro l'aliasing.
function generate(type, { rate, n, freq = 1000, level = 1, random = Math.random }) {
  const x = new Float32Array(n), dt = freq / rate;
  const blep = (p) => {
    if (p < dt) { p /= dt; return p + p - p * p - 1; }
    if (p > 1 - dt) { p = (p - 1) / dt; return p * p + p + p + 1; }
    return 0;
  };
  const phase = (i) => (i * dt) % 1;
  if (type === 'sine') for (let i = 0; i < n; i++) x[i] = Math.sin(2 * Math.PI * phase(i));
  else if (type === 'square') for (let i = 0; i < n; i++) { const p = phase(i); x[i] = (p < 0.5 ? 1 : -1) + blep(p) - blep((p + 0.5) % 1); }
  else if (type === 'saw') for (let i = 0; i < n; i++) { const p = phase((i + 0.5 / dt) % (1 / dt)); x[i] = 2 * p - 1 - blep(p); }
  else if (type === 'triangle') for (let i = 0; i < n; i++) { const p = (phase(i) + 0.25) % 1; x[i] = 1 - 4 * Math.abs(p - 0.5); }
  else if (type === 'sweep') { // da 20 Hz a 20 kHz, logaritmico
    const k = Math.log(Math.min(20000, rate * 0.45) / 20), T = n / rate;
    for (let i = 0; i < n; i++) x[i] = Math.sin(2 * Math.PI * ((20 * T / k * (Math.exp((i / n) * k) - 1)) % 1));
  } else if (type === 'white') for (let i = 0; i < n; i++) x[i] = 2 * random() - 1;
  else if (type === 'pink') { // −3 dB per ottava: filtri a un polo distribuiti per ottave
    const poles = [];
    for (let f = 2; f < rate / 4; f *= 4) poles.push({ a: Math.exp((-2 * Math.PI * f) / rate), g: Math.sqrt(f), y: 0 });
    for (let i = 0; i < n; i++) {
      const w = 2 * random() - 1;
      let s = 0;
      for (const p of poles) { p.y = p.a * p.y + (1 - p.a) * w; s += p.y / p.g; }
      x[i] = s + (w * 0.5) / Math.sqrt(rate / 4);
    }
  } else if (type === 'brown') { // −6 dB per ottava sopra 20 Hz
    const a = Math.exp((-2 * Math.PI * 20) / rate);
    let y = 0;
    for (let i = 0; i < n; i++) x[i] = y = a * y + 2 * random() - 1;
  } else if (type !== 'silence') throw new Error('Forma sconosciuta');
  let top = 1;
  if (type === 'pink' || type === 'brown') { top = 0; for (const v of x) top = Math.max(top, Math.abs(v)); }
  if (top) for (let i = 0; i < n; i++) x[i] = Math.max(-1, Math.min(1, x[i] / top)) * level;
  return x;
}

if (typeof module !== 'undefined') module.exports = { generate };
