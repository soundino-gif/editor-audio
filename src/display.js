// Display da contatore digitale: cifre a sette segmenti, con i segmenti spenti appena visibili.
const SEGMENTS = { 0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg', '-': 'g', ' ': '' };

// Scrive il testo e restituisce la x finale. h = altezza della cifra; misura soltanto se color è nullo.
function segments(g, text, x, y, h, color) {
  const w = h * 0.52, t = h * 0.115, k = t * 0.18, m = h / 2;
  const bar = (x1, y1, x2, y2) => { // segmento con le punte
    const horizontal = y1 === y2, s = t / 2;
    g.beginPath();
    if (horizontal) { g.moveTo(x1 + k, y1); g.lineTo(x1 + k + s, y1 - s); g.lineTo(x2 - k - s, y1 - s); g.lineTo(x2 - k, y1); g.lineTo(x2 - k - s, y1 + s); g.lineTo(x1 + k + s, y1 + s); }
    else { g.moveTo(x1, y1 + k); g.lineTo(x1 + s, y1 + k + s); g.lineTo(x1 + s, y2 - k - s); g.lineTo(x1, y2 - k); g.lineTo(x1 - s, y2 - k - s); g.lineTo(x1 - s, y1 + k + s); }
    g.fill();
  };
  const lines = { a: [0, 0, w, 0], b: [w, 0, w, m], c: [w, m, w, h], d: [0, h, w, h], e: [0, m, 0, h], f: [0, 0, 0, m], g: [0, m, w, m] };
  if (color) {
    g.save();
    g.transform(1, 0, -0.08, 1, x + h * 0.08, y); // leggera inclinazione
    g.fillStyle = color;
  }
  let at = t / 2;
  for (const c of text) {
    const dots = c === ':' ? [h * 0.3, h * 0.7] : c === '.' ? [h] : null;
    if (dots) {
      if (color) for (const v of dots) g.fillRect(at - t * 0.1, v - t / 2, t, t);
      at += t * 2.1;
      continue;
    }
    if (color) {
      g.save();
      g.translate(at, 0);
      for (const s in lines) {
        const on = SEGMENTS[c].includes(s);
        g.globalAlpha = on ? 1 : 0.07;
        g.shadowColor = color;
        g.shadowBlur = on ? h * 0.18 : 0;
        bar(...lines[s]);
      }
      g.restore();
    }
    at += w + t * 1.9;
  }
  if (color) g.restore();
  return x + at;
}

// info: { time, rate, bits, float, nch, length, selection }; time, length e selection sono testi
function drawDisplay(g, w, h, d, info) {
  const main = '#5df5df', soft = '#ffc45a', pad = 11 * d;
  const label = (text, x, y, on = true) => {
    g.font = `600 ${9 * d}px system-ui`;
    g.textBaseline = 'alphabetic';
    g.fillStyle = on ? '#8fc9c2' : '#2a3a3c';
    g.fillText(text, x, y);
    return x + g.measureText(text).width;
  };
  const small = 11 * d, y1 = 8 * d, big = h - small - 24 * d, y3 = h - small - 7 * d;
  const x0 = segments(g, info.time, pad, y1, big, main) + 9 * d;
  // a destra del tempo: frequenza e bit, in caratteri normali perché così piccoli si leggono meglio
  g.font = `600 ${11.5 * d}px system-ui`;
  g.textBaseline = 'alphabetic';
  g.fillStyle = soft;
  g.fillText(`${info.rate} kHz`, x0, y1 + 9 * d);
  g.fillText(`${info.bits} bit${info.float ? ' float' : ''}`, x0, y1 + big + d);
  // sotto: selezione, durata, canali
  const x = segments(g, info.selection, label('SEL', pad, h - 7 * d) + 5 * d, y3, small, main);
  segments(g, info.length, label('DUR', x + 9 * d, h - 7 * d) + 5 * d, y3, small, main);
  label('STEREO', w - pad - 36 * d, h - 7 * d, info.nch === 2);
  if (info.nch === 1) { g.clearRect(w - pad - 37 * d, y3, 48 * d, h - y3); label('MONO', w - pad - 36 * d, h - 7 * d); }
}
