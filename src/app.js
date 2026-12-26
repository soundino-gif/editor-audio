const $ = (id) => document.getElementById(id);
const wave = $('wave'), over = $('over'), levels = $('meter');

let doc = null;          // { segs, rate, nch, name, info }
let sel = [0, 0];        // inizio e fine in campioni; uguali = solo cursore
let view = [0, 1];       // parte visibile
let clip = null;         // { segs, rate, nch }
let undo = [], redo = [];
let ctx = null, nodes = [], playing = null, looping = false;
let paused = null;       // { a, b, pos } dopo pausa
let recording = null;    // registrazione in corso
let input = null;        // ingresso aperto: monitor o registrazione
let chan = -1;           // canale su cui si lavora: -1 entrambi, 0 sinistro, 1 destro
let dirty = false;       // modifiche non ancora esportate
let takes = 0;
let preferred = ['keep', 'keep', 'keep']; // formato, qualità e frequenza proposti in Esporta

// Griglia musicale: offset è il campione dove comincia la battuta 1.
const grid = { on: false, bpm: 120, beats: 4, unit: 4, offset: 0, snap: '0' };
const quarter = (rate = doc.rate) => (60 / grid.bpm) * rate;
const beatLen = (rate) => (quarter(rate) * 4) / grid.unit;
const gridLen = (v) => (v === 'bar' ? beatLen() * grid.beats : quarter() * Number(v));
function snapped(n) {
  if (!grid.on || !Number(grid.snap) && grid.snap !== 'bar') return n;
  const g = gridLen(grid.snap);
  return Math.max(0, Math.min(total(), Math.round(grid.offset + Math.round((n - grid.offset) / g) * g)));
}
function musical(n, rate) { // battuta.movimento.tick (480 per movimento)
  const t = Math.floor(((n - grid.offset) / beatLen(rate)) * 480 + 1e-6), beat = Math.floor(t / 480), bar = Math.floor(beat / grid.beats);
  const two = (v, k) => String(v).padStart(k, '0');
  return `${bar < 0 ? String(bar + 1).padStart(3, ' ') : two(bar + 1, 3)}.${two(beat - bar * grid.beats + 1, 2)}.${two(t - beat * 480, 3)}`;
}

// File aperti. Quello in uso sta nelle variabili qui sopra; gli altri in tabs,
// con l'audio solo nell'archivio finché non si torna da loro.
let tabs = [], tab = null;
const others = () => tabs.filter((t) => t !== tab || !doc);

const total = () => (doc ? lengthOf(doc.segs) : 0);
const say = (t = '') => { $('msg').textContent = t; };
const hasSel = () => sel[1] > sel[0];

function time(n) {
  const s = n / doc.rate, m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(3).padStart(6, '0')}`;
}

// ---------- disegno ----------

function fit(cv, fine = 1) {
  const r = cv.getBoundingClientRect(), d = (devicePixelRatio || 1) * fine;
  const w = Math.round(r.width * d), h = Math.round(r.height * d);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  const g = cv.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, w, h);
  return [g, w, h, d];
}

// Picchi azzurri che sfumano verso le punte; dentro, il livello medio passa
// gradualmente da verde (bordo) a giallo, arancio e rosa al centro.
function blend(stops, steps) {
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  return Array.from({ length: steps }, (_, k) => {
    const part = 1 - k / steps;
    let i = 0;
    while (i < stops.length - 2 && part < stops[i + 1][0]) i++;
    const [p0, c0] = stops[i], [p1, c1] = stops[i + 1];
    const t = Math.max(0, Math.min(1, (p0 - part) / (p0 - p1))), a = rgb(c0), b = rgb(c1);
    return [part, `rgb(${a.map((v, j) => Math.round(v + (b[j] - v) * t))})`];
  });
}
const WAVE = {
  peak: '#3db4e6',
  edge: [[1, 0.35], [0.9, 0.55], [0.8, 1]], // altezza e opacità delle punte
  body: [],
};
const PALETTES = { // picchi, poi dal bordo al centro
  arcobaleno: ['#3db4e6', '#43c4c4', '#5ccf9a', '#cfd27c', '#dea36f', '#cf6f7e'],
  verde: ['#2f8f5b', '#38a868', '#4cc07a', '#74d68f', '#a3e8a8', '#d2f7c9'],
  blu: ['#2f63b8', '#3a78d6', '#4d91ec', '#74adf5', '#a2cafa', '#d3e6ff'],
  ambra: ['#a8671f', '#c27c2a', '#dd9638', '#eeb258', '#f7cd86', '#ffe9c2'],
  grigio: ['#5d6675', '#727c8c', '#8a94a4', '#a5aebb', '#c1c8d2', '#e2e6ec'],
};

// Preferenze, ricordate sul dispositivo.
const prefs = { input: '', inputName: '', wave: 'arcobaleno', lcd: 'acqua', ground: 'grigio', names: true, clock: 'time', newCh: 2, newRate: 48000, newBits: '24', newFrom: 'mix' };
try { Object.assign(prefs, JSON.parse(localStorage.getItem('impostazioni'))); } catch {}
const GROUNDS = {
  grigio: { bg: '#475164', mid: '#6b768a', cursor: '#ffffff', play: '#ffcc4d', soft: '#bcc4d1', sel: 'rgba(125,180,255,.32)', dim: 'rgba(20,24,31,.6)', bar: '255,255,255' },
  chiaro: { bg: '#d9dee6', mid: '#aab2bf', cursor: '#10141b', play: '#d9480f', soft: '#4b5464', sel: 'rgba(40,110,235,.26)', dim: 'rgba(80,88,102,.6)', bar: '0,0,0' },
  scuro: { bg: '#111318', mid: '#343a44', cursor: '#e8eaee', play: '#ffcc4d', soft: '#8d95a3', sel: 'rgba(90,150,255,.28)', dim: 'rgba(0,0,0,.55)', bar: '255,255,255' },
};
GROUNDS.nero = { ...GROUNDS.scuro, bg: '#000000' };
const ground = () => GROUNDS[prefs.ground] ?? GROUNDS.grigio;
function applyPrefs() {
  const [peak, ...body] = PALETTES[prefs.wave] ?? PALETTES.arcobaleno;
  WAVE.peak = peak;
  WAVE.body = blend([1, 0.8, 0.55, 0.35, 0.1].map((p, i) => [p, body[i]]), 12);
  document.documentElement.style.setProperty('--wave', ground().bg);
  document.documentElement.style.setProperty('--soft', ground().soft);
  document.documentElement.style.setProperty('--format', (LCD[prefs.lcd] ?? LCD.acqua)[2]);
  document.body.classList.toggle('noNames', !prefs.names);
  document.body.classList.toggle('bars', prefs.clock === 'both');
}
function setPref(key, value) {
  prefs[key] = value;
  try { localStorage.setItem('impostazioni', JSON.stringify(prefs)); } catch {}
  applyPrefs();
  draw();
}
applyPrefs();

let vz = 1; // ingrandimento verticale
function drawWave(g, w, top, h, c, a, b, k = 1) {
  const mid = top + h / 2, amp = h / 2 - 2, per = (b - a) / w;
  g.fillStyle = ground().mid;
  g.fillRect(0, Math.round(mid), w, 1);
  g.fillStyle = WAVE.peak;
  if (per < 0.25) { // zoom al campione: ogni valore è un punto
    const x = (n) => ((n - a) / (b - a)) * w, r = Math.min(5, x(a + 1) / 5);
    g.strokeStyle = WAVE.peak;
    g.lineWidth = 1.5;
    for (let n = Math.floor(a); n < Math.min(total(), Math.ceil(b) + 1); n++) {
      const v = range(doc.segs, c, n, n + 1)[0], y = mid - Math.max(-1, Math.min(1, v * k)) * amp;
      g.beginPath(); g.moveTo(x(n), mid); g.lineTo(x(n), y); g.stroke();
      g.beginPath(); g.arc(x(n), y, r, 0, 7); g.fill();
    }
    return;
  }
  for (let x = 0; x < w; x++) {
    const from = Math.floor(a + x * per), to = Math.max(from + 1, Math.floor(a + (x + 1) * per));
    if (from >= total()) break;
    const [lo, hi] = range(doc.segs, c, from, to);
    paintColumn(g, x, mid, amp, lo * k, hi * k, rmsRange(doc.segs, c, from, to) * k);
    if (hi > 1 || lo < -1) { g.fillStyle = '#ff1744'; g.fillRect(x, top, 1, 6); }
  }
}

function paintColumn(g, x, mid, amp, lo, hi, level) {
    const y1 = mid - Math.max(-1, Math.min(1, hi)) * amp, y2 = mid - Math.max(-1, Math.min(1, lo)) * amp;
    g.fillStyle = WAVE.peak; // picchi: azzurro, più trasparente in punta
    for (const [part, alpha] of WAVE.edge) {
      g.globalAlpha = alpha;
      g.fillRect(x, mid - (mid - y1) * part, 1, Math.max(1, (y2 - y1) * part));
    }
    g.globalAlpha = 1;
    // dentro, il livello medio: verde, poi giallo, poi rosso al centro
    const rms = Math.min(1, level) * amp;
    for (const [part, color] of WAVE.body) {
      const top1 = Math.max(y1, mid - rms * part), bottom = Math.min(y2, mid + rms * part);
      if (bottom > top1) { g.fillStyle = color; g.fillRect(x, top1, 1, bottom - top1); }
    }
}

// Mentre si registra: riassunto ogni 256 campioni; sopra tutta la ripresa,
// al centro gli ultimi 10 secondi che scorrono.
let live = null; // { rate, frames, ch: [[min, max, rms, ...]], marks: [] }

function liveFeed(data) {
  data.forEach((x, c) => {
    for (let i = 0; i < x.length; i += 256) {
      let lo = 1e9, hi = -1e9, sum = 0;
      const stop = Math.min(x.length, i + 256);
      for (let k = i; k < stop; k++) {
        if (x[k] < lo) lo = x[k];
        if (x[k] > hi) hi = x[k];
        sum += x[k] * x[k];
      }
      live.ch[c].push(lo, hi, Math.sqrt(sum / (stop - i)));
    }
  });
  live.frames += data[0].length;
}

// disegna le voci [a, b) del riassunto lungo w pixel
function liveLane(g, list, w, top, h, a, b, zoom = 1) {
  const mid = top + h / 2, amp = h / 2 - 2, per = (b - a) / w, count = list.length / 3;
  g.fillStyle = ground().mid;
  g.fillRect(0, Math.round(mid), w, 1);
  for (let x = 0; x < w; x++) {
    const from = Math.floor(a + x * per), to = Math.min(count, Math.max(from + 1, Math.floor(a + (x + 1) * per)));
    if (from >= count) break;
    let lo = 1e9, hi = -1e9, sum = 0;
    for (let k = from; k < to; k++) {
      lo = Math.min(lo, list[3 * k]);
      hi = Math.max(hi, list[3 * k + 1]);
      sum += list[3 * k + 2] ** 2;
    }
    paintColumn(g, x, mid, amp, lo * zoom, hi * zoom, Math.sqrt(sum / (to - from)) * zoom);
  }
}

function drawLive(g, w, h, d, og, ow, oh) {
  const nch = live.ch.length, count = live.ch[0].length / 3;
  const span = (10 * live.rate) / 256, start = Math.max(0, count - span);
  live.ch.forEach((list, c) => liveLane(g, list, w, (h / nch) * c, h / nch, start, start + span, vz));
  for (const m of live.marks) flag(g, ((m.at / 256 - start) / span) * w, h, d, m.name);
  g.fillStyle = '#ff3b30';
  g.fillRect(Math.min(w - 2 * d, ((count - start) / span) * w), 0, 2 * d, h);
  if (count) liveLane(og, live.ch[0], ow, 0, oh, 0, count);
}

function flag(g, x, h, d, name) {
  g.fillStyle = '#ff9f1a';
  g.fillRect(x, 0, d, h);
  g.font = `bold ${11 * d}px system-ui`;
  g.textBaseline = 'middle';
  g.fillRect(x, 0, g.measureText(name).width + 10 * d, 18 * d);
  g.fillStyle = '#15171b';
  g.fillText(name, x + 5 * d, 9.5 * d);
}

const xOf = (n, w) => ((n - view[0]) / (view[1] - view[0])) * w;

function drawMeter() {
  const [g, w, h, d] = fit(levels);
  meter.draw(g, w, h, d);
}

// Bordo sinistro con la scala in dB della forma d'onda.
function drawRuler() {
  const [g, w, h, d] = fit($('ruler'));
  const nch = doc ? doc.nch : 2, lane = h / nch;
  g.textAlign = 'right';
  g.textBaseline = 'middle';
  for (let c = 0; c < nch; c++) {
    const mid = lane * c + lane / 2, amp = lane / 2 - 2;
    g.font = `${10 * d}px system-ui`;
    let last = amp + 99 * d;
    for (const v of vz === 1 ? [0, -3, -6, -12, -24] : [0, -3, -6, -9, -12, -18, -24, -30, -36, -42, -48]) {
      const far = 10 ** (v / 20) * amp * vz; // distanza dal centro
      if (vz > 1 && (far > amp || far < 13 * d || last - far < 15 * d)) continue;
      last = far;
      for (const sign of vz === 1 && (v === -24 || lane < 220 * d && v === -3) ? [] : [1, -1]) {
        const y = mid - sign * far;
        g.fillStyle = '#8d95a3';
        g.fillText(String(v), w - 9 * d, Math.max(lane * c + 7 * d, Math.min(lane * (c + 1) - 7 * d, y)));
        g.fillStyle = '#4a5262';
        g.fillRect(w - 6 * d, y, 6 * d, d);
      }
    }
    g.fillStyle = '#8d95a3';
    g.fillText('−∞', w - 9 * d, mid);
    if (c) { g.fillStyle = '#333a47'; g.fillRect(0, lane * c, w, d); }
    if (nch === 2) {
      g.fillStyle = chan < 0 || chan === c ? '#eef0f4' : '#555c6b';
      g.font = `bold ${14 * d}px system-ui`;
      g.textAlign = 'left';
      g.fillText('LR'[c], 4 * d, mid);
      g.textAlign = 'right';
    }
  }
}

// Righello del tempo sopra la forma d'onda: le divisioni seguono lo zoom.
function drawTimebar() {
  const [g, w, h, d] = fit($('timebar'));
  let rate, from, to;
  if (live) {
    rate = live.rate;
    from = Math.max(0, live.frames - 10 * rate); to = from + 10 * rate;
  } else if (total()) ({ rate } = doc, [from, to] = view);
  else return;
  if (grid.on && !live) return drawBars(g, w, h, d, true);
  const t0 = from / rate, span = (to - from) / rate, least = (span * 95 * d) / w;
  let step = [15, 30, 60, 120, 300, 600, 1800, 3600, 7200].find((s) => s >= least) ?? 14400, parts = step === 15 ? 3 : 6;
  if (least <= 10) {
    const ten = 10 ** Math.floor(Math.log10(least));
    const k = [1, 2, 5, 10].find((v) => v * ten >= least * 0.9999);
    step = k * ten; parts = k === 2 ? 4 : k === 5 ? 5 : 10;
  }
  const digits = Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)), tick = step / parts;
  g.font = `${11 * d}px system-ui`;
  g.textBaseline = 'middle';
  for (let i = Math.ceil(t0 / tick - 1e-6); i * tick <= t0 + span; i++) {
    const x = ((i * tick - t0) / span) * w, major = i % parts === 0;
    g.fillStyle = major ? '#8d95a3' : '#4a5262';
    g.fillRect(x, major ? h * 0.35 : h * 0.72, d, h);
    if (!major) continue;
    const s = Number((i * tick).toFixed(digits)), m = Math.floor(s / 60);
    g.fillStyle = '#c3cad6';
    g.fillText(`${m}:${(s - m * 60).toFixed(digits).padStart(digits ? digits + 3 : 2, '0')}`, x + 5 * d, h * 0.42);
  }
}

// Battute e movimenti: numeri sul righello, linee sottili sulla forma d'onda.
function drawBars(g, w, h, d, ruler) {
  const beat = beatLen(), px = (beat / (view[1] - view[0])) * w, bar = grid.beats;
  let step = 1; // in movimenti: si diradano quando sono troppo fitti
  if (px < 12 * d) for (step = bar; step * px < 12 * d; ) step *= 2;
  else if (ruler && px > 90 * d) step = 0.25;
  let labels = px > 60 * d ? 1 : bar;
  while (labels * px < 34 * d) labels *= 2;
  g.font = `${11 * d}px system-ui`;
  g.textBaseline = 'middle';
  for (let i = Math.ceil((view[0] - grid.offset) / beat / step - 1e-9); ; i++) {
    const k = i * step, x = ((grid.offset + k * beat - view[0]) / (view[1] - view[0])) * w;
    if (x > w) break;
    const first = k % bar === 0, whole = Number.isInteger(k);
    if (!ruler) { g.fillStyle = `rgba(${ground().bar},${first ? 0.3 : 0.13})`; g.fillRect(x, 0, d, h); continue; }
    g.fillStyle = first ? '#ffcc4d' : whole ? '#8d95a3' : '#4a5262';
    g.fillRect(x, first ? h * 0.3 : whole ? h * 0.55 : h * 0.75, d, h);
    if (k % labels) continue;
    const n = Math.floor(k / bar);
    g.fillStyle = first ? '#ffe2a0' : '#8d95a3';
    g.fillText(first ? String(n + 1) : `${n + 1}.${k - n * bar + 1}`, x + 4 * d, h * 0.42);
  }
}

function clock(seconds) {
  const ms = Math.floor(seconds * 1000 + 1e-6), two = (v) => String(v).padStart(2, '0');
  return `${two(Math.floor(ms / 3600000))}:${two(Math.floor(ms / 60000) % 60)}:${two(Math.floor(ms / 1000) % 60)}.${String(ms % 1000).padStart(3, '0')}`;
}

function drawClock() {
  const [g, w, h, d] = fit($('clock'), 2); // più fitto dello schermo: resta nitido anche ingrandendo la pagina
  const short = (n) => (doc && !input ? clock(n / doc.rate).slice(3) : '--:--.---');
  const source = input ? { rate: input.rate, nch: input.nch, info: '32 bit float' } : doc;
  const bits = source?.info.match(/^\d+/)?.[0];
  $('lRate').textContent = source ? `${String(source.rate / 1000).replace('.', ',')} kHz` : '';
  $('lBits').textContent = bits ? `${bits} bit${source.info.includes('float') ? ' float' : ''}` : '';
  $('lCh').textContent = source ? (source.nch === 1 ? 'MONO' : source.nch === 2 ? 'STEREO' : `${source.nch} CANALI`) : '';
  const rate = live ? live.rate : doc && !input ? doc.rate : 0;
  const now = live ? live.frames : rate ? position() : 0;
  const bars = prefs.clock !== 'time' && (rate ? musical(now, rate) : '001.01.000');
  drawDisplay(g, w, h, d, {
    color: prefs.lcd,
    time: prefs.clock === 'bars' ? bars : clock(rate ? now / rate : 0),
    bars: prefs.clock === 'both' && bars,
    length: live ? clock(live.frames / live.rate).slice(3) : short(total()),
    selection: short(sel[1] - sel[0]),
  });
}

// ---------- spettro ----------

let measured = null, measuring = 0, tail = null; // misura da fermi; ultimi campioni dell'ingresso

function drawSpectrum() {
  if ($('spec').hidden) return;
  const pick = (ch) => (chan >= 0 && !input ? [ch[chan]] : ch.slice(0, 2));
  if (playing) {
    const size = fftSize(doc.rate), end = Math.floor(position()) - playing.a, from = Math.max(0, end - size);
    if (end - from > 256) spectrum.set(powers(pick(render(doc.segs, doc.nch, playing.a + from, playing.a + end)), size), doc.rate, size, true);
    measured = null;
  } else if (!input) {
    const same = measured && doc && measured.segs === doc.segs && measured.a === sel[0] && measured.b === sel[1] && measured.chan === chan;
    if (!same) { clearTimeout(measuring); measuring = setTimeout(measure, 120); } // si aspetta che il dito si fermi
  }
  const [g, w, h, d] = fit($('spec'));
  spectrum.draw(g, w, h, d);
}

// Da fermi: media sulla selezione, oppure il punto attorno al cursore.
function measure() {
  if (playing || input || $('spec').hidden) return;
  if (!total()) { spectrum.reset(); return; }
  const size = fftSize(doc.rate), pick = (ch) => (chan >= 0 ? [ch[chan]] : ch.slice(0, 2));
  let [a, b] = sel;
  if (!hasSel()) { a = Math.max(0, Math.min(total() - size, a - size / 2)); b = Math.min(total(), a + size); }
  const count = Math.max(1, Math.min(40, Math.ceil((b - a) / (size / 2)))), last = Math.max(a, b - size);
  let sum = null;
  for (let i = 0; i < count; i++) {
    const from = Math.round(count > 1 ? a + ((last - a) * i) / (count - 1) : a);
    const p = powers(pick(render(doc.segs, doc.nch, from, Math.min(b, from + size))), size);
    if (sum) for (let k = 0; k < p.length; k++) sum[k] += p[k];
    else sum = p;
  }
  spectrum.set(sum.map((v) => v / count), doc.rate, size, false);
  measured = { segs: doc.segs, a: sel[0], b: sel[1], chan };
  drawSpectrum();
}

function listen(data, rate) { // spettro dell'ingresso
  if ($('spec').hidden) return;
  const size = fftSize(rate);
  if (!tail || tail.rate !== rate || tail.ch.length !== data.length) tail = { rate, at: 0, ch: data.map(() => new Float32Array(size)) };
  data.forEach((x, c) => {
    const n = Math.min(size, x.length);
    tail.ch[c].copyWithin(0, n);
    tail.ch[c].set(x.subarray(x.length - n), size - n);
  });
  if (performance.now() - tail.at < 40) return;
  tail.at = performance.now();
  measured = null;
  spectrum.set(powers(tail.ch.slice(0, 2), size), rate, size, true);
  drawSpectrum();
}

for (const type of ['pointerdown', 'pointermove']) $('spec').addEventListener(type, (e) => {
  if (type === 'pointermove' && !e.buttons) return;
  const r = $('spec').getBoundingClientRect();
  spectrum.touch = (e.clientX - r.left) / r.width;
  drawSpectrum();
});
for (const type of ['pointerup', 'pointercancel']) $('spec').addEventListener(type, () => { spectrum.touch = null; drawSpectrum(); });

// La forma d'onda si ridisegna solo quando cambia; altrimenti si copia l'immagine pronta.
const pictures = {};
function cached(name, g, w, h, a, b, paint) {
  let p = pictures[name];
  if (!p) p = pictures[name] = { cv: document.createElement('canvas') };
  const colors = prefs.wave + prefs.ground + (name === 'wave' ? vz : '');
  if (p.colors !== colors || p.segs !== doc.segs || p.a !== a || p.b !== b || p.cv.width !== w || p.cv.height !== h) {
    p.cv.width = w; p.cv.height = h; // cambiando misura si cancella anche
    paint(p.cv.getContext('2d'));
    Object.assign(p, { segs: doc.segs, a, b, colors });
  }
  if (w && h) g.drawImage(p.cv, 0, 0);
}

function draw() {
  drawRuler();
  drawMeter();
  drawTimebar();
  drawClock();
  if (!live) drawSpectrum();
  const [g, w, h, d] = fit(wave);
  const [og, ow, oh] = fit(over);
  if (live) return drawLive(g, w, h, d, og, ow, oh);
  if (!doc) return;
  cached('wave', g, w, h, view[0], view[1], (pg) => {
    for (let c = 0; c < doc.nch; c++) drawWave(pg, w, (h / doc.nch) * c, h / doc.nch, c, view[0], view[1], vz);
  });
  if (grid.on) drawBars(g, w, h, d, false);
  if (hasSel()) {
    g.fillStyle = ground().sel;
    g.fillRect(xOf(sel[0], w), chan === 1 ? h / 2 : 0, Math.max(1, xOf(sel[1], w) - xOf(sel[0], w)), chan < 0 ? h : h / 2);
  }
  if (doc.nch === 2) {
    if (chan >= 0) { g.fillStyle = ground().dim; g.fillRect(0, chan ? 0 : h / 2, w, h / 2); }
    g.fillStyle = ground().mid;
    g.fillRect(0, h / 2, w, d);
  }
  g.fillStyle = ground().cursor;
  if (!hasSel()) g.fillRect(xOf(sel[0], w), 0, d, h);
  if (playing || paused) { g.fillStyle = ground().play; g.fillRect(xOf(position(), w), 0, 2 * d, h); }

  for (const m of doc.marks) flag(g, xOf(m.at, w), h, d, m.name);

  const n = Math.max(1, total());
  cached('over', og, ow, oh, 0, n, (pg) => drawWave(pg, ow, 0, oh, 0, 0, n));
  og.fillStyle = '#ff9f1a';
  for (const m of doc.marks) og.fillRect((m.at / n) * ow, 0, 2 * d, oh);
  og.fillStyle = 'rgba(90,150,255,.35)';
  og.fillRect((sel[0] / n) * ow, 0, ((sel[1] - sel[0]) / n) * ow, oh);
  og.strokeStyle = ground().cursor;
  og.lineWidth = 2 * d;
  og.strokeRect((view[0] / n) * ow, d, ((view[1] - view[0]) / n) * ow, oh - 2 * d);
}

function refresh() {
  const need = { doc: !!doc && total() > 0, sel: hasSel(), clip: !!doc && !!clip, stereo: total() > 0 && doc.nch === 2, undo: !!undo.length, redo: !!redo.length };
  if (recording) for (const k in need) need[k] = false;
  for (const b of document.querySelectorAll('[data-need]')) b.disabled = !need[b.dataset.need];
  $('file').disabled = !!recording;
  $('open').classList.toggle('off', !!recording);
  $('play').disabled = !need.doc || !!playing || !!input;
  $('generate').disabled = !!input || opening;
  $('settings').disabled = !!recording || opening;
  $('mon').classList.toggle('on', !!input);
  $('mon').disabled = !!recording || opening;
  $('pause').disabled = !playing && !(recording && live);
  $('pause').classList.toggle('on', resting);
  $('rec').classList.toggle('wait', resting);
  stayAwake();
  $('stop').disabled = !playing && !paused && !input;
  $('rec').classList.toggle('on', !!recording);
  $('mark').disabled = !(live || (total() && !recording));
  $('mPrev').disabled = $('mNext').disabled = !!recording || !doc?.marks.length;
  $('fresh').disabled = !!recording || opening;
  $('zh').disabled = !need.doc;
  $('zv').disabled = !need.doc && !recording;
  showZoom();
  $('empty').style.display = doc || recording ? 'none' : '';
  $('chans').hidden = !doc || doc.nch !== 2;
  for (const b of $('chans').children) b.classList.toggle('on', Number(b.dataset.ch) === chan);
  $('bpm').disabled = !doc || !!recording;
  $('bpm').textContent = grid.on ? `♩ ${Number(grid.bpm.toFixed(2)).toString().replace('.', ',')}` : '♩ BPM';
  $('bpm').classList.toggle('on', grid.on);
  if (chan >= 0) $('tempo').disabled = true; // la durata deve restare uguale nei due canali
  if (chan >= 0) $('trim').disabled = true; // accorcerebbe anche l'altro canale
  $('convert').disabled = !doc || !!recording;
  $('pencil').disabled = !need.doc;
  $('pencil').classList.toggle('on', pencil);
  wave.classList.toggle('draw', pencil);
  drawTabs();
  if (doc) {
    for (const [id, n] of [['tStart', sel[0]], ['tEnd', sel[1]], ['tLen', sel[1] - sel[0]]]) $(id).textContent = `${time(n)} (${n})`;
    if (!playing) $('tPos').textContent = time(position());
  }
  draw();
}

// I nomi dei file aperti, sopra la forma d'onda. Si rifà solo quando cambia qualcosa.
let drawnTabs = null;
function drawTabs() {
  const list = tabs.map((t) => { const now = t === tab && doc; return { t, name: now ? doc.name : t.doc.name, dirty: now ? dirty : t.dirty }; });
  const key = JSON.stringify([list.map((x) => [x.name, x.dirty, x.t === tab]), !!recording]);
  if (key === drawnTabs) return;
  drawnTabs = key;
  $('info').classList.toggle('many', list.length > 1);
  if (!list.length) return void ($('info').textContent = 'Nessun file aperto');
  $('info').replaceChildren(...list.map(({ t, name, dirty }) => {
    const box = document.createElement('span'), go = document.createElement('button'), shut = document.createElement('button');
    box.className = `tab${t === tab ? ' now' : ''}${dirty ? ' dirty' : ''}`;
    go.textContent = name;
    go.title = dirty ? `${name}: modifiche non esportate` : name;
    shut.textContent = '×';
    shut.className = 'shut';
    shut.setAttribute('aria-label', `Chiudi ${name}`);
    go.disabled = shut.disabled = !!recording;
    go.addEventListener('click', () => activate(t));
    shut.addEventListener('click', () => shutTab(t));
    box.append(go, shut);
    return box;
  }));
  $('info').querySelector('.now')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// Levette: in orizzontale da tutto il file a 16 campioni, in verticale da 1 a 32 volte.
const LEAST = 16;
let sliding = false;
function showZoom() {
  const n = Math.max(LEAST + 1, total());
  $('zh').value = total() <= LEAST ? 0 : 1000 * Math.log(n / Math.max(LEAST, Math.min(n, view[1] - view[0]))) / Math.log(n / LEAST);
  $('zv').value = 200 * Math.log2(vz);
}
$('zh').addEventListener('input', () => {
  const n = total(), at = position();
  if (n <= LEAST) return;
  const len = n * (LEAST / n) ** ($('zh').value / 1000), old = view[1] - view[0];
  const mid = hasSel() ? (sel[0] + sel[1]) / 2 : at;
  // il cursore, se si vede, resta dov'è; altrimenti si ingrandisce al centro
  const c = mid >= view[0] && mid <= view[1] ? mid : (view[0] + view[1]) / 2, part = (c - view[0]) / old;
  sliding = true;
  setView(c - part * len, c + (1 - part) * len);
  sliding = false;
});
for (const id of ['zh', 'zv']) $(id).addEventListener('change', () => $(id).blur()); // le frecce tornano all'onda
$('zv').addEventListener('input', () => { vz = 2 ** ($('zv').value / 200); draw(); });

function setView(a, b) {
  const n = Math.max(1, total());
  const len = Math.min(n, Math.max(Math.min(16, n), b - a));
  a = Math.max(0, Math.min(n - len, a));
  view = [a, a + len];
  if (!sliding) showZoom();
  draw();
}
const zoom = (f) => {
  const c = hasSel() ? (sel[0] + sel[1]) / 2 : sel[0] >= view[0] && sel[0] <= view[1] ? sel[0] : (view[0] + view[1]) / 2;
  const len = (view[1] - view[0]) * f;
  setView(c - len / 2, c + len / 2);
};

// ---------- tocco ----------

const fingers = new Map();
let drag = null, pinch = null, tap = { t: 0, x: 0 };

// Doppio tocco: seleziona la parte fra due marker; se sta suonando, suona quella.
function pickPart(n) {
  const edges = [0, ...doc.marks.map((m) => m.at), total()];
  const wasPlaying = !!playing;
  stop();
  sel = [edges.findLast((v) => v <= n), edges.find((v) => v > n) ?? total()];
  if (wasPlaying) play();
  refresh();
}

const sampleAt = (x) => {
  const r = wave.getBoundingClientRect();
  return Math.round(Math.max(0, Math.min(total(), view[0] + ((x - r.left) / r.width) * (view[1] - view[0]))));
};

function startPinch() {
  const [a, b] = [...fingers.values()];
  pinch = { dist: Math.max(20, Math.abs(a - b)), mid: (a + b) / 2, view: [...view] };
}

// ---------- matita ----------

// Ridisegna i singoli campioni: un tratto è una modifica sola, da annullare in un colpo.
let pencil = false, stroke = null;
const canDraw = () => (view[1] - view[0]) / (wave.clientWidth * (devicePixelRatio || 1)) < 0.25; // si vedono i punti

function togglePencil() {
  pencil = !pencil;
  if (pencil) {
    stop();
    if (!canDraw()) { const at = hasSel() ? sel[0] : Math.min(sel[0], total() - 1); setView(at - 50, at + 50); }
    say('Matita: trascina sui punti per spostarli. Con due dita scorri e cambi lo zoom.');
  } else say();
  refresh();
}

function penPoint(e) {
  const r = wave.getBoundingClientRect(), lane = r.height / doc.nch;
  const c = stroke?.c ?? (chan >= 0 ? chan : Math.max(0, Math.min(doc.nch - 1, Math.floor((e.clientY - r.top) / lane))));
  const n = Math.round(view[0] + ((e.clientX - r.left) / r.width) * (view[1] - view[0]));
  const v = (lane * (c + 0.5) - (e.clientY - r.top)) / (lane / 2 - 2 / (devicePixelRatio || 1)) / vz;
  return { c, n, v: Math.max(-1, Math.min(1, v)) };
}

function beginStroke(e) {
  stop();
  if (!canDraw()) {
    const at = sampleAt(e.clientX);
    setView(at - 50, at + 50);
    return say('Ho ingrandito in quel punto: adesso trascina sui punti.');
  }
  const p = penPoint(e), from = Math.max(0, Math.floor(view[0])), to = Math.min(total(), Math.ceil(view[1]) + 1);
  stroke = { c: p.c, before: doc.segs, from, to, data: render(doc.segs, doc.nch, from, to), lo: Infinity, hi: -Infinity, last: null };
  moveStroke(e);
}

function moveStroke(e) {
  const s = stroke, events = e.getCoalescedEvents?.() ?? [];
  for (const one of events.length ? events : [e]) {
    const p = penPoint(one), n = Math.max(s.from, Math.min(s.to - 1, p.n)), last = s.last ?? { n, v: p.v }, step = Math.sign(n - last.n);
    // i campioni saltati fra un punto e l'altro stanno sulla linea che li unisce
    for (let k = last.n; ; k += step) {
      s.data[s.c][k - s.from] = k === n ? p.v : last.v + ((p.v - last.v) * (k - last.n)) / (n - last.n);
      s.lo = Math.min(s.lo, k); s.hi = Math.max(s.hi, k);
      if (k === n) break;
    }
    s.last = { n, v: p.v };
  }
  const { lo, hi, from, last } = s, db = Math.abs(last.v) > 1e-6 ? (20 * Math.log10(Math.abs(last.v))).toFixed(1).replace('.', ',') : '−∞';
  doc.segs = splice(s.before, lo, hi + 1, [{ buf: makeBuf(s.data.map((x) => x.slice(lo - from, hi + 1 - from))), start: 0, len: hi + 1 - lo }]);
  say(`Campione ${last.n}${doc.nch === 2 ? `, ${'LR'[s.c]}` : ''}: ${last.v.toFixed(4).replace('.', ',')} (${db} dB)`);
  draw();
}

function endStroke(keep) {
  if (!stroke) return;
  const segs = doc.segs, shown = [...view], text = $('msg').textContent;
  doc.segs = stroke.before;
  stroke = null;
  if (!keep) { say(); return draw(); }
  commit(segs, [...sel]);
  setView(...shown); // si resta dove si stava disegnando
  say(text);
}

wave.addEventListener('pointerdown', (e) => {
  if (!doc || recording || busy) return;
  const hit = !pencil && markAt(e);
  if (hit) return editMark(hit);
  wave.setPointerCapture(e.pointerId);
  fingers.set(e.pointerId, e.clientX);
  if (fingers.size === 2) { endStroke(false); if (drag) sel = drag.before; drag = null; startPinch(); refresh(); return; }
  if (fingers.size > 2) return;
  if (pencil && total()) return beginStroke(e);
  const s = snapped(sampleAt(e.clientX)), r = wave.getBoundingClientRect();
  const near = (n) => Math.abs(xOf(n, r.width) - (e.clientX - r.left)) < 22;
  // vicino a un bordo della selezione lo si sposta, altrimenti se ne crea una nuova
  const anchor = hasSel() && near(sel[0]) ? sel[1] : hasSel() && near(sel[1]) ? sel[0] : null;
  drag = { anchor: anchor ?? s, x: e.clientX, moved: anchor !== null, before: [...sel] };
  if (anchor === null) sel = [s, s];
  refresh();
});

wave.addEventListener('pointermove', (e) => {
  if (!fingers.has(e.pointerId)) return;
  fingers.set(e.pointerId, e.clientX);
  if (pinch && fingers.size >= 2) {
    const [a, b] = [...fingers.values()];
    const r = wave.getBoundingClientRect();
    const [v0, v1] = pinch.view;
    const len = (v1 - v0) * (pinch.dist / Math.max(20, Math.abs(a - b)));
    const anchor = v0 + ((pinch.mid - r.left) / r.width) * (v1 - v0);
    const start = anchor - (((a + b) / 2 - r.left) / r.width) * len;
    setView(start, start + len);
  } else if (stroke) moveStroke(e);
  else if (drag) {
    if (Math.abs(e.clientX - drag.x) > 6) drag.moved = true;
    if (!drag.moved) return;
    const s = snapped(sampleAt(e.clientX));
    sel = [Math.min(s, drag.anchor), Math.max(s, drag.anchor)];
    refresh();
  }
});

for (const type of ['pointerup', 'pointercancel']) {
  wave.addEventListener(type, (e) => {
    fingers.delete(e.pointerId);
    endStroke(type === 'pointerup');
    if (type === 'pointerup' && drag && !drag.moved) {
      const twice = e.timeStamp - tap.t < 400 && Math.abs(e.clientX - tap.x) < 30;
      tap = { t: twice ? 0 : e.timeStamp, x: e.clientX };
      if (twice && doc.marks.length) pickPart(sampleAt(e.clientX));
      else seek(sel[0]);
    }
    if (!fingers.size) { drag = null; pinch = null; }
  });
}

wave.addEventListener('wheel', (e) => {
  if (!doc) return;
  e.preventDefault();
  if (e.ctrlKey || Math.abs(e.deltaY) > Math.abs(e.deltaX)) zoom(e.deltaY > 0 ? 1.15 : 0.87);
  else { const d = (e.deltaX / wave.clientWidth) * (view[1] - view[0]); setView(view[0] + d, view[1] + d); }
}, { passive: false });

function scrub(e) {
  if (!doc || !e.buttons) return;
  const r = over.getBoundingClientRect(), len = view[1] - view[0];
  const c = ((e.clientX - r.left) / r.width) * total();
  setView(c - len / 2, c + len / 2);
}
over.addEventListener('pointerdown', (e) => { over.setPointerCapture(e.pointerId); scrub(e); });
over.addEventListener('pointermove', scrub);

// ---------- ascolto ----------

function context(rate) {
  // un contesto interrotto dal sistema non riparte in modo affidabile: se ne crea uno nuovo
  if (ctx && ctx.wanted === rate && ctx.state === 'running') return ctx;
  ctx?.close();
  try { ctx = new AudioContext({ sampleRate: rate }); }
  catch { ctx = new AudioContext(); }
  ctx.wanted = rate;
  const made = ctx;
  let ran = false;
  made.onstatechange = () => {
    if (made.state === 'running') ran = true;
    else if (ran && made === ctx && playing) pause(); // telefonata, altra app, ecc.
  };
  return ctx;
}

function position() {
  if (paused) return paused.pos;
  if (!playing) return sel[0];
  const len = playing.b - playing.a;
  const p = playing.offset + Math.max(0, (ctx.currentTime - playing.t0) * doc.rate);
  return playing.a + (playing.loop ? p % len : Math.min(p, len));
}

function halt() { // ferma il suono senza toccare lo stato dei tasti
  if (!playing) return;
  clearInterval(playing.timer);
  playing = null;
  for (const n of nodes) { n.onended = null; n.stop(); n.disconnect(); }
  nodes = [];
}

function stop() {
  if (!playing && !paused) return;
  halt();
  paused = null;
  spectrum.reset();
  measured = null;
  meter.rest();
  refresh();
}

// Mette in coda l'audio dei prossimi secondi, un pezzo alla volta: così un file
// lungo non viene mai copiato per intero. I pezzi si attaccano al campione.
function feed() {
  const p = playing, rate = doc.rate, len = p.b - p.a;
  while (playing === p && (p.loop || p.queued < len) && p.t0 + (p.queued - p.offset) / rate < ctx.currentTime + 3) {
    const n = Math.min(rate, p.loop ? rate : len - p.queued);
    const buf = ctx.createBuffer(doc.nch, n, rate);
    for (let done = 0; done < n;) {
      const from = (p.queued + done) % len, part = Math.min(n - done, len - from);
      let at = done;
      for (const s of slice(doc.segs, p.a + from, p.a + from + part)) {
        for (let c = 0; c < doc.nch; c++) if (chan < 0 || c === chan) buf.copyToChannel(s.buf.ch[c].subarray(s.start, s.start + s.len), c, at);
        at += s.len;
      }
      done += part;
    }
    const node = ctx.createBufferSource();
    node.buffer = buf;
    node.connect(ctx.destination);
    node.start(p.t0 + (p.queued - p.offset) / rate);
    p.queued += n;
    const last = !p.loop && p.queued >= len;
    node.onended = () => { nodes = nodes.filter((x) => x !== node); if (last) stop(); };
    nodes.push(node);
  }
}

// Un tocco sulla forma d'onda: se sta suonando, prosegue da quel punto.
function seek(pos) {
  if (playing && pos < total()) {
    halt();
    paused = { a: 0, b: total(), pos };
    play();
  } else if (paused) {
    paused = null;
    refresh();
  }
}

function pause() {
  if (recording) return restRecording();
  if (!playing) return;
  const p = { a: playing.a, b: playing.b, pos: Math.floor(position()) };
  halt();
  paused = p;
  meter.rest();
  refresh();
}

function play() {
  if (playing || recording || input || !total()) return;
  let a, b, pos;
  if (paused) ({ a, b, pos } = paused);
  else {
    a = sel[0] >= total() ? 0 : sel[0];
    b = hasSel() ? sel[1] : total();
    pos = a;
    meter.reset(doc.nch);
  }
  paused = null;
  if (navigator.audioSession) navigator.audioSession.type = 'playback';
  const ac = context(doc.rate);
  ac.resume();
  // si parte su un campione esatto, con un attimo di margine
  const t0 = Math.ceil((ac.currentTime + 0.02) * ac.sampleRate) / ac.sampleRate;
  playing = { a, b, offset: pos - a, queued: pos - a, t0, loop: looping, timer: setInterval(() => feed(), 250) };
  feed();
  say(ac.sampleRate !== doc.rate ? `Ascolto convertito a ${ac.sampleRate} Hz dal dispositivo; il file resta a ${doc.rate} Hz.` : '');
  let last = pos - a;
  const current = playing;
  const tick = () => {
    if (playing !== current) return;
    const now = Math.floor(position()) - a;
    if (now !== last) {
      // i campioni passati dall'ultimo disegno, anche a cavallo del ciclo
      const from = now > last ? last : 0;
      const heard = render(doc.segs, doc.nch, a + Math.max(from, now - doc.rate), a + now);
      if (chan >= 0) heard[1 - chan].fill(0);
      meter.feed(heard, doc.rate);
      last = now;
    }
    $('tPos').textContent = time(position());
    draw();
    requestAnimationFrame(tick);
  };
  refresh();
  tick();
}

// Uscendo dall'app si mette in pausa e si libera l'audio; la registrazione viene conservata.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'hidden') return;
  hush();
  if (!recording) note();
  if (playing) pause();
  if (recording) finishRecording();
  else if (input) monitor();
  ctx?.close();
  ctx = null;
});

// ---------- registrazione ----------

let opening = false, frames = 0;
let resting = false; // registrazione in pausa

function restRecording() {
  if (!live || recording !== input) return;
  resting = !resting;
  recording.hold(resting);
  say(resting ? `Registrazione in pausa a ${clock(live.frames / live.rate).slice(3)}. Tocca pausa o rec per proseguire, stop per finire.` : '● Registro. Tocca stop per finire.');
  refresh();
}

// Lo schermo non si spegne da solo mentre si ascolta, si registra o si calcola:
// se si spegnesse, iPadOS fermerebbe tutto.
let awake = null, asking = false, warned = false;
async function stayAwake() {
  const want = document.visibilityState === 'visible' && !!(playing || input || opening || recording || $('wdlg').open);
  if (!want) { awake?.release().catch(() => {}); awake = null; return; }
  if (awake || asking || !navigator.wakeLock) return;
  asking = true;
  try {
    const lock = awake = await navigator.wakeLock.request('screen');
    lock.addEventListener('release', () => { if (awake === lock) { awake = null; setTimeout(stayAwake, 1000); } });
  } catch (e) {
    console.warn('schermo', e);
    if (recording && !warned) { warned = true; say("● Registro. Attenzione: l'iPad non mi lascia tenere acceso lo schermo, toccalo ogni tanto."); }
  }
  asking = false;
  if (awake && !(playing || input || opening || recording || $('wdlg').open)) stayAwake();
}
setInterval(stayAwake, 5000); // riprova, se l'iPad ha detto di no

// A 192 kHz arrivano cento pacchetti al secondo: si ridisegna al massimo venticinque volte.
let soon = 0;
function drawSoon() {
  soon ||= setTimeout(() => { soon = 0; if (live) draw(); drawMeter(); }, 40);
}

// Apre l'ingresso e muove i livelli, senza ancora registrare.
async function openInput(rate = doc?.rate) {
  if (input || opening) return input;
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) { say('Qui il microfono non è disponibile: apri il sito in Safari o Chrome.'); return null; }
  stop();
  opening = true;
  say('Chiedo il permesso per il microfono…');
  refresh();
  try {
    meter.reset();
    const onData = (data, rate, capturing) => {
      meter.feed(data, rate);
      if (capturing) {
        if (live) { liveFeed(toChannels(data, live.ch.length)); drawSoon(); }
        frames += data[0].length;
        $('tPos').textContent = `${Math.floor(frames / rate / 60)}:${((frames / rate) % 60).toFixed(1).padStart(4, '0')}`;
      }
      if (!live) drawSoon();
      listen(data, rate);
      inputLevel(data);
    };
    const id = await chosenInput();
    try { input = await startRecorder(onData, rate, id); }
    catch (e) {
      if (!id || e.name === 'NotAllowedError') throw e;
      input = await startRecorder(onData, rate); // scheda staccata: si usa l'ingresso dell'iPad
    }
  } catch (e) {
    console.error(e);
    say(e.name === 'NotAllowedError' ? 'Permesso per il microfono negato.' : `Non riesco ad aprire l'ingresso: ${e.message || e.name}`);
  }
  opening = false;
  refresh();
  return input;
}

// ---------- impostazioni ----------

async function inputs() {
  try { return (await navigator.mediaDevices.enumerateDevices()).filter((x) => x.kind === 'audioinput' && x.label && !['default', 'communications'].includes(x.deviceId)); }
  catch { return []; }
}
// L'identificativo può cambiare da una volta all'altra: allora vale il nome.
async function chosenInput() {
  if (!prefs.inputName) return undefined;
  const list = await inputs();
  return (list.find((x) => x.deviceId === prefs.input) ?? list.find((x) => x.label === prefs.inputName))?.deviceId ?? (list.length ? undefined : prefs.input);
}

let levelAt = 0, levelPeak = 0;
function inputLevel(data) {
  if (!$('cfgDlg').open) return;
  for (const x of data) for (const v of x) levelPeak = Math.max(levelPeak, Math.abs(v));
  if (performance.now() - levelAt < 60) return;
  levelAt = performance.now();
  $('cfgLevel').value = Math.max(0, 1 + (20 * Math.log10(levelPeak || 1e-9)) / 60);
  levelPeak = 0;
}

async function listInputs() {
  const list = await inputs();
  const id = await chosenInput();
  $('cfgInput').replaceChildren(new Option("Automatico (decide l'iPad)", ''), ...list.map((x) => new Option(x.label, x.deviceId)));
  if (prefs.inputName && !id) $('cfgInput').append(new Option(`${prefs.inputName} (non collegata)`, 'gone'));
  $('cfgInput').value = prefs.inputName ? id ?? 'gone' : '';
  if (!$('cfgInput').value && prefs.inputName) { $('cfgInput').append(new Option(prefs.inputName, prefs.input)); $('cfgInput').value = prefs.input; }
  $('cfgTry').textContent = input ? 'Chiudi la prova' : 'Prova ingresso';
  $('cfgNote').textContent = input ? `In uso: ${inputInfo(input)}.` : list.length ? 'Tocca Prova ingresso e controlla che la barra si muova.' : 'Tocca Prova ingresso: la prima volta serve il permesso, poi qui compaiono la scheda e i microfoni.';
  $('cfgLevel').value = 0;
}

let trying = false; // ingresso aperto solo per la prova
async function tryInput() {
  if (opening) return;
  if (input) { trying = false; await closeInput(); }
  else {
    trying = true;
    if (!await openInput()) { trying = false; await listInputs(); $('cfgNote').textContent = $('msg').textContent; return; }
    say();
  }
  refresh();
  await listInputs();
}

function settings() {
  trying = false;
  $('cfgWave').value = prefs.wave;
  $('cfgLcd').value = prefs.lcd;
  $('cfgBack').value = prefs.ground;
  $('cfgNames').checked = prefs.names;
  $('cfgClock').value = prefs.clock;
  $('cfgBpm').value = tidy(grid.bpm);
  $('cfgSign').innerHTML = $('bSign').innerHTML;
  $('cfgSign').value = `${grid.beats}/${grid.unit}`;
  $('cfgBars').hidden = prefs.clock === 'time';
  $('cfgDlg').showModal();
  listInputs();
}
$('cfgInput').addEventListener('change', async () => {
  const o = $('cfgInput').selectedOptions[0];
  if (o.value === 'gone') return;
  prefs.inputName = o.value ? o.textContent : '';
  setPref('input', o.value);
  if (input) { await closeInput(); await openInput(); say(); refresh(); } // si passa subito al nuovo
  await listInputs();
  if (input && o.value && input.label && input.label !== prefs.inputName) $('cfgNote').textContent = `L'iPad continua a usare «${input.label}». Prova a scegliere l'ingresso dal Centro di Controllo dell'iPad.`;
});
$('cfgTry').addEventListener('click', tryInput);
navigator.mediaDevices?.addEventListener?.('devicechange', () => { if ($('cfgDlg').open && !opening) listInputs(); });
$('cfgDlg').addEventListener('close', async () => {
  if (trying && input && !recording) { await closeInput(); say(); }
  trying = false;
  refresh();
});
for (const [id, key] of [['cfgWave', 'wave'], ['cfgLcd', 'lcd'], ['cfgBack', 'ground']]) $(id).addEventListener('change', () => setPref(key, $(id).value));
$('cfgNames').addEventListener('change', () => setPref('names', $('cfgNames').checked));
$('cfgClock').addEventListener('change', () => { setPref('clock', $('cfgClock').value); $('cfgBars').hidden = prefs.clock === 'time'; });
$('cfgBpm').addEventListener('change', () => {
  const bpm = number('cfgBpm');
  if (bpm >= 20 && bpm <= 400) grid.bpm = bpm; else $('cfgBpm').value = tidy(grid.bpm);
  refresh();
});
$('cfgSign').addEventListener('change', () => { [grid.beats, grid.unit] = $('cfgSign').value.split('/').map(Number); refresh(); });

function inputInfo(r) {
  const device = !r.deviceRate ? 'il browser non dice la frequenza della scheda'
    : r.deviceRate === r.rate ? 'uguale alla scheda' : `la scheda lavora a ${r.deviceRate} Hz: l'audio viene convertito`;
  return `${r.label ? `${r.label}, ` : ''}${r.rate} Hz (${device}), ${r.sourceNch === 1 ? 'mono' : 'stereo'}`;
}

async function closeInput() {
  const r = input;
  input = null;
  const ch = await r.stop();
  meter.reset(doc?.nch ?? 2);
  return ch;
}

async function monitor() {
  if (recording) return;
  if (input) { await closeInput(); say(); }
  else if (await openInput()) say(`Monitor ingresso: ${inputInfo(input)}. Tocca rec per registrare.`);
  refresh();
}

// Con un file aperto la registrazione prosegue lì, dal cursore: { at, chan }.
let punch = null;

// Adatta l'ingresso ai canali del file.
function toChannels(data, nch) {
  if (data.length === nch) return data;
  if (nch === 1) return [doc?.from === '1' ? data[0] : doc?.from === '2' ? data[1] : data[0].map((v, i) => (v + data[1][i]) / 2)];
  return Array.from({ length: nch }, (_, c) => data[c] ?? data[0]);
}

// Riassunto di ciò che nel file viene prima, per vederlo scorrere insieme alla ripresa.
function liveBefore(at) {
  const out = Array.from({ length: doc.nch }, () => []);
  const from = Math.max(0, at - 3600 * doc.rate); // oltre un'ora non serve
  for (let i = from; i < at; i += 1 << 20) {
    render(doc.segs, doc.nch, i, Math.min(at, i + (1 << 20))).forEach((x, c) => {
      for (let k = 0; k < x.length; k += 256) {
        let lo = 1e9, hi = -1e9, sum = 0;
        const stop = Math.min(x.length, k + 256);
        for (let j = k; j < stop; j++) { lo = Math.min(lo, x[j]); hi = Math.max(hi, x[j]); sum += x[j] * x[j]; }
        out[c].push(lo, hi, Math.sqrt(sum / (stop - k)));
      }
    });
  }
  return out;
}

async function record() {
  if (resting) return restRecording();
  if (recording) return finishRecording();
  if (opening || busy) return;
  if (!doc) return askNew(true); // prima si sceglie com'è fatto il file
  const at = Math.min(total(), Math.floor(position()));
  stop();
  if (input && input.rate !== doc.rate) await closeInput();
  const r = await openInput();
  if (!r) return;
  if (r.rate !== doc.rate) {
    await closeInput();
    say(`L'ingresso non può lavorare a ${doc.rate} Hz come questo file.`);
    return refresh();
  }
  punch = { at, chan };
  live = { rate: r.rate, frames: at, ch: liveBefore(at), marks: [] };
  recording = r;
  warned = false;
  frames = at;
  meter.reset(r.nch);
  r.start();
  refresh();
  say(`● Registro${at ? ` da ${time(at)}` : ''}: ${inputInfo(r)}. Tocca stop per finire.`);
}

async function finishRecording() {
  if (!input || recording !== input) return;
  const r = input;
  recording = {};
  resting = false;
  const ch = await closeInput();
  const marks = live?.marks ?? [], p = punch, n = ch[0].length;
  live = null;
  punch = null;
  recording = null;
  if (n) {
    // come un nastro: dal cursore in poi la ripresa prende il posto di ciò che c'era
    const end = Math.min(total(), p.at + n);
    let data = toChannels(ch, doc.nch);
    if (p.chan >= 0) {
      const mine = data[p.chan];
      data = render(doc.segs, doc.nch, p.at, end).map((x) => { const y = new Float32Array(n); y.set(x); return y; });
      data[p.chan] = mine;
    }
    commit(splice(doc.segs, p.at, end, [{ buf: makeBuf(data), start: 0, len: n }]), [p.at + n, p.at + n],
      [...doc.marks, ...marks.map((m, i) => ({ at: Math.min(m.at, p.at + n), name: `M${doc.marks.length + i + 1}` }))].sort((x, y) => x.at - y.at));
    say(`Registrato da ${time(p.at)} a ${time(p.at + n)}. Rec prosegue da qui; Annulla rimette com'era.`);
  } else say('Non è arrivato nessun audio.');
  refresh();
}

// File nuovo, vuoto: si sceglie com'è fatto, poi ci si registra o ci si incolla.
function askNew(thenRecord) {
  dialog('newDlg', () => {
    $('newTitle').textContent = thenRecord ? 'Nuova registrazione' : 'File nuovo';
    $('newOk').textContent = thenRecord ? 'Registra' : 'Crea';
    $('newCh').value = String(prefs.newCh);
    $('newRate').value = String(prefs.newRate);
    $('newBits').value = prefs.newBits;
    $('newFrom').value = prefs.newFrom;
    $('newFromRow').hidden = $('newCh').value !== '1';
  }, () => {
    stop();
    for (const [key, v] of [['newCh', Number($('newCh').value)], ['newRate', Number($('newRate').value)], ['newBits', $('newBits').value], ['newFrom', $('newFrom').value]]) setPref(key, v);
    adopt({ segs: [], rate: prefs.newRate, nch: prefs.newCh, name: `registrazione-${++takes}.wav`, info: BITS[prefs.newBits], type: 'wav', depth: prefs.newBits, from: prefs.newFrom });
    say('File nuovo: tocca il tasto rosso per registrare, oppure Incolla.');
    refresh();
    if (thenRecord) record();
  });
}
$('newCh').addEventListener('change', () => { $('newFromRow').hidden = $('newCh').value !== '1'; });

// ---------- file ----------

const BITS = { 16: '16 bit', 24: '24 bit', '32f': '32 bit float' };

// Mette da parte il file in uso, così com'è.
function stash() {
  if (tab && doc) Object.assign(tab, { doc, sel, view, undo, redo, dirty, chan, preferred, vz, grid: { ...grid } });
}
// Riprende un file messo da parte: il suo audio deve essere già in memoria.
function wear(t) {
  tab = t;
  ({ doc, sel, view, undo, redo, dirty, chan, preferred, vz } = t);
  Object.assign(grid, t.grid);
  paused = null;
  measured = null;
  spectrum.reset();
  meter.reset(doc.nch);
}

// Un file in più, che diventa quello in uso. I file nuovi rimasti vuoti si tolgono.
function adopt(d) {
  stash();
  tabs = tabs.filter((t) => t.doc.segs.length || t.undo.length || t.redo.length);
  const t = { doc: { marks: [], ...d }, sel: [0, 0], view: [0, Math.max(1, lengthOf(d.segs))], undo: [], redo: [], dirty: false, chan: -1, preferred: ['keep', 'keep', 'keep'], vz: 1, grid: { ...grid, offset: 0 } };
  tabs.push(t);
  wear(t);
  remember();
}

function load(audio, name, info, type = 'wav', depth = '32f') {
  adopt({ segs: [{ buf: makeBuf(audio.ch), start: 0, len: audio.ch[0].length }], rate: audio.rate, nch: audio.ch.length, name, info, type, depth });
}

// Lascia il file in uso e libera la sua memoria, se è già tutto nell'archivio.
async function away() {
  if (!tab || !doc) return;
  stop();
  endStroke(false);
  note();
  if (heavy()) await settle();
  stash();
  const { segs } = doc;
  doc = null;
  if (store.ok) for (const b of blocksOf(segs)) if (b.saved) b.ch = null;
}

async function activate(t) {
  if (busy || recording || opening || (t === tab && doc) || !tabs.includes(t)) return;
  const before = doc ? tab : null;
  await away();
  try {
    if (missing(t.doc.segs)) await fetchBlocks(t.doc.segs);
    wear(t);
    say();
  } catch (e) {
    console.error(e);
    if (before) { try { if (missing(before.doc.segs)) await fetchBlocks(before.doc.segs); wear(before); } catch (e2) { console.error(e2); } }
    say(`Non riesco a rileggere ${t.doc.name}.`);
  }
  refresh();
  remember();
}

async function shutTab(t) {
  if (busy || recording || opening) return;
  const mine = t === tab && doc;
  if ((mine ? dirty : t.dirty) && !confirm(`Chiudo «${mine ? doc.name : t.doc.name}»? Le modifiche non esportate andranno perse.`)) return;
  const i = tabs.indexOf(t);
  if (mine) {
    stop();
    doc = null; tab = null; sel = [0, 0]; view = [0, 1]; undo = []; redo = []; dirty = false; chan = -1; vz = 1; pencil = false;
    for (const id of ['tStart', 'tEnd', 'tLen', 'tPos']) $(id).textContent = '–';
    meter.reset();
    spectrum.reset();
    say();
  }
  tabs.splice(i, 1);
  if (mine && tabs.length) return activate(tabs[Math.min(i, tabs.length - 1)]);
  refresh();
  remember();
}

// Memoria che servirà per un file aperto, circa: FLAC dalla sua intestazione, gli altri dal peso.
function floatSize(u8) {
  if (String.fromCharCode(...u8.subarray(0, 4)) !== 'fLaC') return u8.length * 1.33;
  const total = (u8[21] & 15) * 2 ** 32 + u8[22] * 2 ** 24 + (u8[23] << 16) + (u8[24] << 8) + u8[25];
  return total * (((u8[20] >> 1) & 7) + 1) * 4;
}

async function open(file) {
  if (busy) return;
  const before = tab;
  await away();
  busy = true;
  say('Apertura in corso…');
  await new Promise((r) => setTimeout(r, 30));
  let problem = '', done = false;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const size = floatSize(bytes) + (store.ok ? 0 : historyBlocks().reduce((n, b) => n + (b.ch ? weight(b) : 0), 0));
    if (size <= 1.2e9 || confirm(`Questo file occuperà circa ${(size / 1e9).toFixed(1).replace('.', ',')} GB di memoria: l'iPad potrebbe chiudere l'app. Meglio dividerlo in parti più corte. Lo apro lo stesso?`)) {
      let audio = decodeFile(bytes), info;
      if (audio) info = `${audio.bits} bit${audio.float ? ' float' : ''}`;
      else {
        const rate = sniffRate(bytes) || 48000;
        const ac = new OfflineAudioContext(1, 1, rate);
        const b = await ac.decodeAudioData(bytes.buffer.slice(0));
        audio = { rate: b.sampleRate, ch: Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c).slice()) };
        info = 'da formato compresso';
      }
      if (!audio.ch[0].length) throw new Error('Il file non contiene audio');
      // il formato originale: null dove non si può riscrivere uguale
      const type = /\.aiff?$|\.aifc$/i.test(file.name) ? 'aif' : /\.flac$/i.test(file.name) ? 'flac' : /\.mp3$/i.test(file.name) ? 'mp3' : /\.wave?$/i.test(file.name) || audio.bits ? 'wav' : null;
      const depth = !audio.bits ? null : audio.float || audio.bits === 32 ? (type === 'flac' ? null : '32f') : audio.bits === 16 ? '16' : audio.bits === 24 ? '24' : null;
      load(audio, file.name, info, type, depth);
      doc.marks = readWavMarks(bytes).filter((m) => m.at <= total());
      done = true;
    }
  } catch (e) {
    console.error(e);
    problem = `Non riesco ad aprire ${file.name}: ${e.message || 'formato non riconosciuto'}`;
  }
  busy = false;
  if (!done && before) await activate(before);
  say(problem);
  refresh();
  return problem;
}

async function openAll(files) {
  const problems = [];
  for (const f of files) { const p = await open(f); if (p) problems.push(p); }
  if (problems.length) say(problems.join(' '));
}

const QUALITY = {
  wav: [['32f', '32 bit float'], ['24', '24 bit'], ['16', '16 bit']],
  aif: [['32f', '32 bit float'], ['24', '24 bit'], ['16', '16 bit']],
  flac: [['24', '24 bit'], ['16', '16 bit']],
  mp3: [['320', '320 kbit/s'], ['256', '256 kbit/s'], ['192', '192 kbit/s'], ['128', '128 kbit/s']],
};
const mp3Rate = (r) => ([32000, 44100, 48000].includes(r) ? r : r % 11025 === 0 ? 44100 : 48000);

const khz = (r) => `${String(r / 1000).replace('.', ',')} kHz`;
const RATES = [44100, 48000, 88200, 96000, 176400, 192000];
const TYPES = { wav: 'WAV', aif: 'AIF', flac: 'FLAC', mp3: 'MP3' };

// Riempie formato, frequenza e qualità (finestre Esporta e Converti). «keep» = come l'originale,
// proposto solo dove si può davvero mantenere.
function fillFormat(p, [type, depth, rate]) {
  const put = (id, list, value, fallback) => {
    $(p + id).replaceChildren(...list.map(([v, label]) => new Option(label, v)));
    $(p + id).value = [value, 'keep', fallback].find((v) => list.some((x) => x[0] === String(v))) ?? list[0][0];
  };
  put('Type', [...(doc.type ? [['keep', `Mantieni originale (${TYPES[doc.type]})`]] : []), ...Object.entries(TYPES)], type, 'wav');
  const now = $(p + 'Type').value === 'keep' ? doc.type : $(p + 'Type').value, mp3 = now === 'mp3', list = QUALITY[now];
  const same = !mp3 && list.find(([v]) => v === doc.depth);
  put('Depth', [...(same ? [['keep', `Mantieni originale (${same[1]})`]] : []), ...list], depth, mp3 ? '320' : '24');
  const fits = !mp3 || mp3Rate(doc.rate) === doc.rate;
  put('Rate', [...(fits ? [['keep', `Mantieni originale (${khz(doc.rate)})`]] : []), ...RATES.filter((v) => !mp3 || v <= 48000).map((v) => [String(v), khz(v)])], rate, mp3Rate(doc.rate));
  const notes = [];
  if (mp3) notes.push('MP3 arriva al massimo a 48 kHz. Codificatore LAME, licenza LGPL: lame.sourceforge.net');
  else if (doc.marks.length && now !== 'wav') notes.push('I marker si salvano solo nel WAV.');
  $(p + 'Note').textContent = notes.join(' ');
}
const chosenFormat = (p) => ['Type', 'Depth', 'Rate'].map((id) => $(p + id).value);
const realFormat = ([type, depth, rate]) => ({ type: type === 'keep' ? doc.type : type, depth: depth === 'keep' ? doc.depth : depth, rate: rate === 'keep' ? doc.rate : Number(rate) });
for (const p of ['x', 'v']) $(p + 'Type').addEventListener('change', () => fillFormat(p, chosenFormat(p)));

function askExport() {
  const what = [['file', 'Tutto il file']];
  if (hasSel()) what.push(['sel', 'Solo la selezione']);
  if (doc.marks.length) what.push(['parts', `Le ${parts().length} parti fra i marker, separate`]);
  $('xWhat').replaceChildren(...what.map(([v, label]) => new Option(label, v)));
  $('xWhatRow').style.display = what.length > 1 ? '' : 'none';
  fillFormat('x', preferred);
  $('xdlg').returnValue = '';
  $('xdlg').showModal();
}
$('xdlg').addEventListener('close', () => {
  if ($('xdlg').returnValue !== 'ok') return;
  preferred = chosenFormat('x');
  save();
});

// ---------- converti ----------

const formatOf = ({ rate, name, info, type, depth }) => ({ rate, name, info, type, depth });

function askConvert() {
  dialog('vdlg', () => {
    $('vNow').textContent = `Adesso: ${[doc.type && TYPES[doc.type], khz(doc.rate), doc.info].filter(Boolean).join(', ')}.`;
    fillFormat('v', ['keep', 'keep', 'keep']);
  }, () => convert(realFormat(chosenFormat('v'))));
}

// Cambia il file aperto: si può annullare come ogni altra modifica.
async function convert({ type, depth, rate }) {
  const mp3 = type === 'mp3', bits = mp3 ? null : depth, resampled = rate !== doc.rate, old = formatOf(doc);
  const rounded = total() > 0 && (bits === '16' || bits === '24') && (resampled || bits !== doc.depth);
  if (!resampled && type === doc.type && (mp3 || bits === doc.depth)) return say('Il file è già così: non ho cambiato niente.');
  stop();
  if (heavy()) await settle();
  const ratio = rate / doc.rate, shown = [...view];
  let segs = doc.segs;
  try {
    if (total() && (resampled || rounded)) {
      let data = render(doc.segs, doc.nch);
      if (resampled) data = await work(`Converto a ${khz(rate)}…`, 'convert', data, { to: rate });
      if (!data) return say('Annullato.');
      if (rounded) roundTo(data, Number(bits));
      segs = [{ buf: makeBuf(data), start: 0, len: data[0].length }];
    }
  } catch (e) {
    console.error(e);
    return say('Non ci sono riuscito, forse manca memoria: prova con un file più corto.');
  }
  const n = lengthOf(segs), scale = (v) => Math.min(n, Math.round(v * ratio));
  const { bpm, offset } = grid;
  commit(segs, sel.map(scale), doc.marks.map((m) => ({ ...m, at: scale(m.at) })));
  Object.assign(undo.at(-1), { format: old, grid: { bpm, offset } });
  grid.offset = Math.round(offset * ratio);
  Object.assign(doc, { rate, type, depth: mp3 ? null : bits, info: mp3 ? doc.info : BITS[bits], name: type === old.type ? doc.name : `${doc.name.replace(/\.[^.]*$/, '')}.${type}` });
  preferred = ['keep', mp3 ? depth : 'keep', 'keep'];
  setView(shown[0] * ratio, shown[1] * ratio);
  meter.reset(doc.nch);
  refresh();
  say(`Convertito: ${TYPES[type]}, ${khz(rate)}, ${mp3 ? `${depth} kbit/s` : BITS[bits]}. Tocca Esporta per salvarlo.`);
}

// Le parti fra un marker e l'altro (quelle sotto i 5 ms si saltano).
function parts() {
  const edges = [...new Set([0, ...doc.marks.map((m) => m.at), total()])];
  return edges.slice(1).map((b, i) => [edges[i], b]).filter(([a, b]) => b - a > doc.rate * 0.005);
}

async function save() {
  const { type, depth, rate } = realFormat(preferred), what = $('xWhat').value || 'file';
  const pieces = what === 'sel' ? [[...sel]] : what === 'parts' ? parts() : [[0, total()]];
  const base = doc.name.replace(/\.[^.]*$/, ''), files = [], ratio = rate / doc.rate;
  busy = true;
  try {
    for (const [i, [a, b]] of pieces.entries()) {
      const count = pieces.length > 1 ? ` ${i + 1} di ${pieces.length}` : '';
      say(count ? `Preparo${count}…` : 'Preparo il file…');
      await new Promise((r) => setTimeout(r, 30));
      const segs = slice(doc.segs, a, b), one = rate === doc.rate && segs.length === 1 && segs[0];
      let ch = one ? one.buf.ch.map((x) => x.subarray(one.start, one.start + one.len)) : render(doc.segs, doc.nch, a, b);
      if (rate !== doc.rate) ch = await work(`Converto${count} a ${khz(rate)}…`, 'convert', ch, { to: rate });
      if (!ch) { busy = false; return say('Annullato.'); }
      const audio = { rate, ch };
      const marks = what === 'parts' ? [] : doc.marks.filter((m) => m.at >= a && m.at <= b).map((m) => ({ ...m, at: Math.round((m.at - a) * ratio) }));
      const bytes = type === 'mp3' ? encodeMp3(audio, Number(depth), lamejs)
        : type === 'wav' ? wavWithMarks(encodeWav(audio, depth), marks)
        : { aif: encodeAiff, flac: encodeFlac }[type](audio, depth);
      const suffix = what === 'parts' ? String(i + 1).padStart(2, '0') : what === 'sel' ? 'selezione' : 'modificato';
      files.push([`${base}-${suffix}.${type}`, new Blob([bytes])]);
    }
    busy = false;
    await deliver(files, what === 'file');
  } catch (e) {
    busy = false;
    console.error(e);
    say(`Esportazione non riuscita: ${e.message || e.name}`);
  }
}

let ready = null; // file pronti che aspettano un tocco per la condivisione
async function deliver(files, whole) {
  const mine = tab, clean = () => { if (mine === tab) dirty = false; else mine.dirty = false; drawTabs(); remember(); };
  const done = files.length > 1 ? `${files.length} file` : files[0][0];
  const installed = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const list = files.map(([name, bytes]) => new File([bytes], name));
  if (installed && navigator.canShare?.({ files: list })) {
    try {
      await navigator.share({ files: list });
      if (whole) clean();
      return say(`Fatto: ${done}`);
    } catch (e) {
      if (e.name === 'AbortError') return say('Salvataggio annullato.');
      if (e.name === 'NotAllowedError' && !ready) { // la preparazione è durata troppo: serve un altro tocco
        ready = [files, whole];
        $('rNote').textContent = done;
        $('rdlg').returnValue = '';
        $('rdlg').showModal();
        return say();
      }
    }
  }
  let [name, blob] = files[0];
  if (files.length > 1) {
    const all = [];
    for (const [n, b] of files) all.push([n, new Uint8Array(await b.arrayBuffer())]);
    name = `${doc.name.replace(/\.[^.]*$/, '')}-parti.zip`;
    blob = new Blob([zipStore(all)]);
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  if (whole) clean();
  say(`Esportazione richiesta: ${name}`);
}
$('rdlg').addEventListener('close', async () => {
  const args = ready;
  if ($('rdlg').returnValue === 'ok') await deliver(...args);
  ready = null;
});

// ---------- memoria e recupero del lavoro ----------

const blocksOf = (segs) => segs.map((s) => s.buf);
const historyBlocks = () => [...undo, ...redo, ...(clip ? [clip] : []), ...others().flatMap((t) => [t.doc, ...t.undo, ...t.redo])].flatMap((h) => blocksOf(h.segs));
const weight = (b) => b.len * b.nch * 4;
const missing = (segs) => blocksOf(segs).some((b) => !b.ch);
let busy = false, noting = 0;

// Fuori dalla memoria tutto ciò che serve solo all'annulla ed è già salvato.
function lighten() {
  if (!doc || busy) return;
  const used = new Set(blocksOf(doc.segs));
  for (const b of historyBlocks()) if (b.saved && !used.has(b)) b.ch = null;
}

// Il peso di ciò che sta solo nell'annulla, in memoria o in archivio.
function trimHistory() {
  const limit = store.ok ? 3e9 : 4e8;
  for (;;) {
    const used = new Set([doc, ...others().map((t) => t.doc)].flatMap((d) => (d ? blocksOf(d.segs) : [])));
    const only = new Set(historyBlocks().filter((b) => !used.has(b) && (store.ok || b.ch)));
    if ([...only].reduce((n, b) => n + weight(b), 0) <= limit) return;
    const old = [...others().map((t) => t.undo), undo].find((list) => list.length); // prima gli altri file
    if (!old) return;
    old.shift();
  }
}

// Dopo ogni cambiamento: salva i blocchi nuovi e com'è fatto il documento.
function remember() {
  clearTimeout(noting);
  noting = setTimeout(note, 300);
}
function note() {
  clearTimeout(noting);
  if (busy || stroke) return remember();
  if (tab && !doc) return;
  trimHistory();
  if (!store.ok) return;
  const all = new Set([...(doc ? blocksOf(doc.segs) : []), ...historyBlocks()]);
  for (const b of all) store.save(b);
  const flat = (x) => ({ sel: x.sel, marks: x.marks, grid: x.grid, format: x.format, segs: x.segs.map((s) => ({ id: s.buf.id, start: s.start, len: s.len })) });
  stash();
  const files = tabs.map((t) => ({ ...formatOf(t.doc), nch: t.doc.nch, from: t.doc.from, dirty: t.dirty, preferred: t.preferred, grid: t.grid, doc: flat({ ...t.doc, sel: t.sel }), undo: t.undo.map(flat) }));
  store.state({ files, now: tabs.indexOf(tab), takes, when: Date.now() }, [...all].map((b) => b.id)).then(lighten);
}

// Rilegge dall'archivio i blocchi che mancano.
async function fetchBlocks(segs) {
  busy = true;
  document.body.style.cursor = 'progress';
  say('Un momento…');
  try { for (const b of new Set(blocksOf(segs))) await store.load(b); }
  finally { busy = false; document.body.style.cursor = ''; }
  say();
}

// Prima di una modifica pesante: aspetta che il vecchio sia al sicuro nell'archivio.
const heavy = () => store.ok && store.pending > 0 && [...new Set([...blocksOf(doc.segs), ...historyBlocks()])].reduce((n, b) => n + (b.ch ? weight(b) : 0), 0) > 5e8;
async function settle() {
  busy = true;
  say('Un momento, libero memoria…');
  await store.queue;
  busy = false;
  lighten();
  say();
}

async function recover(state) {
  busy = true;
  say('Riprendo il lavoro…');
  try {
    const found = new Map();
    const wake = async (x) => {
      const segs = [];
      for (const s of x.segs) {
        if (!found.has(s.id)) found.set(s.id, await store.find(s.id));
        segs.push({ buf: found.get(s.id), start: s.start, len: s.len });
      }
      return { ...x, segs };
    };
    const made = [];
    for (const f of filesOf(state)) {
      const main = await wake(f.doc), past = [];
      for (const x of f.undo) past.push(await wake(x));
      const [type, depth, rate = 'keep'] = f.preferred; // fino al 26 dicembre lo stato non aveva il formato originale
      const { name, info, nch, from } = f;
      made.push({ doc: { name, info, nch, from, rate: f.rate, type: f.type === undefined ? type : f.type, depth: f.depth === undefined ? depth : f.depth, segs: main.segs, marks: main.marks },
        sel: main.sel, view: [0, Math.max(1, lengthOf(main.segs))], undo: past, redo: [], dirty: f.dirty, chan: -1, preferred: [type, depth, rate], vz: 1, grid: f.grid });
    }
    tabs = made;
    takes = state.takes;
    busy = false;
    await activate(tabs[state.now] ?? tabs[0]);
    if (doc) say(tabs.length > 1 ? 'Ecco i file come li avevi lasciati. Ricordati di esportarli.' : 'Ecco il lavoro come l\'avevi lasciato. Ricordati di esportarlo.');
  } catch (e) {
    console.error(e);
    say('Non sono riuscito a riprendere il lavoro.');
  }
  busy = false;
  refresh();
}
const filesOf = (state) => state?.files ?? (state?.doc ? [state] : []);

store.open().then((state) => {
  const files = filesOf(state), unsaved = files.filter((f) => f.dirty);
  if (!unsaved.length || doc || busy || recording || input) return;
  $('cNote').textContent = `${files.map((f) => `«${f.name}»`).join(', ')},  ${new Date(state.when).toLocaleString('it', { weekday: 'long', hour: '2-digit', minute: '2-digit' })}. C'erano modifiche non esportate.`;
  dialog('cdlg', null, () => recover(state));
});

// ---------- comandi ----------

function commit(segs, newSel, marks = doc.marks) {
  stop();
  dirty = true;
  const len = view[1] - view[0];
  const wasAll = view[0] === 0 && view[1] >= total();
  undo.push({ segs: doc.segs, sel, marks: doc.marks });
  doc.marks = marks;
  if (undo.length > 30) undo.shift();
  redo = [];
  doc.segs = segs;
  sel = newSel;
  remember();
  if (wasAll) setView(0, total());
  else setView(sel[0] - len / 2, sel[0] + len / 2);
  say();
  refresh();
}

async function history(from, to) {
  if (!from.length || busy) return;
  if (missing(from.at(-1).segs)) {
    stop();
    try { await fetchBlocks(from.at(-1).segs); }
    catch (e) { console.error(e); return say('Non riesco a rileggere quella versione.'); }
  }
  stop();
  dirty = true;
  const wasAll = view[0] === 0 && view[1] >= total();
  const step = from.pop(), { bpm, offset } = grid;
  to.push({ segs: doc.segs, sel, marks: doc.marks, grid: step.grid && { bpm, offset }, format: step.format && formatOf(doc) });
  if (step.format) { // dopo Converti: tornano anche frequenza, bit e nome
    view = view.map((v) => (v * step.format.rate) / doc.rate);
    Object.assign(doc, step.format);
    preferred = ['keep', 'keep', 'keep'];
  }
  ({ segs: doc.segs, sel, marks: doc.marks } = step);
  Object.assign(grid, step.grid); // solo per i cambi di tempo
  if (wasAll) setView(0, total());
  else setView(view[0], view[1]);
  remember();
  refresh();
}

async function apply(name, arg) {
  if (heavy()) await settle();
  // senza selezione, l'effetto vale per tutto il file
  const [a, b] = hasSel() ? sel : [0, total()];
  try {
    const only = doc.segs.length === 1 ? doc.segs[0] : null, whole = only?.buf;
    let data;
    if (whole?.saved && store.ok && a === 0 && b === total() && whole.len === b) {
      // tutto il file, già al sicuro nell'archivio: si modifica senza farne un'altra copia
      stop();
      data = whole.ch;
      whole.ch = null;
    } else data = render(doc.segs, doc.nch, a, b);
    effects[name](chan < 0 || name === 'swap' ? data : [data[chan]], arg);
    commit(splice(doc.segs, a, b, [{ buf: makeBuf(data), start: 0, len: b - a }]), [...sel]);
  } catch (e) {
    console.error(e);
    if (missing(doc.segs)) await fetchBlocks(doc.segs);
    say('Memoria insufficiente: prova con una selezione più corta.');
  }
}

function copy() {
  const n = sel[1] - sel[0];
  if (chan < 0) clip = { segs: slice(doc.segs, sel[0], sel[1]), rate: doc.rate, nch: doc.nch };
  else clip = { segs: [{ buf: makeBuf([render(doc.segs, doc.nch, sel[0], sel[1])[chan]]), start: 0, len: n }], rate: doc.rate, nch: 1 };
  say(`Copiati ${time(n)}${chan < 0 ? '' : ` del canale ${'LR'[chan]}`}`);
  refresh();
}

// Con un canale solo la durata non può cambiare: eliminare diventa silenziare.
function remove() {
  if (chan < 0) return commit(splice(doc.segs, sel[0], sel[1]), [sel[0], sel[0]], shiftMarks(doc.marks, sel[0], sel[1], 0));
  apply('silence');
}

async function paste() {
  if (missing(clip.segs)) await fetchBlocks(clip.segs);
  let { segs, nch } = clip, note = '';
  if (clip.rate !== doc.rate) { // da un file con un'altra frequenza
    const data = await work(`Porto gli appunti a ${khz(doc.rate)}…`, 'convert', render(segs, nch), { to: doc.rate }, clip.rate);
    if (!data) return say('Annullato.');
    segs = [{ buf: makeBuf(data), start: 0, len: data[0].length }];
    note = `Incollato, convertendo da ${khz(clip.rate)} a ${khz(doc.rate)}.`;
  }
  const n = lengthOf(segs);
  if (chan >= 0) { // sovrascrive quel canale, senza spostare l'altro
    const a = sel[0], b = Math.min(total(), hasSel() ? Math.min(sel[1], a + n) : a + n);
    if (b <= a) return say('Il cursore è alla fine del file.');
    const data = render(doc.segs, doc.nch, a, b);
    const source = render(segs, nch, 0, b - a);
    data[chan].set(source[nch === 1 ? 0 : chan]);
    commit(splice(doc.segs, a, b, [{ buf: makeBuf(data), start: 0, len: b - a }]), [a, b]);
    return say(note);
  }
  if (nch === 1 && doc.nch === 2) { // un canale solo va su entrambi
    const [x] = render(segs, 1);
    segs = [{ buf: makeBuf([x, x]), start: 0, len: n }];
  } else if (nch === 2 && doc.nch === 1) {
    const [x, y] = render(segs, 2);
    segs = [{ buf: makeBuf([x.map((v, i) => (v + y[i]) / 2)]), start: 0, len: n }];
    note ||= 'Incollato, unendo i due canali in uno.';
  } else if (nch !== doc.nch) return say('Gli appunti hanno un numero di canali diverso: scegli L o R per incollare.');
  commit(splice(doc.segs, sel[0], sel[1], segs), [sel[0], sel[0] + n], shiftMarks(doc.marks, sel[0], sel[1], n));
  say(note);
}

function addMark() {
  if (recording) {
    if (!live) return;
    live.marks.push({ at: live.frames, name: `M${live.marks.length + 1}` });
    return draw();
  }
  if (!total()) return;
  const at = Math.floor(position());
  if (doc.marks.some((m) => m.at === at)) return;
  let k = 1;
  while (doc.marks.some((m) => m.name === `M${k}`)) k++;
  doc.marks = [...doc.marks, { at, name: `M${k}` }].sort((x, y) => x.at - y.at);
  dirty = true;
  remember();
  refresh();
}

// porta il cursore al marker precedente o successivo
function jump(dir) {
  const here = sel[0];
  const list = doc.marks.filter((m) => (dir > 0 ? m.at > here : m.at < here));
  const m = dir > 0 ? list[0] : list.at(-1);
  if (!m) return say(dir > 0 ? 'Nessun marker più avanti.' : 'Nessun marker più indietro.');
  const playingNow = !!playing;
  stop();
  sel = [m.at, m.at];
  const len = view[1] - view[0];
  if (m.at < view[0] || m.at > view[1]) setView(m.at - len / 2, m.at + len / 2);
  if (playingNow) play();
  refresh();
}

function markAt(e) { // toccata la bandierina di un marker
  const r = wave.getBoundingClientRect();
  if (e.clientY - r.top > 26) return null;
  return doc.marks.findLast((m) => { const x = e.clientX - r.left - xOf(m.at, r.width); return x > -8 && x < 40; });
}

let editing = null;
function editMark(m) {
  editing = m;
  $('mName').value = m.name;
  $('mdlg').returnValue = '';
  $('mdlg').showModal();
}
$('mdlg').addEventListener('close', () => {
  const action = $('mdlg').returnValue;
  if (action !== 'ok' && action !== 'delete') return;
  const name = $('mName').value.trim() || editing.name;
  doc.marks = action === 'delete' ? doc.marks.filter((m) => m !== editing) : doc.marks.map((m) => (m === editing ? { ...m, name } : m));
  dirty = true;
  remember();
  refresh();
});

// sposta un bordo della selezione di un campione
function nudge(edge, step) {
  const s = [...sel];
  if (!hasSel()) s[0] = s[1] = Math.max(0, Math.min(total(), sel[0] + step));
  else s[edge] = Math.max(edge ? s[0] : 0, Math.min(edge ? total() : s[1], s[edge] + step));
  sel = s;
  const p = sel[edge], len = view[1] - view[0];
  if (p < view[0] || p > view[1]) setView(p - len / 2, p + len / 2);
  refresh();
}

const actions = {
  toStart: () => goTo(0),
  toEnd: () => goTo(total()),
  export: askExport,
  fresh: () => askNew(false),
  convert: askConvert,
  pencil: togglePencil,
  settings,
  mark: addMark,
  mPrev: () => jump(-1),
  mNext: () => jump(1),
  hipass: () => askFilter('high'),
  lopass: () => askFilter('low'),
  play,
  pause,
  stop: () => (recording ? finishRecording() : input ? monitor() : stop()),
  mon: monitor,
  rec: record,
  loop: () => {
    looping = !looping;
    $('loop').classList.toggle('on', looping);
    if (playing) { pause(); play(); }
  },
  zsel: () => setView(sel[0], sel[1]),
  zall: () => { vz = 1; setView(0, total()); showZoom(); },
  undo: () => history(undo, redo),
  redo: () => history(redo, undo),
  all: () => { sel = [0, total()]; refresh(); },
  cut: () => { copy(); remove(); },
  copy,
  paste,
  del: remove,
  trim: () => commit(slice(doc.segs, sel[0], sel[1]), [0, sel[1] - sel[0]],
    doc.marks.filter((m) => m.at >= sel[0] && m.at <= sel[1]).map((m) => ({ ...m, at: m.at - sel[0] }))),
  silence: () => apply('silence'),
  reverse: () => apply('reverse'),
  invert: () => apply('invert'),
  swap: () => apply('swap'),
  generate: askGenerate,
  tempo: askTempo,
  pitch: askPitch,
  noise: askNoise,
  bpm: askGrid,
  slice: askSlice,
  brand: () => $('adlg').showModal(),
  spectrum: () => {
    $('spec').hidden = !$('spec').hidden;
    $('spectrum').classList.toggle('on', !$('spec').hidden);
    spectrum.reset();
    measured = null;
    draw();
  },
  dcOffset: () => apply('dcOffset'),
  fadeIn: () => ask('fadeIn', 'Fade in'),
  fadeOut: () => ask('fadeOut', 'Fade out'),
  normalize: () => ask('normalize', 'Normalizza', 'Picco massimo', -0.1),
  gain: () => ask('gain', 'Volume', 'Variazione', -3),
};
for (const [id, fn] of Object.entries(actions)) $(id)?.addEventListener('click', () => { if (!busy) fn(); });
for (const b of $('chans').children) b.addEventListener('click', () => {
  chan = Number(b.dataset.ch);
  const wasPlaying = !!playing;
  if (playing) pause();
  if (wasPlaying) play();
  refresh();
});

// ---------- finestra dei parametri ----------

let pending = null;

// Curva a punti per i fade: x = tempo, y = volume, tutti fra 0 e 1.
const custom = { fadeIn: null, fadeOut: null };
let grabbed = -1, behind = null, lastCurve = 'linear';

const presetAt = (curve) => (x) => CURVES[curve](pending === 'fadeOut' ? 1 - x : x);
const graphX = (x) => 24 + x * (1120 - 48), graphY = (y) => 520 - 24 - y * (520 - 48);

function freeCurve() { // parte dalla curva scelta prima e la rende modificabile
  custom[pending] = [0, 0.25, 0.5, 0.75, 1].map((x) => [x, presetAt(lastCurve)(x)]);
  grabbed = -1;
}

function drawCurve() {
  const g = $('dGraph').getContext('2d'), w = 1120, h = 520, free = $('dCurve').value === 'custom';
  if (free && !custom[pending]) freeCurve();
  if (!free) lastCurve = $('dCurve').value;
  const f = free ? through(custom[pending]) : presetAt($('dCurve').value);
  g.clearRect(0, 0, w, h);
  g.fillStyle = '#2f6f8c'; // la forma d'onda come verrà
  behind.forEach(([lo, hi], i) => {
    const x = i / behind.length, v = f(x) * (h / 2 - 24);
    g.fillRect(graphX(x), h / 2 - hi * v, 4, Math.max(2, (hi - lo) * v));
  });
  g.strokeStyle = '#4fd1a5';
  g.lineWidth = 5;
  g.beginPath();
  for (let x = 0; x <= 1.0001; x += 0.005) g.lineTo(graphX(x), graphY(f(Math.min(1, x))));
  g.stroke();
  if (free) custom[pending].forEach(([x, y], i) => {
    g.beginPath(); g.arc(graphX(x), graphY(y), i === grabbed ? 18 : 13, 0, 7);
    g.fillStyle = i === grabbed ? '#ffcc4d' : '#eef0f4'; g.fill();
  });
  $('dRemove').disabled = !free || grabbed < 1 || grabbed >= custom[pending].length - 1;
}

function graphPoint(e) {
  const r = $('dGraph').getBoundingClientRect(), clamp = (v) => Math.max(0, Math.min(1, v));
  const px = ((e.clientX - r.left) / r.width) * 1120, py = ((e.clientY - r.top) / r.height) * 520;
  return { px, py, x: clamp((px - 24) / (1120 - 48)), y: clamp((520 - 24 - py) / (520 - 48)) };
}
$('dGraph').addEventListener('pointerdown', (e) => {
  $('dGraph').setPointerCapture(e.pointerId);
  if ($('dCurve').value !== 'custom') { freeCurve(); $('dCurve').value = 'custom'; }
  const list = custom[pending], p = graphPoint(e);
  let best = 55; // distanza massima per afferrare un punto
  grabbed = -1;
  list.forEach(([x, y], i) => { const far = Math.hypot(graphX(x) - p.px, graphY(y) - p.py); if (far < best) { best = far; grabbed = i; } });
  if (grabbed < 0 && list.length < 16 && p.x > 0.01 && p.x < 0.99) {
    grabbed = list.findIndex(([x]) => x > p.x);
    list.splice(grabbed, 0, [p.x, p.y]);
  }
  movePoint(e);
});
function movePoint(e) {
  const list = custom[pending];
  if (grabbed >= 0) {
    const p = graphPoint(e), end = grabbed === 0 || grabbed === list.length - 1;
    // gli estremi si muovono solo in altezza; gli altri non si scavalcano
    list[grabbed] = [end ? list[grabbed][0] : Math.max(list[grabbed - 1][0] + 0.005, Math.min(list[grabbed + 1][0] - 0.005, p.x)), p.y];
  }
  drawCurve();
}
$('dGraph').addEventListener('pointermove', (e) => { if (e.buttons && $('dCurve').value === 'custom') movePoint(e); });
$('dRemove').addEventListener('click', () => { custom[pending].splice(grabbed, 1); grabbed = -1; drawCurve(); });

// ---------- lavori lunghi, in un Worker ----------

// Restituisce { done, cancel }: done dà il risultato, oppure null se annullato.
function task(op, ch, args, rate, progress) {
  const url = URL.createObjectURL(new Blob([$('fftcode').textContent, $('dspcode').textContent], { type: 'text/javascript' }));
  const worker = new Worker(url);
  let cancel;
  const done = new Promise((resolve, reject) => {
    const end = (fn, value) => { worker.terminate(); URL.revokeObjectURL(url); fn(value); };
    worker.onmessage = ({ data }) => { if (data.result) end(resolve, data.result); else progress?.(data.progress); };
    worker.onerror = (e) => { e.preventDefault(); end(reject, new Error(e.message || 'errore nel calcolo')); };
    cancel = () => end(resolve, null);
    worker.postMessage({ op, ch, args, rate }, ch.map((x) => x.buffer));
  });
  return { done, cancel };
}

// Lo stesso, con la finestra che mostra a che punto è.
async function work(title, op, ch, args, rate = doc.rate) {
  const job = task(op, ch, args, rate, (v) => { $('wBar').value = v; });
  $('wdlg').onclose = () => { if (!$('wdlg').open) job.cancel(); };
  $('wTitle').textContent = title;
  $('wBar').value = 0;
  $('wdlg').showModal();
  stayAwake();
  try { return await job.done; }
  finally { $('wdlg').onclose = null; $('wdlg').close(); }
}

// ---------- ascolto di prova, dalle finestre ----------

let trial = null; // { node, done }
function hush() {
  if (!trial) return;
  const { node, done } = trial;
  trial = null;
  node.onended = null;
  try { node.stop(); } catch {}
  node.disconnect();
  done?.();
}
function hear(ch, rate, done) {
  hush();
  stop();
  if (navigator.audioSession) navigator.audioSession.type = 'playback';
  const ac = context(rate);
  ac.resume();
  const buf = ac.createBuffer(ch.length, ch[0].length, rate), node = ac.createBufferSource();
  ch.forEach((x, c) => buf.copyToChannel(x, c));
  node.buffer = buf;
  node.connect(ac.destination);
  node.onended = hush;
  trial = { node, done };
  node.start();
}
for (const id of ['gdlg', 'sdlg']) $(id).addEventListener('close', hush);

const region = () => (hasSel() ? [...sel] : [0, total()]);
const where = () => `${hasSel() ? 'selezione' : 'tutto il file'}${chan < 0 ? '' : ` · canale ${'LR'[chan]}`}`;
const number = (id) => parseFloat($(id).value.replace(',', '.'));
function dialog(id, fill, done) { // apre la finestra; done solo se confermata
  fill?.();
  $(id).returnValue = '';
  $(id).onclose = () => { if ($(id).returnValue === 'ok') done(); };
  $(id).showModal();
}

async function process(title, op, args) {
  const [a, b] = region();
  stop();
  if (heavy()) await settle();
  try {
    const data = render(doc.segs, doc.nch, a, b);
    const result = await work(title, op, chan < 0 ? data : [data[chan]], args);
    if (!result) { say('Annullato.'); return false; }
    if (chan < 0) data.splice(0, data.length, ...result);
    else data[chan] = result[0];
    const n = data[0].length, ratio = n / (b - a);
    const marks = doc.marks.map((m) => (m.at <= a ? m : { ...m, at: m.at >= b ? m.at + n - (b - a) : Math.round(a + (m.at - a) * ratio) }));
    commit(splice(doc.segs, a, b, [{ buf: makeBuf(data), start: 0, len: n }]), hasSel() ? [a, a + n] : [0, 0], marks);
    return true;
  } catch (e) {
    console.error(e);
    say('Non ci sono riuscito, forse manca memoria: prova con una selezione più corta.');
    return false;
  }
}

function tempoNote() {
  const speed = number('tSpeed'), [a, b] = region();
  $('tNote').textContent = speed > 0 ? `Durata: da ${time(b - a)} a ${time(((b - a) * 100) / speed)}. Il tono non cambia.` : '';
}
const tidy = (v) => String(Number(v.toFixed(3)));
$('tSpeed').addEventListener('input', () => { if (number('tSpeed') > 0) $('tTo').value = tidy((number('tFrom') * number('tSpeed')) / 100); tempoNote(); });
for (const id of ['tFrom', 'tTo']) $(id).addEventListener('input', () => { if (number('tFrom') > 0 && number('tTo') > 0) $('tSpeed').value = tidy((number('tTo') / number('tFrom')) * 100); tempoNote(); });

function askTempo() {
  dialog('tdlg', () => {
    $('tTitle').textContent = `Tempo · ${where()}`;
    $('tFrom').value = $('tTo').value = tidy(grid.bpm);
    $('tSpeed').value = 100;
    tempoNote();
  }, async () => {
    const speed = number('tSpeed'), to = number('tTo'), [a, b] = region();
    if (!(speed >= 25 && speed <= 400)) return say('Scrivi una velocità fra 25 e 400 %.');
    if (Math.abs(speed - 100) < 0.0005) return;
    if (((b - a) * 100 * doc.nch) / speed > 120e6) return say('Il risultato sarebbe troppo lungo: prova con una selezione più corta.');
    const whole = b - a === total();
    if (await process('Cambio il tempo…', 'stretch', { ratio: 100 / speed, rhythm: $('tMode').value === 'rhythm' }) && whole) {
      undo.at(-1).grid = { bpm: grid.bpm, offset: grid.offset };
      grid.bpm = Math.max(20, Math.min(400, to)); // la griglia segue il nuovo tempo
      grid.offset = Math.round((grid.offset * 100) / speed);
      refresh();
    }
  });
}

$('pSemi').replaceChildren(...Array.from({ length: 25 }, (_, i) => new Option(i === 12 ? '0' : i > 12 ? `+${i - 12}` : `−${12 - i}`, i - 12)));
$('pSemi').value = '0';
function askPitch() {
  dialog('pdlg', () => { $('pTitle').textContent = `Tono · ${where()}`; }, () => {
    const semitones = Number($('pSemi').value) + (number('pCents') || 0) / 100;
    if (Math.abs(semitones) > 13) return say('Scrivi i centesimi fra −100 e 100.');
    if (semitones) process('Cambio il tono…', 'pitch', { semitones, rhythm: $('pMode').value === 'rhythm' });
  });
}

let hiss = null; // campione del rumore: { rate, ch }
function noiseNote() {
  const fits = hiss && hiss.rate === doc.rate && hiss.ch.length === doc.nch;
  $('nLearn').disabled = !hasSel();
  $('nOk').disabled = !fits;
  $('nNote').textContent = fits ? `Memorizzato: ${(hiss.ch[0].length / hiss.rate).toFixed(2).replace('.', ',')} secondi di rumore.` : hasSel() ? '' : 'Adesso non c\'è nessuna selezione.';
}
$('nLearn').addEventListener('click', () => {
  const [a, b] = sel;
  if (b - a < doc.rate * 0.05) { $('nNote').textContent = 'Troppo corto: seleziona almeno un decimo di secondo.'; return; }
  hiss = { rate: doc.rate, ch: render(doc.segs, doc.nch, a, Math.min(b, a + 5 * doc.rate)) };
  noiseNote();
});
function askNoise() {
  dialog('ndlg', noiseNote, () => process('Riduco il rumore…', 'denoise', { noise: chan < 0 ? hiss.ch : [hiss.ch[chan]], db: Number($('nDb').value) }));
}

// ---------- griglia e slice ----------

$('bCalc').addEventListener('click', () => {
  const bars = number('bBars'), [beats, unit] = $('bSign').value.split('/').map(Number);
  if (!(bars > 0)) return;
  $('bBpm').value = tidy((bars * beats * (4 / unit) * 60 * doc.rate) / (sel[1] - sel[0]));
  $('bOn').value = '1';
  $('bHere').checked = true;
});
function askGrid() {
  dialog('bdlg', () => {
    $('bOn').value = '1'; // chi apre questa finestra di solito vuole le battute
    $('bBpm').value = tidy(grid.bpm);
    $('bSign').value = `${grid.beats}/${grid.unit}`;
    $('bSnap').value = grid.snap;
    $('bHere').checked = false;
    $('bHereText').textContent = hasSel() ? 'La battuta 1 comincia dove inizia la selezione' : 'La battuta 1 comincia al cursore';
    $('bFind').style.display = hasSel() ? 'flex' : 'none';
  }, () => {
    const bpm = number('bBpm');
    if (!(bpm >= 20 && bpm <= 400)) return say('Scrivi una velocità fra 20 e 400 BPM.');
    const [beats, unit] = $('bSign').value.split('/').map(Number);
    Object.assign(grid, { on: !!$('bOn').value, bpm, beats, unit, snap: $('bSnap').value });
    if ($('bHere').checked) grid.offset = sel[0];
    refresh();
  });
}

// Colpi trovati nella parte da tagliare; il calcolo pesante si fa una volta sola.
let hits = null; // { segs, a, b, found } oppure, mentre calcola, { ..., job }
function findHits() {
  const [a, b] = region();
  if (hits && hits.segs === doc.segs && hits.a === a && hits.b === b) return;
  hits?.job?.cancel();
  const mine = hits = { segs: doc.segs, a, b };
  mine.job = task('hits', render(doc.segs, doc.nch, a, b), {}, doc.rate);
  mine.job.done.then((found) => { if (!found) { if (hits === mine) hits = null; return; } mine.found = found; }, (e) => { console.error(e); mine.failed = true; })
    .finally(() => { mine.job = null; if (hits === mine && $('sdlg').open) drawSlice(); });
}

// I punti di taglio con le scelte di adesso: { cuts } oppure { why } se non si può.
function sliceCuts() {
  const [a, b] = region(), how = $('sHow').value;
  let cuts;
  if (how === 'onsets') {
    findHits();
    if (hits.failed) return { why: 'Non ci sono riuscito: prova con una selezione più corta.' };
    if (!hits.found) return { why: 'Cerco i colpi…', wait: true };
    cuts = pickHits(hits.found, Number($('sSens').value) / 100).map((n) => a + n);
  } else {
    const step = how === 'equal' ? (b - a) / Number($('sParts').value) : gridLen($('sGrid').value);
    const from = how === 'equal' ? a : grid.offset + Math.ceil((a - grid.offset) / step - 1e-9) * step;
    if ((b - from) / step > 999) return { why: 'Verrebbero più di mille parti: scegli una selezione più corta.' };
    cuts = [];
    for (let k = 0; from + k * step < b - 1; k++) cuts.push(Math.round(from + k * step));
  }
  if (cuts.length > 999) return { why: 'Verrebbero più di mille parti: abbassa la sensibilità.' };
  if (!cuts.length) return { why: how === 'onsets' ? 'Non ho trovato colpi: alza la sensibilità.' : 'Qui non cade nessun taglio.' };
  if (cuts[0] - a > doc.rate * 0.03) cuts.unshift(a); // il pezzo prima del primo colpo
  else cuts[0] = a;
  return { cuts };
}

// Anteprima: la forma d'onda con i tagli; un tocco fa sentire la parte.
let slicePicture = null, heard = -1;
function drawSlice() {
  const [a, b] = region(), { cuts, why } = sliceCuts(), [g, w, h, d] = fit($('sWave'));
  $('sOk').disabled = !cuts;
  $('sNote').textContent = why ?? `${cuts.length === 1 ? 'Una parte' : `${cuts.length} parti`}. Tocca una parte qui sopra per ascoltarla.`;
  if (!w) return;
  if (!slicePicture) {
    slicePicture = document.createElement('canvas');
    slicePicture.width = w; slicePicture.height = h;
    drawWave(slicePicture.getContext('2d'), w, 0, h, Math.max(0, chan), a, b);
  }
  const x = (n) => ((n - a) / (b - a)) * w;
  if (cuts?.[heard] !== undefined) { g.fillStyle = ground().sel; g.fillRect(x(cuts[heard]), 0, x(cuts[heard + 1] ?? b) - x(cuts[heard]), h); }
  g.drawImage(slicePicture, 0, 0);
  for (const [i, n] of (cuts ?? []).entries()) {
    g.fillStyle = '#ff9f1a';
    g.fillRect(Math.round(x(n)), 0, 2 * d, h);
    if ((x(cuts[i + 1] ?? b) - x(n)) > 24 * d) { g.font = `bold ${11 * d}px system-ui`; g.textBaseline = 'middle'; g.fillText(String(i + 1), x(n) + 5 * d, 8 * d); }
  }
}
$('sWave').addEventListener('pointerdown', (e) => {
  const { cuts } = sliceCuts(), [a, b] = region(), r = $('sWave').getBoundingClientRect();
  if (!cuts) return;
  const n = a + ((e.clientX - r.left) / r.width) * (b - a), i = cuts.findLastIndex((v) => v <= n);
  if (i < 0) return;
  const ch = render(doc.segs, doc.nch, cuts[i], Math.min(cuts[i + 1] ?? b, cuts[i] + 30 * doc.rate));
  if (chan >= 0) ch[1 - chan].fill(0);
  hear(ch, doc.rate, () => { heard = -1; if ($('sdlg').open) drawSlice(); });
  heard = i;
  drawSlice();
});

function fillSlice() {
  const how = $('sHow').value;
  for (const [id, v] of [['sSensRow', 'onsets'], ['sGridRow', 'grid'], ['sPartsRow', 'equal']]) $(id).style.display = how === v ? '' : 'none';
  $('sBpm').textContent = `a ${tidy(grid.bpm).replace('.', ',')} BPM`;
}
$('sHow').addEventListener('change', fillSlice);
for (const id of ['sHow', 'sSens', 'sGrid', 'sParts']) $(id).addEventListener('input', () => { hush(); drawSlice(); });
$('sdlg').addEventListener('close', () => { slicePicture = null; if ($('sdlg').returnValue !== 'ok') { hits?.job?.cancel(); hits = null; } });
function askSlice() {
  slicePicture = null;
  heard = -1;
  dialog('sdlg', () => { $('sTitle').textContent = `Slice · ${hasSel() ? 'selezione' : 'tutto il file'}`; fillSlice(); }, cutParts);
  drawSlice();
}
function cutParts() {
  const [a, b] = region(), { cuts, why } = sliceCuts();
  hits = null;
  if (!cuts) return say(why);
  const marks = [...doc.marks.filter((m) => m.at < a || m.at > b), ...cuts.map((at, i) => ({ at, name: String(i + 1) }))];
  if (b < total()) marks.push({ at: b, name: 'fine' });
  const keep = [...view];
  commit(doc.segs, [...sel], marks.sort((x, y) => x.at - y.at));
  setView(...keep);
  say(`${cuts.length} parti. Tocca due volte una parte per selezionarla; con Esporta puoi salvarle separate.`);
}

// In orizzontale i tasti dei canali stanno nella barra in alto, così gli strumenti restano su una riga.
const wide = matchMedia('(min-width:1200px)');
const arrange = () => (wide.matches ? $('files').after($('chans')) : document.querySelector('.tools').prepend($('chans')));
wide.addEventListener('change', arrange);
arrange();

// ---------- generatore ----------

let made = 0;

function askGenerate() {
  // senza un file, o con un file ancora vuoto, basta dire quanti secondi
  const places = !doc ? [['new', 'File nuovo']] : !total() ? [['insert', 'In questo file']]
    : [['insert', 'Inserisci al cursore'], ...(hasSel() ? [['fill', 'Riempi la selezione']] : []), ['append', 'Aggiungi in fondo al file'], ['new', 'File nuovo']];
  $('gDest').replaceChildren(...places.map(([v, label]) => new Option(label, v)));
  if (hasSel()) $('gDest').value = 'fill';
  $('gDestRow').style.display = places.length > 1 ? '' : 'none';
  $('gRate').value = String(doc?.rate ?? prefs.newRate);
  if (!$('gRate').value) $('gRate').value = '48000';
  if (!doc) $('gCh').value = String(prefs.newCh);
  fillGenerate();
  $('gdlg').returnValue = '';
  $('gdlg').showModal();
}
function fillGenerate() {
  const show = (id, on) => { $(id).style.display = on ? '' : 'none'; };
  show('gFreqRow', ['sine', 'square', 'triangle', 'saw'].includes($('gType').value));
  show('gLevelRow', $('gType').value !== 'silence');
  show('gSecsRow', $('gDest').value !== 'fill');
  $('gNewRow').style.display = doc && $('gDest').value === 'new' ? 'flex' : 'none';
  $('gNote').textContent = doc ? '' : `File nuovo a ${khz(Number($('gRate').value))}, ${$('gCh').value === '1' ? 'mono' : 'stereo'}. Per averlo diverso, tocca prima Nuovo.`;
  $('gTry').disabled = $('gType').value === 'silence';
}
$('gType').addEventListener('change', fillGenerate);
$('gDest').addEventListener('change', fillGenerate);

// Legge la finestra; se qualcosa non va, why dice che cosa.
function generatorSetup() {
  const type = $('gType').value, dest = $('gDest').value, fresh = dest === 'new';
  const rate = fresh ? Number($('gRate').value) : doc.rate, nch = fresh ? Number($('gCh').value) : doc.nch;
  const freq = number('gFreq'), db = type === 'silence' ? 0 : number('gLevel');
  const n = dest === 'fill' ? sel[1] - sel[0] : Math.round(number('gSecs') * rate);
  const why = $('gFreqRow').style.display !== 'none' && !(freq > 0 && freq < rate / 2) ? `Scrivi una frequenza sotto ${rate / 2} Hz.`
    : !(db <= 0 && db >= -120) ? 'Scrivi un livello in dB tra −120 e 0.'
    : !(n >= 1) ? 'Scrivi una durata maggiore di zero.'
    : n * nch > 120e6 ? `Troppo lungo: con queste impostazioni si arriva a ${Math.floor(120e6 / nch / rate)} secondi.` : '';
  return { type, dest, fresh, rate, nch, freq, db, n, why };
}
function generated({ type, rate, nch, freq, db }, n) {
  const one = () => generate(type, { rate, n, freq, level: 10 ** (db / 20) });
  const first = one(), noise = ['white', 'pink', 'brown'].includes(type);
  // rumore: indipendente su ogni canale; forme d'onda: uguali
  return Array.from({ length: nch }, (_, c) => (c && noise ? one() : c ? first.slice() : first));
}

// Anteprima: al massimo dieci secondi; se si cambia qualcosa mentre suona, riparte.
function tryGenerate() {
  const s = generatorSetup();
  if (s.why || s.type === 'silence') { hush(); $('gNote').textContent = s.why; return; }
  fillGenerate();
  hear(generated(s, Math.min(s.n, 10 * s.rate)), s.rate, () => { $('gTry').textContent = '▶ Anteprima'; });
  $('gTry').textContent = '■ Ferma';
}
$('gTry').addEventListener('click', () => (trial ? hush() : tryGenerate()));
let retry = 0;
for (const type of ['input', 'change']) $('gdlg').addEventListener(type, () => {
  if (!trial) return;
  clearTimeout(retry);
  retry = setTimeout(() => { if (trial && $('gdlg').open) tryGenerate(); }, 250);
});

$('gdlg').addEventListener('close', () => {
  if ($('gdlg').returnValue !== 'ok') return;
  const s = generatorSetup(), { dest, n } = s;
  if (s.why) return say(s.why);
  stop();
  try {
    const ch = generated(s, n);
    if (s.fresh) {
      load({ rate: s.rate, ch }, `generato-${++made}.wav`, BITS['32f']);
      dirty = true;
      say();
      return refresh();
    }
    const at = dest === 'append' ? total() : sel[0], end = dest === 'fill' ? sel[1] : at;
    if (chan >= 0) { // un canale solo: l'altro resta com'è, o in silenzio se l'audio è aggiunto
      if (dest === 'fill') ch[1 - chan] = render(doc.segs, doc.nch, at, end)[1 - chan];
      else ch[1 - chan].fill(0);
    }
    commit(splice(doc.segs, at, end, [{ buf: makeBuf(ch), start: 0, len: n }]), [at, at + n], shiftMarks(doc.marks, at, end, n));
  } catch (e) {
    console.error(e);
    say('Memoria insufficiente: prova con una durata più corta.');
  }
});

let filterType = 'high';
function askFilter(type) {
  filterType = type;
  ask('filter', type === 'high' ? 'Passa-alto' : 'Passa-basso', 'Taglio', type === 'high' ? 80 : Math.min(12000, Math.round(doc.rate / 4)));
}

function ask(name, title, label, value) {
  pending = name;
  const fade = name.startsWith('fade'), filter = name === 'filter';
  $('dSlopeRow').style.display = filter ? '' : 'none';
  $('dUnit').textContent = filter ? 'Hz' : 'dB';
  $('dTitle').textContent = `${title} · ${hasSel() ? 'selezione' : 'tutto il file'}${chan < 0 ? '' : ` · canale ${'LR'[chan]}`}`;
  $('dCurveRow').style.display = $('dGraph').style.display = fade ? '' : 'none';
  $('dHint').style.display = fade ? 'flex' : 'none';
  $('dlg').classList.toggle('wide', fade);
  $('dValueRow').style.display = fade ? 'none' : '';
  if (fade) {
    const [a, b] = hasSel() ? sel : [0, total()], c = Math.max(0, chan), columns = Math.min(260, b - a);
    behind = Array.from({ length: columns }, (_, i) => {
      const from = Math.floor(a + ((b - a) * i) / columns);
      return range(doc.segs, c, from, Math.max(from + 1, Math.floor(a + ((b - a) * (i + 1)) / columns)));
    });
    grabbed = -1;
    drawCurve();
  }
  else { $('dLabel').textContent = label; $('dValue').value = value; }
  $('dlg').returnValue = '';
  $('dlg').showModal();
}
$('dCurve').addEventListener('change', drawCurve);
$('dlg').addEventListener('close', () => {
  if ($('dlg').returnValue !== 'ok') return;
  if (pending.startsWith('fade')) return $('dCurve').value === 'custom' ? apply('envelope', custom[pending]) : apply(pending, $('dCurve').value);
  const db = parseFloat($('dValue').value.replace(',', '.'));
  if (pending === 'filter') {
    if (!(db >= 5 && db < doc.rate / 2)) return say(`Scrivi una frequenza tra 5 e ${Math.floor(doc.rate / 2) - 1} Hz.`);
    return apply('filter', { type: filterType, freq: db, slope: Number($('dSlope').value), rate: doc.rate });
  }
  if (!Number.isFinite(db) || Math.abs(db) > 96) return say('Scrivi un valore in dB tra −96 e 96.');
  apply(pending, db);
});

$('file').addEventListener('change', (e) => {
  openAll([...e.target.files]);
  e.target.value = '';
});
// ---------- tastiera ----------

// Frecce: spostano il cursore (o l'ascolto) di un centesimo della vista;
// con Alt di un campione, con Maiuscole allungano la selezione.
let head = 0; // estremo che si muove con Maiuscole
function jog(dir, extend, fine) {
  const len = view[1] - view[0], step = fine ? 1 : Math.max(1, Math.round(len / 100));
  const to = (n) => Math.max(0, Math.min(total(), n));
  if (playing) return seek(Math.min(total() - 1, to(Math.floor(position()) + dir * Math.max(step, Math.round(doc.rate / 4)))));
  const from = extend && hasSel() ? (head === sel[0] ? sel[0] : sel[1]) : dir < 0 || paused ? Math.floor(position()) : sel[1];
  const at = to(from + dir * step);
  if (extend) {
    const other = from === sel[0] && hasSel() ? sel[1] : sel[0];
    sel = [Math.min(at, other), Math.max(at, other)];
  } else sel = [at, at];
  head = at;
  paused = null;
  if (at < view[0] || at > view[1]) setView(at - len / 2, at + len / 2);
  refresh();
}
function goTo(n) {
  if (playing && n < total()) return seek(n);
  stop();
  paused = null;
  sel = [n, n];
  const len = view[1] - view[0];
  if (n < view[0] || n > view[1]) setView(n - len / 2, n + len / 2);
  refresh();
}

// Avanti e indietro veloce: un tocco fa un passo, tenendo premuto si corre sempre di più.
function hold(id, fn) {
  let timer = 0, n = 0;
  const end = () => { clearInterval(timer); timer = 0; };
  $(id).addEventListener('pointerdown', (e) => {
    if ($(id).disabled || busy) return;
    try { $(id).setPointerCapture(e.pointerId); } catch {}
    n = 0;
    end();
    fn(0);
    timer = setInterval(() => { if ($(id).disabled || !doc) end(); else if (++n > 3) fn(n - 3); }, 100);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) $(id).addEventListener(type, end);
  $(id).addEventListener('contextmenu', (e) => e.preventDefault());
  $(id).addEventListener('click', (e) => { if (!e.detail && !busy) fn(0); }); // da tastiera
}
function wind(dir, n) {
  const step = Math.max(1, Math.round(Math.min(doc.rate * (n > 20 ? 4 : n > 10 ? 2 : 1), total() / (n > 20 ? 25 : 50))));
  goTo(Math.max(0, Math.min(total() - (playing ? 1 : 0), Math.floor(position()) + dir * step)));
}
hold('rew', (n) => wind(-1, n));
hold('ffwd', (n) => wind(1, n));
for (const [id, edge, dir] of [['sDown', 0, -1], ['sUp', 0, 1], ['eDown', 1, -1], ['eUp', 1, 1]]) hold(id, () => nudge(edge, dir));

addEventListener('keydown', (e) => {
  if (busy || document.querySelector('dialog[open]')) return;
  const k = e.key.toLowerCase(), command = e.metaKey || e.ctrlKey;
  const press = (id) => { if (!$(id).disabled) $(id).click(); };
  const free = { // comandi validi anche senza un file aperto
    ' ': () => { if (recording) finishRecording(); else if (playing) pause(); else play(); },
    enter: () => press('stop'),
    r: () => record(),
    m: addMark,
  };
  const withFile = {
    arrowleft: () => jog(-1, e.shiftKey, e.altKey),
    arrowright: () => jog(1, e.shiftKey, e.altKey),
    arrowup: () => zoom(0.5),
    arrowdown: () => zoom(2),
    home: () => goTo(0),
    end: () => goTo(total()),
    ',': () => press('mPrev'),
    '.': () => press('mNext'),
    l: () => press('loop'),
    p: () => press('pencil'),
    backspace: () => press('del'),
    delete: () => press('del'),
  };
  const shortcut = { z: e.shiftKey ? 'redo' : 'undo', x: 'cut', c: 'copy', v: 'paste', a: 'all' };
  const fn = command ? shortcut[k] && (() => press(shortcut[k])) : free[k] ?? (doc && !recording ? withFile[k] : null);
  if (!fn) return;
  e.preventDefault();
  document.activeElement?.blur(); // altrimenti Spazio premerebbe anche l'ultimo tasto toccato
  if (e.repeat && !k.startsWith('arrow') && k !== ',' && k !== '.') return;
  fn();
});
new ResizeObserver(draw).observe($('main'));
addEventListener('beforeunload', (e) => { if (dirty || recording || others().some((t) => t.dirty)) e.preventDefault(); });
// copia locale dell'app, per usarla senza internet
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
refresh();
