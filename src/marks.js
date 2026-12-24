// Marker: posizioni in campioni con un nome. Qui lo spostamento dopo le
// modifiche e la lettura/scrittura nel formato "cue" dei file WAV.

// L'intervallo [a, b) è stato sostituito da n campioni.
function shiftMarks(marks, a, b, n) {
  return marks.map((m) => {
    if (m.at < a) return m;
    if (m.at >= b) return { ...m, at: m.at + n - (b - a) };
    return n === b - a ? m : { ...m, at: a };
  });
}

// Aggiunge in coda a un WAV i blocchi "cue " e "LIST adtl".
function wavWithMarks(wav, marks) {
  if (!marks.length) return wav;
  const text = new TextEncoder();
  const labels = marks.map((m) => text.encode(m.name));
  const cueSize = 4 + 24 * marks.length;
  const listSize = 4 + labels.reduce((n, l) => n + 8 + ((4 + l.length + 1 + 1) & ~1), 0);
  const u8 = new Uint8Array(wav.length + 8 + cueSize + 8 + listSize);
  u8.set(wav);
  const dv = new DataView(u8.buffer);
  let o = wav.length;
  const str = (s) => { for (const c of s) u8[o++] = c.charCodeAt(0); };
  const u32 = (v) => { dv.setUint32(o, v, true); o += 4; };
  str('cue '); u32(cueSize); u32(marks.length);
  marks.forEach((m, i) => { u32(i + 1); u32(m.at); str('data'); u32(0); u32(0); u32(m.at); });
  str('LIST'); u32(listSize); str('adtl');
  labels.forEach((l, i) => {
    str('labl'); u32(4 + l.length + 1); u32(i + 1);
    u8.set(l, o);
    o += (l.length + 1 + 1) & ~1; // terminatore e allineamento
  });
  dv.setUint32(4, u8.length - 8, true);
  return u8;
}

function readWavMarks(u8) {
  const tag = (o) => String.fromCharCode(...u8.subarray(o, o + 4));
  if (u8.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return [];
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const points = new Map(), names = new Map();
  for (let o = 12; o + 8 <= u8.length; ) {
    const id = tag(o), size = dv.getUint32(o + 4, true), end = Math.min(u8.length, o + 8 + size);
    if (id === 'cue ') {
      for (let p = o + 12; p + 24 <= end; p += 24) points.set(dv.getUint32(p, true), dv.getUint32(p + 20, true));
    }
    if (id === 'LIST' && tag(o + 8) === 'adtl') {
      for (let p = o + 12; p + 12 <= end; ) {
        const len = dv.getUint32(p + 4, true);
        if (tag(p) === 'labl') names.set(dv.getUint32(p + 8, true), new TextDecoder().decode(u8.subarray(p + 12, p + 8 + len)).replace(/\0+$/, ''));
        p += 8 + len + (len & 1);
      }
    }
    o += 8 + size + (size & 1);
  }
  return [...points].map(([id, at], i) => ({ at, name: names.get(id) || `M${i + 1}` })).sort((x, y) => x.at - y.at);
}

if (typeof module !== 'undefined') module.exports = { shiftMarks, wavWithMarks, readWavMarks };
