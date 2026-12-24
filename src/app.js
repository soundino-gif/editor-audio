const $ = (id) => document.getElementById(id);
const wave = $('wave'), over = $('over'), levels = $('meter');

let doc = null;          // { segs, rate, nch, name, info }
let sel = [0, 0];        // inizio e fine in campioni; uguali = solo cursore
let view = [0, 1];       // parte visibile
let clip = null;         // { segs, rate, nch }
let undo = [], redo = [];
let ctx = null, node = null, playing = null, looping = false;
let loaded = null;       // audio già pronto per l'ascolto
let paused = null;       // { a, b, pos } dopo pausa
let recording = null;    // registrazione in corso
let input = null;        // ingresso aperto: monitor o registrazione
let chan = -1;           // canale su cui si lavora: -1 entrambi, 0 sinistro, 1 destro
let dirty = false;       // modifiche non ancora esportate
let takes = 0;
let preferred = ['wav', '32f']; // formato proposto in Esporta

let downloads = null;
window.claude?.use?.('downloads').then((d) => { downloads = d; });

const total = () => (doc ? lengthOf(doc.segs) : 0);
const say = (t = '') => { $('msg').textContent = t; };
const hasSel = () => sel[1] > sel[0];

function time(n) {
  const s = n / doc.rate, m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(3).padStart(6, '0')}`;
}

// ---------- disegno ----------

function fit(cv) {
  const r = cv.getBoundingClientRect(), d = devicePixelRatio || 1;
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
  body: blend([[1, '#43c4c4'], [0.8, '#5ccf9a'], [0.55, '#cfd27c'], [0.35, '#dea36f'], [0.1, '#cf6f7e']], 12),
};

function drawWave(g, w, top, h, c, a, b) {
  const mid = top + h / 2, amp = h / 2 - 2, per = (b - a) / w;
  g.fillStyle = '#343a44';
  g.fillRect(0, Math.round(mid), w, 1);
  g.fillStyle = WAVE.peak;
  if (per < 0.25) { // zoom al campione: ogni valore è un punto
    const x = (n) => ((n - a) / (b - a)) * w, r = Math.min(5, x(a + 1) / 5);
    g.strokeStyle = WAVE.peak;
    g.lineWidth = 1.5;
    for (let n = Math.floor(a); n < Math.min(total(), Math.ceil(b) + 1); n++) {
      const v = range(doc.segs, c, n, n + 1)[0], y = mid - Math.max(-1, Math.min(1, v)) * amp;
      g.beginPath(); g.moveTo(x(n), mid); g.lineTo(x(n), y); g.stroke();
      g.beginPath(); g.arc(x(n), y, r, 0, 7); g.fill();
    }
    return;
  }
  for (let x = 0; x < w; x++) {
    const from = Math.floor(a + x * per), to = Math.max(from + 1, Math.floor(a + (x + 1) * per));
    if (from >= total()) break;
    const [lo, hi] = range(doc.segs, c, from, to);
    paintColumn(g, x, mid, amp, lo, hi, rmsRange(doc.segs, c, from, to));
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
function liveLane(g, list, w, top, h, a, b) {
  const mid = top + h / 2, amp = h / 2 - 2, per = (b - a) / w, count = list.length / 3;
  g.fillStyle = '#343a44';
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
    paintColumn(g, x, mid, amp, lo, hi, Math.sqrt(sum / (to - from)));
  }
}

function drawLive(g, w, h, d, og, ow, oh) {
  const nch = live.ch.length, count = live.ch[0].length / 3;
  const span = (10 * live.rate) / 256, start = Math.max(0, count - span);
  live.ch.forEach((list, c) => liveLane(g, list, w, (h / nch) * c, h / nch, start, start + span));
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
    for (const v of [0, -3, -6, -12, -24]) {
      for (const sign of v === -24 || lane < 220 * d && v === -3 ? [] : [1, -1]) {
        const y = mid - sign * 10 ** (v / 20) * amp;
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
      g.fillText('LR'[c], 4 * d, lane * c + lane * 0.3);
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

function clock(seconds) {
  const ms = Math.floor(seconds * 1000 + 1e-6), two = (v) => String(v).padStart(2, '0');
  return `${two(Math.floor(ms / 3600000))}:${two(Math.floor(ms / 60000) % 60)}:${two(Math.floor(ms / 1000) % 60)}.${String(ms % 1000).padStart(3, '0')}`;
}

function drawClock() {
  const [g, w, h, d] = fit($('clock'));
  const short = (n) => (doc && !input ? clock(n / doc.rate).slice(3) : '--:--.---');
  const source = input ? { rate: input.rate, nch: input.nch, info: '32 bit float' } : doc;
  drawDisplay(g, w, h, d, {
    time: clock(live ? live.frames / live.rate : doc && !input ? position() / doc.rate : 0),
    rate: source ? String(source.rate / 1000).replace('.', ',') : '--',
    bits: source?.info.match(/^\d+/)?.[0] ?? '--',
    float: !!source?.info.includes('float'),
    nch: source?.nch,
    length: live ? clock(live.frames / live.rate).slice(3) : short(total()),
    selection: short(sel[1] - sel[0]),
  });
}

// ---------- spettro ----------

let measured = null, measuring = 0, tail = null; // misura da fermi; ultimi campioni dell'ingresso

function drawSpectrum() {
  if ($('spec').hidden) return;
  const pick = (ch) => (chan >= 0 && !input ? [ch[chan]] : ch.slice(0, 2));
  if (playing && loaded) {
    const size = fftSize(doc.rate), end = Math.floor(position()) - playing.a, from = Math.max(0, end - size);
    if (end - from > 256) spectrum.set(powers(pick(loaded.data).map((x) => x.subarray(from, end)), size), doc.rate, size, true);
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
  if (p.segs !== doc.segs || p.a !== a || p.b !== b || p.cv.width !== w || p.cv.height !== h) {
    p.cv.width = w; p.cv.height = h; // cambiando misura si cancella anche
    paint(p.cv.getContext('2d'));
    Object.assign(p, { segs: doc.segs, a, b });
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
    for (let c = 0; c < doc.nch; c++) drawWave(pg, w, (h / doc.nch) * c, h / doc.nch, c, view[0], view[1]);
  });
  if (hasSel()) {
    g.fillStyle = 'rgba(90,150,255,.28)';
    g.fillRect(xOf(sel[0], w), chan === 1 ? h / 2 : 0, Math.max(1, xOf(sel[1], w) - xOf(sel[0], w)), chan < 0 ? h : h / 2);
  }
  if (doc.nch === 2) {
    if (chan >= 0) { g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(0, chan ? 0 : h / 2, w, h / 2); }
    g.fillStyle = '#343a44';
    g.fillRect(0, h / 2, w, d);
  }
  g.fillStyle = '#e8eaee';
  if (!hasSel()) g.fillRect(xOf(sel[0], w), 0, d, h);
  if (playing || paused) { g.fillStyle = '#ffcc4d'; g.fillRect(xOf(position(), w), 0, 2 * d, h); }

  for (const m of doc.marks) flag(g, xOf(m.at, w), h, d, m.name);

  const n = Math.max(1, total());
  cached('over', og, ow, oh, 0, n, (pg) => drawWave(pg, ow, 0, oh, 0, 0, n));
  og.fillStyle = '#ff9f1a';
  for (const m of doc.marks) og.fillRect((m.at / n) * ow, 0, 2 * d, oh);
  og.fillStyle = 'rgba(90,150,255,.35)';
  og.fillRect((sel[0] / n) * ow, 0, ((sel[1] - sel[0]) / n) * ow, oh);
  og.strokeStyle = '#e8eaee';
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
  $('mon').classList.toggle('on', !!input);
  $('mon').disabled = !!recording || opening;
  $('pause').disabled = !playing;
  $('stop').disabled = !playing && !paused && !input;
  $('rec').classList.toggle('on', !!recording);
  $('mark').disabled = !(live || (total() && !recording));
  $('mPrev').disabled = $('mNext').disabled = !!recording || !doc?.marks.length;
  $('recRate').disabled = !!input;
  $('empty').style.display = doc || recording ? 'none' : '';
  $('chans').hidden = !doc || doc.nch !== 2;
  for (const b of $('chans').children) b.classList.toggle('on', Number(b.dataset.ch) === chan);
  if (chan >= 0) $('trim').disabled = true; // accorcerebbe anche l'altro canale
  if (doc) {
    $('info').textContent = doc.name;
    for (const [id, n] of [['tStart', sel[0]], ['tEnd', sel[1]], ['tLen', sel[1] - sel[0]]]) $(id).textContent = `${time(n)} (${n})`;
    if (!playing) $('tPos').textContent = time(position());
  }
  draw();
}

function setView(a, b) {
  const n = Math.max(1, total());
  const len = Math.min(n, Math.max(Math.min(16, n), b - a));
  a = Math.max(0, Math.min(n - len, a));
  view = [a, a + len];
  draw();
}
const zoom = (f) => {
  const c = hasSel() ? (sel[0] + sel[1]) / 2 : sel[0] >= view[0] && sel[0] <= view[1] ? sel[0] : (view[0] + view[1]) / 2;
  const len = (view[1] - view[0]) * f;
  setView(c - len / 2, c + len / 2);
};

// ---------- tocco ----------

const fingers = new Map();
let drag = null, pinch = null;

const sampleAt = (x) => {
  const r = wave.getBoundingClientRect();
  return Math.round(Math.max(0, Math.min(total(), view[0] + ((x - r.left) / r.width) * (view[1] - view[0]))));
};

function startPinch() {
  const [a, b] = [...fingers.values()];
  pinch = { dist: Math.max(20, Math.abs(a - b)), mid: (a + b) / 2, view: [...view] };
}

wave.addEventListener('pointerdown', (e) => {
  if (!doc || recording) return;
  const hit = markAt(e);
  if (hit) return editMark(hit);
  wave.setPointerCapture(e.pointerId);
  fingers.set(e.pointerId, e.clientX);
  if (fingers.size === 2) { if (drag) sel = drag.before; drag = null; startPinch(); refresh(); return; }
  if (fingers.size > 2) return;
  const s = sampleAt(e.clientX), r = wave.getBoundingClientRect();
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
  } else if (drag) {
    if (Math.abs(e.clientX - drag.x) > 6) drag.moved = true;
    if (!drag.moved) return;
    const s = sampleAt(e.clientX);
    sel = [Math.min(s, drag.anchor), Math.max(s, drag.anchor)];
    refresh();
  }
});

for (const type of ['pointerup', 'pointercancel']) {
  wave.addEventListener(type, (e) => {
    fingers.delete(e.pointerId);
    if (type === 'pointerup' && drag && !drag.moved) seek(sel[0]);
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
  const p = playing.offset + (ctx.currentTime - playing.t0) * doc.rate;
  return playing.a + Math.max(0, node.loop ? p % len : Math.min(p, len));
}

function halt() { // ferma il suono senza toccare lo stato dei tasti
  if (!playing) return;
  playing = null;
  node.onended = null;
  node.stop();
}

function stop() {
  if (!playing && !paused) return;
  halt();
  paused = null;
  loaded = null;
  spectrum.reset();
  measured = null;
  meter.rest();
  refresh();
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
  // saltando o riprendendo nello stesso tratto non si ricopia l'audio
  if (!loaded || loaded.segs !== doc.segs || loaded.a !== a || loaded.b !== b || loaded.chan !== chan) {
    loaded = null;
    const data = render(doc.segs, doc.nch, a, b);
    if (chan >= 0) data[1 - chan].fill(0);
    const buf = ac.createBuffer(doc.nch, b - a, doc.rate);
    data.forEach((x, c) => buf.copyToChannel(x, c));
    loaded = { segs: doc.segs, a, b, chan, data, buf };
  }
  const { data, buf } = loaded;
  node = ac.createBufferSource();
  node.buffer = buf;
  node.loop = looping;
  node.connect(ac.destination);
  node.onended = () => stop();
  node.start(0, (pos - a) / doc.rate);
  playing = { a, b, offset: pos - a, t0: ac.currentTime };
  say(ac.sampleRate !== doc.rate ? `Ascolto convertito a ${ac.sampleRate} Hz dal dispositivo; il file resta a ${doc.rate} Hz.` : '');
  let last = pos - a;
  const current = playing;
  const tick = () => {
    if (playing !== current) return;
    const now = Math.floor(position()) - a;
    if (now !== last) {
      // i campioni passati dall'ultimo disegno, anche a cavallo del ciclo
      const from = now > last ? last : 0;
      meter.feed(data.map((x) => x.subarray(Math.max(from, now - doc.rate), now)), doc.rate);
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
  if (playing) pause();
  if (recording) finishRecording();
  else if (input) monitor();
  ctx?.close();
  ctx = null;
});

// ---------- registrazione ----------

let opening = false, frames = 0;

// Apre l'ingresso e muove i livelli, senza ancora registrare.
async function openInput() {
  if (input || opening) return input;
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) { say('Qui il microfono non è disponibile: apri il sito in Safari o Chrome.'); return null; }
  stop();
  opening = true;
  say('Chiedo il permesso per il microfono…');
  refresh();
  try {
    meter.reset();
    input = await startRecorder((data, rate, capturing) => {
      meter.feed(data, rate);
      if (capturing) {
        if (live) { liveFeed(data); draw(); }
        frames += data[0].length;
        $('tPos').textContent = `${Math.floor(frames / rate / 60)}:${((frames / rate) % 60).toFixed(1).padStart(4, '0')}`;
      }
      drawMeter();
      listen(data, rate);
    }, Number($('recRate').value) || undefined);
  } catch (e) {
    console.error(e);
    say(e.name === 'NotAllowedError' ? 'Permesso per il microfono negato.' : `Non riesco ad aprire l'ingresso: ${e.message || e.name}`);
  }
  opening = false;
  refresh();
  return input;
}

function inputInfo(r) {
  const device = !r.deviceRate ? 'il browser non dice la frequenza della scheda'
    : r.deviceRate === r.rate ? 'uguale alla scheda' : `la scheda lavora a ${r.deviceRate} Hz: l'audio viene convertito`;
  return `${r.rate} Hz (${device}), ${r.nch === 1 ? 'mono' : 'stereo'}`;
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

async function record() {
  if (recording) return finishRecording();
  if (opening) return;
  if (dirty && !confirm('La registrazione apre un file nuovo e le modifiche non esportate andranno perse. Continuo?')) return;
  stop();
  const r = await openInput();
  if (!r) return;
  recording = r;
  frames = 0;
  meter.reset(r.nch);
  live = { rate: r.rate, frames: 0, ch: Array.from({ length: r.nch }, () => []), marks: [] };
  r.start();
  refresh();
  say(`● Registro: ${inputInfo(r)}, 32 bit float. Tocca stop per finire.`);
  refresh();
}

async function finishRecording() {
  if (!input || recording !== input) return;
  const r = input;
  recording = {};
  const ch = await closeInput();
  const marks = live?.marks ?? [];
  live = null;
  recording = null;
  if (ch[0].length) {
    load({ ch, rate: r.rate }, `registrazione-${++takes}.wav`, '32 bit float');
    doc.marks = marks.filter((m) => m.at <= total());
    dirty = true;
    preferred = ['wav', '32f'];
    say(`Registrazione terminata: ${r.rate} Hz, ${r.nch === 1 ? 'mono' : 'stereo'}. Ricordati di esportarla.`);
  } else say('Non è arrivato nessun audio.');
  refresh();
}

// ---------- file ----------

function load(audio, name, info) {
  const len = audio.ch[0].length;
  doc = { marks: [], segs: [{ buf: makeBuf(audio.ch), start: 0, len }], rate: audio.rate, nch: audio.ch.length, name, info };
  sel = [0, 0]; view = [0, len]; undo = []; redo = []; paused = null; dirty = false;
  meter.reset(doc.nch);
  chan = -1;
}

async function open(file) {
  stop();
  say('Apertura in corso…');
  await new Promise((r) => setTimeout(r, 30));
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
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
    load(audio, file.name, info);
    doc.marks = readWavMarks(bytes).filter((m) => m.at <= total());
    // propone lo stesso formato e la stessa risoluzione del file aperto
    const type = /\.aiff?$|\.aifc$/i.test(file.name) ? 'aif' : /\.flac$/i.test(file.name) ? 'flac' : /\.mp3$/i.test(file.name) ? 'mp3' : 'wav';
    const depth = type === 'mp3' ? '320' : audio.float || audio.bits === 32 ? (type === 'flac' ? '24' : '32f') : audio.bits === 16 ? '16' : '24';
    preferred = [type, depth];
    say();
  } catch (e) {
    console.error(e);
    say(`Non riesco ad aprire ${file.name}: ${e.message || 'formato non riconosciuto'}`);
  }
  refresh();
}

const QUALITY = {
  wav: [['32f', '32 bit float'], ['24', '24 bit'], ['16', '16 bit']],
  aif: [['32f', '32 bit float'], ['24', '24 bit'], ['16', '16 bit']],
  flac: [['24', '24 bit'], ['16', '16 bit']],
  mp3: [['320', '320 kbit/s'], ['256', '256 kbit/s'], ['192', '192 kbit/s'], ['128', '128 kbit/s']],
};
const mp3Rate = (r) => ([32000, 44100, 48000].includes(r) ? r : r % 11025 === 0 ? 44100 : 48000);

function fillQuality(value) {
  const list = QUALITY[$('xType').value];
  $('xDepth').replaceChildren(...list.map(([v, label]) => new Option(label, v)));
  if (list.some(([v]) => v === value)) $('xDepth').value = value;
  $('xNote').textContent = $('xType').value !== 'mp3' ? `Frequenza: ${doc.rate} Hz${doc.marks.length && $('xType').value !== 'wav' ? '. I marker si salvano solo nel WAV.' : ''}`
    : `Frequenza: ${mp3Rate(doc.rate)} Hz${mp3Rate(doc.rate) !== doc.rate ? ' (convertita)' : ''}. Codificatore LAME, licenza LGPL: lame.sourceforge.net`;
}

function askExport() {
  $('xType').value = preferred[0];
  fillQuality(preferred[1]);
  $('xdlg').returnValue = '';
  $('xdlg').showModal();
}
$('xType').addEventListener('change', () => fillQuality($('xDepth').value));
$('xdlg').addEventListener('close', () => {
  if ($('xdlg').returnValue !== 'ok') return;
  preferred = [$('xType').value, $('xDepth').value];
  save();
});

async function resample(audio, rate) {
  if (audio.rate === rate) return audio;
  const nch = audio.ch.length;
  const ac = new OfflineAudioContext(nch, Math.round((audio.ch[0].length * rate) / audio.rate), rate);
  const buf = ac.createBuffer(nch, audio.ch[0].length, audio.rate);
  audio.ch.forEach((x, c) => buf.copyToChannel(x, c));
  const source = ac.createBufferSource();
  source.buffer = buf;
  source.connect(ac.destination);
  source.start();
  const out = await ac.startRendering();
  return { rate, ch: Array.from({ length: nch }, (_, c) => out.getChannelData(c)) };
}

async function save() {
  say('Preparo il file…');
  await new Promise((r) => setTimeout(r, 30));
  try {
    const [type, depth] = preferred;
    const audio = { rate: doc.rate, ch: render(doc.segs, doc.nch) };
    const bytes = type === 'mp3'
      ? encodeMp3(await resample(audio, mp3Rate(doc.rate)), Number(depth), lamejs)
      : type === 'wav' ? wavWithMarks(encodeWav(audio, depth), doc.marks)
      : { aif: encodeAiff, flac: encodeFlac }[type](audio, depth);
    const filename = `${doc.name.replace(/\.[^.]*$/, '')}-modificato.${type}`;
    if (downloads) {
      // la pagina ospitata non può salvare file audio di questi tipi, ma ZIP sì
      const zip = `${filename}.zip`;
      await downloads.save({ filename: zip, data: new Blob([zipStore(filename, bytes)]) });
      say(`Salvato ${zip}. In File, toccalo per estrarre ${filename}.`);
    } else {
      const file = new File([bytes], filename);
      const installed = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
      if (installed && navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file] });
          dirty = false;
          return say(`Fatto: ${filename}`);
        } catch (e) {
          if (e.name === 'AbortError') return say('Salvataggio annullato.');
        }
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([bytes]));
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      say(`Esportazione richiesta: ${filename}`);
    }
    dirty = false;
  } catch (e) {
    console.error(e);
    say(`Esportazione non riuscita: ${e.code === 'declined' ? 'salvataggio annullato' : e.message || e.code}`);
  }
}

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
  if (wasAll) setView(0, total());
  else setView(sel[0] - len / 2, sel[0] + len / 2);
  say();
  refresh();
}

function history(from, to) {
  if (!from.length) return;
  stop();
  dirty = true;
  const wasAll = view[0] === 0 && view[1] >= total();
  to.push({ segs: doc.segs, sel, marks: doc.marks });
  ({ segs: doc.segs, sel, marks: doc.marks } = from.pop());
  if (wasAll) setView(0, total());
  else setView(view[0], view[1]);
  refresh();
}

function apply(name, arg) {
  // senza selezione, l'effetto vale per tutto il file
  const [a, b] = hasSel() ? sel : [0, total()];
  try {
    const data = render(doc.segs, doc.nch, a, b);
    effects[name](chan < 0 || name === 'swap' ? data : [data[chan]], arg);
    commit(splice(doc.segs, a, b, [{ buf: makeBuf(data), start: 0, len: b - a }]), [...sel]);
  } catch (e) {
    console.error(e);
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

function paste() {
  if (clip.rate !== doc.rate) return say('Gli appunti hanno una frequenza diversa da questo file: non posso incollare.');
  const n = lengthOf(clip.segs);
  if (chan >= 0) { // sovrascrive quel canale, senza spostare l'altro
    const a = sel[0], b = Math.min(total(), hasSel() ? Math.min(sel[1], a + n) : a + n);
    if (b <= a) return say('Il cursore è alla fine del file.');
    const data = render(doc.segs, doc.nch, a, b);
    const source = render(clip.segs, clip.nch, 0, b - a);
    data[chan].set(source[clip.nch === 1 ? 0 : chan]);
    return commit(splice(doc.segs, a, b, [{ buf: makeBuf(data), start: 0, len: b - a }]), [a, b]);
  }
  let segs = clip.segs;
  if (clip.nch === 1 && doc.nch === 2) { // un canale solo va su entrambi
    const [x] = render(clip.segs, 1);
    segs = [{ buf: makeBuf([x, x]), start: 0, len: n }];
  } else if (clip.nch !== doc.nch) return say('Gli appunti hanno un numero di canali diverso: scegli L o R per incollare.');
  commit(splice(doc.segs, sel[0], sel[1], segs), [sel[0], sel[0] + n], shiftMarks(doc.marks, sel[0], sel[1], n));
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
  sDown: () => nudge(0, -1),
  sUp: () => nudge(0, 1),
  eDown: () => nudge(1, -1),
  eUp: () => nudge(1, 1),
  export: askExport,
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
  zin: () => zoom(0.5),
  zout: () => zoom(2),
  zsel: () => setView(sel[0], sel[1]),
  zall: () => setView(0, total()),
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
for (const [id, fn] of Object.entries(actions)) $(id)?.addEventListener('click', fn);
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

// ---------- generatore ----------

let made = 0;

function askGenerate() {
  const places = doc ? [['insert', 'Inserisci al cursore'], ...(hasSel() ? [['fill', 'Riempi la selezione']] : []), ['append', 'Aggiungi in fondo al file'], ['new', 'File nuovo']] : [['new', 'File nuovo']];
  $('gDest').replaceChildren(...places.map(([v, label]) => new Option(label, v)));
  if (hasSel()) $('gDest').value = 'fill';
  if (doc) { $('gRate').value = String(doc.rate); if (!$('gRate').value) $('gRate').value = '48000'; }
  else if (!made) $('gRate').value = '48000';
  fillGenerate();
  $('gdlg').returnValue = '';
  $('gdlg').showModal();
}
function fillGenerate() {
  const show = (id, on) => { $(id).style.display = on ? '' : 'none'; };
  show('gFreqRow', ['sine', 'square', 'triangle', 'saw'].includes($('gType').value));
  show('gLevelRow', $('gType').value !== 'silence');
  show('gSecsRow', $('gDest').value !== 'fill');
  $('gNewRow').style.display = $('gDest').value === 'new' ? 'flex' : 'none';
}
$('gType').addEventListener('change', fillGenerate);
$('gDest').addEventListener('change', fillGenerate);
$('gdlg').addEventListener('close', () => {
  if ($('gdlg').returnValue !== 'ok') return;
  const num = (id) => parseFloat($(id).value.replace(',', '.'));
  const type = $('gType').value, dest = $('gDest').value, fresh = dest === 'new';
  const rate = fresh ? Number($('gRate').value) : doc.rate, nch = fresh ? Number($('gCh').value) : doc.nch;
  const freq = num('gFreq'), db = type === 'silence' ? 0 : num('gLevel');
  const n = dest === 'fill' ? sel[1] - sel[0] : Math.round(num('gSecs') * rate);
  if ($('gFreqRow').style.display !== 'none' && !(freq > 0 && freq < rate / 2)) return say(`Scrivi una frequenza sotto ${rate / 2} Hz.`);
  if (!(db <= 0 && db >= -120)) return say('Scrivi un livello in dB tra −120 e 0.');
  if (!(n >= 1)) return say('Scrivi una durata maggiore di zero.');
  if (n * nch > 120e6) return say(`Troppo lungo: con queste impostazioni si arriva a ${Math.floor(120e6 / nch / rate)} secondi.`);
  if (fresh && dirty && !confirm('Si apre un file nuovo e le modifiche non esportate andranno perse. Continuo?')) return;
  stop();
  try {
    const one = () => generate(type, { rate, n, freq, level: 10 ** (db / 20) });
    const first = one(), noise = ['white', 'pink', 'brown'].includes(type);
    // rumore: indipendente su ogni canale; forme d'onda: uguali
    const ch = Array.from({ length: nch }, (_, c) => (c && noise ? one() : c ? first.slice() : first));
    if (fresh) {
      load({ rate, ch }, `generato-${++made}.wav`, '32 bit float');
      preferred = ['wav', '32f'];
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
  if (e.target.files[0]) open(e.target.files[0]);
  e.target.value = '';
});
addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  if (e.key.toLowerCase() === 'm' && !e.metaKey && !e.ctrlKey) return addMark();
  if (!doc || recording) return;
  if (e.code === 'Space') { e.preventDefault(); if (playing) pause(); else play(); }
  const k = e.key.toLowerCase();
  const id = e.metaKey || e.ctrlKey
    ? { z: e.shiftKey ? 'redo' : 'undo', x: 'cut', c: 'copy', v: 'paste', a: 'all' }[k]
    : { backspace: 'del', delete: 'del' }[k];
  if (id) { e.preventDefault(); if ($(id) ? !$(id).disabled : id === 'all' || hasSel()) actions[id](); }
});
new ResizeObserver(draw).observe($('main'));
addEventListener('beforeunload', (e) => { if (dirty || recording) e.preventDefault(); });
// copia locale dell'app, per usarla senza internet
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
refresh();
