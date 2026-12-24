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
  const main = '#5df5df', soft = '#ffc45a', pad = 14 * d;
  const label = (text, x, y, on = true) => {
    g.font = `600 ${10 * d}px system-ui`;
    g.textBaseline = 'alphabetic';
    g.fillStyle = on ? '#7fb8b2' : '#2a3a3c';
    g.fillText(text, x, y);
    return x + g.measureText(text).width;
  };
  const big = Math.min(h * 0.36, (w - 2 * pad) / (segments(g, info.time, 0, 0, 100, null) / 100 + 0.08));
  segments(g, info.time, pad, 10 * d, big, main);
  const small = 15 * d, y2 = 10 * d + big + (h - big - 10 * d) * 0.24, y3 = 10 * d + big + (h - big - 10 * d) * 0.66;
  let x = label('HZ', segments(g, info.rate, pad, y2, small, soft) + 2 * d, y2 + small);
  x = label('BIT', segments(g, info.bits, x + 12 * d, y2, small, soft) + 2 * d, y2 + small);
  label('FLOAT', x + 5 * d, y2 + small, info.float);
  label('STEREO', w - pad - 40 * d, y2 + 5 * d, info.nch === 2);
  label('MONO', w - pad - 40 * d, y2 + small + 2 * d, info.nch === 1);
  segments(g, info.selection, label('SEL', pad, y3 + small) + 6 * d, y3, small, main);
  segments(g, info.length, label('DURATA', w / 2, y3 + small) + 6 * d, y3, small, main);
}
