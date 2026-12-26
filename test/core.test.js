const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const core = require('../src/core.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-'));
const ff = (args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
const load = (f) => core.decodeFile(new Uint8Array(fs.readFileSync(f)));

// Campioni di riferimento: lo stesso file decodificato da ffmpeg in float.
function reference(f) {
  const out = path.join(dir, 'ref.raw');
  ff(['-i', f, '-f', 'f32le', '-c:a', 'pcm_f32le', out]);
  const b = fs.readFileSync(out);
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
}
function same(audio, f, label) {
  const ref = reference(f), nch = audio.ch.length;
  assert.strictEqual(audio.ch[0].length * nch, ref.length, label + ': lunghezza');
  for (let c = 0; c < nch; c++) for (let i = 0; i < audio.ch[0].length; i++) {
    if (audio.ch[c][i] !== ref[i * nch + c]) assert.fail(`${label}: canale ${c}, campione ${i}: ${audio.ch[c][i]} != ${ref[i * nch + c]}`);
  }
}

const sources = {
  // rumore + seno: costringe il FLAC a usare LPC e stereo differenziale
  stereo: "aevalsrc='0.5*sin(2*PI*997*t)+0.05*random(0)|0.5*sin(2*PI*997*t)+0.05*random(1)':s=192000:d=0.5",
  noise: "aevalsrc='random(0)*2-1|random(1)*2-1':s=96000:d=0.3",
  mono: "aevalsrc='0.3*sin(2*PI*50*t)':s=44100:d=1",
  silence: 'anullsrc=r=48000:cl=stereo,atrim=duration=0.2',
};

for (const [name, src] of Object.entries(sources)) {
  for (const [codec, ext] of [['pcm_s16le', 'wav'], ['pcm_s24le', 'wav'], ['pcm_s32le', 'wav'], ['pcm_f32le', 'wav'], ['pcm_s16be', 'aiff'], ['pcm_s24be', 'aiff']]) {
    test(`${ext} ${codec} ${name}`, () => {
      const f = path.join(dir, `${name}-${codec}.${ext}`);
      ff(['-f', 'lavfi', '-i', src, '-c:a', codec, f]);
      same(load(f), f, codec);
    });
  }
  for (const [fmt, extra] of [['s16', []], ['s32', ['-strict', 'experimental']]]) {
    for (const level of [0, 5, 12]) {
      test(`flac ${fmt} livello ${level} ${name}`, () => {
        const f = path.join(dir, `${name}-${fmt}-${level}.flac`);
        ff(['-f', 'lavfi', '-i', src, '-sample_fmt', fmt, ...extra, '-compression_level', String(level), f]);
        same(load(f), f, 'flac');
      });
    }
  }
}

test('esportazione WAV leggibile da ffmpeg e senza perdite', () => {
  const f = path.join(dir, 'x.wav');
  ff(['-f', 'lavfi', '-i', sources.stereo, '-c:a', 'pcm_f32le', f]);
  const audio = load(f);
  for (const format of ['32f', '24', '16']) {
    const out = path.join(dir, `out-${format}.wav`);
    fs.writeFileSync(out, core.encodeWav(audio, format));
    const back = load(out);
    same(back, out, format);
    assert.strictEqual(back.rate, 192000);
    const tol = format === '32f' ? 0 : format === '24' ? 2 ** -23 : 2 ** -14;
    for (let i = 0; i < audio.ch[0].length; i++) assert.ok(Math.abs(back.ch[0][i] - audio.ch[0][i]) <= tol);
    // un secondo giro non cambia più nulla
    assert.deepStrictEqual(core.encodeWav(back, format), new Uint8Array(fs.readFileSync(out)));
  }
});

test('montaggio: taglia, incolla, estremi, effetti', () => {
  const x = Float32Array.from({ length: 2000 }, (_, i) => i / 2000);
  const segs = [{ buf: core.makeBuf([x]), start: 0, len: 2000 }];
  const cut = core.splice(segs, 500, 700);
  assert.strictEqual(core.lengthOf(cut), 1800);
  assert.strictEqual(core.render(cut, 1)[0][500], x[700]);
  const back = core.splice(cut, 500, 500, core.slice(segs, 500, 700));
  assert.deepStrictEqual(core.render(back, 1)[0], x);
  assert.deepStrictEqual(core.range(cut, 0, 3, 1500), [x[3], x[1699]]);
  const d = [Float32Array.from([0.25, -0.5, 0.1])];
  core.effects.normalize(d, 0);
  assert.strictEqual(core.peakOf(d), 1);
  core.effects.fadeIn(d);
  assert.strictEqual(d[0][0], 0);
});

for (const [name, src] of Object.entries(sources)) {
  for (const [kind, format, ext] of [['encodeAiff', '16', 'aif'], ['encodeAiff', '24', 'aif'], ['encodeAiff', '32f', 'aif'], ['encodeFlac', '16', 'flac'], ['encodeFlac', '24', 'flac']]) {
    test(`esporta ${ext} ${format} ${name}`, () => {
      const f = path.join(dir, `src-${name}.wav`);
      ff(['-f', 'lavfi', '-i', src, '-c:a', format === '16' ? 'pcm_s16le' : format === '24' ? 'pcm_s24le' : 'pcm_f32le', f]);
      const audio = load(f), out = path.join(dir, `e-${name}-${format}.${ext}`);
      fs.writeFileSync(out, core[kind](audio, format));
      // nessun errore nemmeno sui codici di controllo
      execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-err_detect', 'crccheck+explode', '-i', out, '-f', 'null', '-']);
      const back = load(out);
      assert.strictEqual(back.rate, audio.rate);
      same(back, out, 'riletto');
      assert.deepStrictEqual(back.ch, audio.ch);
    });
  }
}

test('curve di fade e ZIP', () => {
  for (const f of Object.values(core.CURVES)) {
    assert.ok(Math.abs(f(0)) < 1e-12 && Math.abs(f(1) - 1) < 1e-12);
  }
  const z = path.join(dir, 'a.zip'), data = Uint8Array.from({ length: 5000 }, (_, i) => i % 251);
  fs.writeFileSync(z, core.zipStore([['primo.wav', data.slice(0, 77)], ['prova è.flac', data], ['terzo.wav', new Uint8Array(3)]]));
  const got = execFileSync('python3', ['-c', 'import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None and len(z.namelist())==3;sys.stdout.buffer.write(z.read("prova è.flac"))', z]);
  assert.deepStrictEqual(new Uint8Array(got), data);
});

test('DC offset, inversione di fase, livello medio', () => {
  const x = Float32Array.from({ length: 1000 }, (_, i) => 0.25 + (i % 2 ? 0.5 : -0.5));
  const d = [x.slice()];
  core.effects.dcOffset(d);
  assert.ok(Math.abs(d[0].reduce((a, b) => a + b, 0)) < 1e-6);
  core.effects.invert(d);
  assert.strictEqual(d[0][0], 0.5);
  const segs = [{ buf: core.makeBuf([x]), start: 0, len: 1000 }];
  const direct = Math.sqrt(x.slice(3, 900).reduce((a, v) => a + v * v, 0) / 897);
  assert.ok(Math.abs(core.rmsRange(segs, 0, 3, 900) - direct) < 1e-9);
});

test('filtri passa-alto e passa-basso', () => {
  const rate = 48000;
  const sine = (f) => Float32Array.from({ length: rate }, (_, i) => Math.sin((2 * Math.PI * f * i) / rate));
  const level = (type, slope, f) => {
    const d = [sine(f)];
    core.effects.filter(d, { type, freq: 1000, slope, rate });
    const tail = d[0].subarray(rate / 2);
    return 10 * Math.log10((2 * tail.reduce((a, v) => a + v * v, 0)) / tail.length);
  };
  for (const [type, pass, cut] of [['low', 100, 8000], ['high', 8000, 125]]) {
    assert.ok(Math.abs(level(type, 24, pass)) < 0.1);
    assert.ok(Math.abs(level(type, 12, 1000) + 3) < 0.1);
    assert.ok(level(type, 12, cut) < -35 && level(type, 24, cut) < -70);
  }
});

test('esporta MP3 leggibile', () => {
  const lib = new Function(fs.readFileSync(path.join(__dirname, '../vendor/lame.min.js'), 'utf8') + ';return lamejs;')();
  const x = Float32Array.from({ length: 44100 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 44100));
  const out = path.join(dir, 'a.mp3');
  fs.writeFileSync(out, core.encodeMp3({ rate: 44100, ch: [x, x] }, 320, lib));
  const ref = reference(out);
  assert.ok(Math.abs(ref.length / 2 - 44100) < 3000);
  assert.ok(Math.abs(core.peakOf([ref]) - 0.5) < 0.03);
});

test('marker: spostamento e salvataggio nel WAV', () => {
  const m = require('../src/marks.js');
  const marks = [{ at: 10, name: 'inizio' }, { at: 500, name: 'è qui' }, { at: 900, name: 'M3' }];
  assert.deepStrictEqual(m.shiftMarks(marks, 100, 600, 0).map((x) => x.at), [10, 100, 400]);
  assert.deepStrictEqual(m.shiftMarks(marks, 100, 100, 50).map((x) => x.at), [10, 550, 950]);
  const audio = { rate: 48000, ch: [new Float32Array(1000).fill(0.25)] };
  for (const format of ['16', '24', '32f']) {
    const out = path.join(dir, `m-${format}.wav`);
    fs.writeFileSync(out, m.wavWithMarks(core.encodeWav(audio, format), marks));
    assert.deepStrictEqual(m.readWavMarks(new Uint8Array(fs.readFileSync(out))), marks);
    assert.strictEqual(load(out).ch[0].length, 1000);
    assert.strictEqual(reference(out).length, 1000);
  }
});

const { generate } = require('../src/generate.js');
const { powers, fftSize } = require('../src/spectrum.js');
const dB = (p) => 10 * Math.log10(p);

test('spettro: frequenza e livello di una sinusoide', () => {
  for (const rate of [48000, 192000]) {
    const size = fftSize(rate), bin = Math.round((1000 * size) / rate), freq = (bin * rate) / size;
    const x = generate('sine', { rate, n: size, freq, level: 0.5 });
    for (const ch of [[x], [x, x]]) {
      const p = powers(ch, size);
      assert.strictEqual(p.indexOf(Math.max(...p)), bin);
      assert.ok(Math.abs(dB(p[bin]) + 6.02) < 0.05, String(dB(p[bin])));
      assert.ok(dB(p[bin * 3]) < -100);
    }
  }
});

test('generatore: livelli, periodo e pendenza dei rumori', () => {
  const rate = 48000, n = 480000;
  let seed = 1; // casuale ma sempre uguale
  const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  for (const type of ['sine', 'square', 'triangle', 'saw', 'sweep', 'white', 'pink', 'brown']) {
    const x = generate(type, { rate, n, freq: 440, level: 0.5, random });
    let top = 0, sum = 0;
    for (const v of x) { top = Math.max(top, Math.abs(v)); sum += v; }
    assert.ok(top <= 0.5 && top > 0.49, `${type} ${top}`);
    if (type !== 'brown') assert.ok(Math.abs(sum / n) < 0.01, `${type} media ${sum / n}`);
  }
  // potenza per Hz: bianco piatto, rosa −3 dB/ottava, marrone −6 dB/ottava
  for (const [type, slope] of [['white', 0], ['pink', -3], ['brown', -6]]) {
    const x = generate(type, { rate, n, random }), total = new Float64Array(4097);
    for (let i = 0; i + 8192 <= n; i += 8192) powers([x.subarray(i, i + 8192)], 8192).forEach((v, k) => { total[k] += v; });
    const band = (f) => { let s = 0, c = 0; for (let k = Math.round(f / 1.2 / 5.859); k < (f * 1.2) / 5.859; k++) { s += total[k]; c++; } return dB(s / c); };
    const octaves = Math.log2(8000 / 125), got = (band(8000) - band(125)) / octaves;
    assert.ok(Math.abs(got - slope) < 0.5, `${type} ${got}`);
    if (type === 'pink') for (const f of [250, 500, 1000, 2000, 4000]) assert.ok(Math.abs(band(f) - band(125) + 3 * Math.log2(f / 125)) < 1.5, `rosa ${f}`);
  }
  // quadra: niente aliasing vistoso
  const p = powers([generate('square', { rate, n: 8192, freq: 5000, level: 1 })], 8192);
  assert.ok(dB(p[Math.round((3000 * 8192) / rate)]) < -30);
});

test('scambio canali e curva a punti', () => {
  const ch = [new Float32Array([1, 2]), new Float32Array([3, 4])];
  core.effects.swap(ch);
  assert.deepStrictEqual(ch.map((x) => [...x]), [[3, 4], [1, 2]]);
  const points = [[0, 0], [0.2, 0.7], [0.6, 0.7], [1, 1]], f = core.through(points);
  for (const [x, y] of points) assert.ok(Math.abs(f(x) - y) < 1e-9);
  for (let x = 0, last = 0; x <= 1; x += 0.01) { assert.ok(f(x) >= last - 1e-9); last = f(x); }
  const x = [new Float32Array(1001).fill(1)];
  core.effects.envelope(x, points);
  assert.ok(x[0][0] === 0 && Math.abs(x[0][200] - 0.7) < 1e-6 && x[0][1000] === 1);
});

const dsp = require('../src/dsp.js');
const strongest = (x, rate) => {
  const p = powers([x.subarray(x.length / 4 | 0, (x.length / 4 | 0) + 8192)], 8192), k = p.indexOf(Math.max(...p));
  return [(k * rate) / 8192, dB(p[k])];
};

test('tempo: durata, tono e stereo', () => {
  const rate = 48000, n = 96000, L = generate('sine', { rate, n, freq: 440, level: 0.5 });
  for (const rhythm of [false, true]) {
    const same = dsp.stretch([L], { ratio: 1, rhythm }, rate)[0];
    for (let i = 0; i < n; i += 7) assert.ok(Math.abs(same[i] - L[i]) < 1e-4, `identico ${rhythm} ${i}`);
    for (const ratio of [0.6, 1.37, 2]) {
      const [a, b] = dsp.stretch([L, L.map((v) => -v)], { ratio, rhythm }, rate);
      assert.strictEqual(a.length, Math.round(n * ratio));
      const [f, level] = strongest(a, rate);
      assert.ok(Math.abs(f - 440) < 6 && Math.abs(level + 6) < 1.6, `${rhythm} ${ratio}: ${f} ${level}`);
      for (let i = 0; i < a.length; i += 11) assert.ok(Math.abs(a[i] + b[i]) < 1e-5);
    }
  }
});

test('tono: semitoni a durata uguale', () => {
  const rate = 48000, n = 96000, x = generate('sine', { rate, n, freq: 440, level: 0.5 });
  for (const rhythm of [false, true]) for (const semitones of [12, -5, 3]) {
    const [y] = dsp.pitch([x], { semitones, rhythm }, rate);
    const [f, level] = strongest(y, rate);
    assert.strictEqual(y.length, n);
    assert.ok(Math.abs(f - 440 * 2 ** (semitones / 12)) < 6 && Math.abs(level + 6) < 1.6, `${rhythm} ${semitones}: ${f} ${level}`);
  }
});

test('riduzione del rumore: toglie il fondo e lascia il suono', () => {
  const rate = 48000, n = 144000, x = generate('white', { rate, n, level: 0.02 }), tone = generate('sine', { rate, n: 72000, freq: 1000, level: 0.5 });
  for (let i = 0; i < 72000; i++) x[72000 + i] += tone[i];
  const [y] = dsp.denoise([x], { noise: [x.slice(0, 48000)], db: 20 }, rate);
  const rms = (v, a, b) => { let s = 0; for (let i = a; i < b; i++) s += v[i] ** 2; return Math.sqrt(s / (b - a)); };
  const cut = 20 * Math.log10(rms(y, 10000, 60000) / rms(x, 10000, 60000));
  assert.ok(cut < -15, `fondo ${cut} dB`);
  let error = 0;
  for (let i = 20000; i < 60000; i++) error += (y[72000 + i] - tone[i]) ** 2;
  assert.ok(20 * Math.log10(Math.sqrt(error / 40000) / 0.354) < -35, 'suono alterato');
});

test('attacchi: trova i colpi al posto giusto', () => {
  for (const rate of [44100, 192000]) {
    const at = [0.02, 0.5, 0.75, 1.25, 1.5].map((t) => Math.round(t * rate)), x = new Float32Array(2 * rate);
    at.forEach((p, k) => { for (let i = 0; i < 0.2 * rate; i++) x[p + i] += (0.9 - 0.12 * k) * Math.exp(-i / (0.04 * rate)) * (k % 2 ? 2 * Math.random() - 1 : Math.sin((2 * Math.PI * 90 * i) / rate + 1)); });
    const got = dsp.onsets([x], { sensitivity: 0.6 }, rate);
    assert.strictEqual(got.length, at.length, `${rate}: ${got.map((g) => g / rate)}`);
    got.forEach((g, k) => assert.ok(Math.abs(g - at[k]) < 0.004 * rate, `${g / rate}`));
  }
});

// ---------- conversione ----------

// Ampiezza della sinusoide a frequenza f, e quanto resta togliendola (in dB sotto il fondo scala).
function tone(x, f, rate, from, to) {
  let s = 0, c = 0, ss = 0, cc = 0, sc = 0;
  for (let i = from; i < to; i++) { const a = Math.sin((2 * Math.PI * f * i) / rate), b = Math.cos((2 * Math.PI * f * i) / rate); s += x[i] * a; c += x[i] * b; ss += a * a; cc += b * b; sc += a * b; }
  const det = ss * cc - sc * sc, A = (s * cc - c * sc) / det, B = (c * ss - s * sc) / det;
  let rest = 0;
  for (let i = from; i < to; i++) rest += (x[i] - A * Math.sin((2 * Math.PI * f * i) / rate) - B * Math.cos((2 * Math.PI * f * i) / rate)) ** 2;
  return [Math.hypot(A, B), 20 * Math.log10(Math.sqrt(rest / (to - from)) + 1e-12)];
}
for (const [from, to] of [[192000, 44100], [96000, 48000], [44100, 48000], [48000, 44100], [44100, 192000], [88200, 96000]]) {
  test(`frequenza ${from} -> ${to}`, () => {
    const n = from / 5, make = (f) => Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * f * i) / from));
    for (const f of [100, 997, 15000, 19000]) {
      const [y] = dsp.convert([make(f)], { to }, from), edge = Math.round(to * 0.02);
      assert.strictEqual(y.length, Math.round((n * to) / from));
      const [amp, rest] = tone(y, f, to, edge, y.length - edge);
      assert.ok(Math.abs(20 * Math.log10(amp / 0.5)) < 0.01, `${f} Hz: ampiezza ${amp}`);
      assert.ok(rest < -115, `${f} Hz: residuo ${rest.toFixed(1)} dB`);
    }
    if (to < from && from > 48000) { // sopra la metà della nuova frequenza non deve restare niente
      const [y] = dsp.convert([make(to * 0.5 + 1500)], { to }, from);
      const mid = y.subarray(Math.round(to * 0.02), y.length - Math.round(to * 0.02));
      assert.ok(20 * Math.log10(core.peakOf([mid])) < -110);
    }
  });
}
test('arrotonda a 16 e 24 bit', () => {
  for (const bits of [16, 24]) {
    const x = Float32Array.from({ length: 70000 }, (_, i) => Math.sin(i / 7) * 1.01), y = x.slice(), max = 2 ** (bits - 1);
    core.roundTo([y], bits);
    for (let i = 0; i < x.length; i++) {
      if (y[i] * max !== Math.round(y[i] * max)) assert.fail('non è un valore esatto');
      if (Math.abs(x[i]) < 0.99 && Math.abs(y[i] - x[i]) > 1.6 / max) assert.fail('troppo lontano');
    }
    // esportando non cambia più niente
    const back = core.decodeFile(core.encodeWav({ rate: 48000, ch: [y] }, String(bits)));
    assert.deepStrictEqual(back.ch[0], y);
  }
});
