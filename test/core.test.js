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
  fs.writeFileSync(z, core.zipStore('prova è.flac', data));
  const got = execFileSync('python3', ['-c', 'import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;sys.stdout.buffer.write(z.read("prova è.flac"))', z]);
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
