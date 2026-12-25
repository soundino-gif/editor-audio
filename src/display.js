// Display da contatore digitale: cifre a sette segmenti, con i segmenti spenti appena visibili.
const SEGMENTS = { 0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg', '-': 'g', ' ': '' };

// Scrive il testo e restituisce la x finale. h = altezza della cifra; air = spazio in più
// attorno a due punti e punto; misura soltanto se color è nullo.
function segments(g, text, x, y, h, color, air = 0) {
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
      at += air / 2;
      if (color) for (const v of dots) g.fillRect(at - t * 0.1, v - t / 2, t, t);
      at += t * 2.1 + air / 2;
      continue;
    }
    if (color) {
      g.save();
      g.translate(at, 0);
      for (const s in lines) {
        g.globalAlpha = SEGMENTS[c].includes(s) ? 1 : 0.07; // bordi netti, senza alone
        bar(...lines[s]);
      }
      g.restore();
    }
    at += w + t * 1.9;
  }
  if (color) g.restore();
  return x + at;
}

const LCD = { // colore delle cifre, delle scritte piccole e del formato
  acqua: ['#5df5df', '#9fd6cf', '#ffce73'], ambra: ['#ffc045', '#d9b67c', '#fff0cf'], rosso: ['#ff6156', '#dd9b95', '#ffd9b0'],
  blu: ['#74bdff', '#a3c0de', '#ffce73'], bianco: ['#f2f5fa', '#a9b1be', '#ffce73'],
};

// info: { time, bars, length, selection, color }: testi; bars, se c'è, sono le battute
function drawDisplay(g, w, h, d, info) {
  const [main, soft] = LCD[info.color] ?? LCD.acqua, pad = 12 * d;
  const small = 13 * d, y1 = 8 * d, big = 24 * d, y3 = h - small - 8 * d;
  segments(g, info.time, pad, y1, big, main, big * 0.2);
  g.font = `600 ${10.5 * d}px system-ui`;
  g.textBaseline = 'alphabetic';
  let x = pad;
  for (const [name, text] of [['SEL', info.selection], ['DUR', info.length], ...(info.bars ? [['BATT', info.bars]] : [])]) {
    g.fillStyle = soft;
    g.fillText(name, x, y3 + small);
    x = segments(g, text, x + g.measureText(name).width + 6 * d, y3, small, main, small * 0.14) + 12 * d;
  }
}
