// Formati audio e montaggio. Nessuna dipendenza dal browser, così si prova con Node.
// Un audio è { rate, bits, float, ch: [Float32Array, ...] }.

// ---------- lettura ----------

function ascii(u8, o, n) {
  return String.fromCharCode(...u8.subarray(o, o + n));
}

function pcmToFloat(dv, off, frames, nch, bits, float, little) {
  const bytes = bits / 8;
  const ch = Array.from({ length: nch }, () => new Float32Array(frames));
  for (let c = 0; c < nch; c++) {
    const out = ch[c];
    let p = off + c * bytes;
    const step = bytes * nch;
    for (let i = 0; i < frames; i++, p += step) {
      if (float) out[i] = bytes === 4 ? dv.getFloat32(p, little) : dv.getFloat64(p, little);
      else if (bits === 16) out[i] = dv.getInt16(p, little) / 32768;
      else if (bits === 24) {
        const b0 = dv.getUint8(p), b1 = dv.getUint8(p + 1), b2 = dv.getUint8(p + 2);
        const v = little ? b0 | (b1 << 8) | (b2 << 16) : b2 | (b1 << 8) | (b0 << 16);
        out[i] = ((v << 8) >> 8) / 8388608;
      } else if (bits === 32) out[i] = dv.getInt32(p, little) / 2147483648;
      else out[i] = little ? (dv.getUint8(p) - 128) / 128 : dv.getInt8(p) / 128; // 8 bit
    }
  }
  return ch;
}

function checkPcm(nch, rate, bits, float) {
  const ok = float ? bits === 32 || bits === 64 : [8, 16, 24, 32].includes(bits);
  if (!ok || nch < 1 || nch > 32 || !(rate > 0)) throw new Error('Formato PCM non supportato');
}

function decodeWav(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let o = 12, fmt = null, data = null, data64 = null;
  while (o + 8 <= u8.length) {
    const id = ascii(u8, o, 4);
    let size = dv.getUint32(o + 4, true);
    if (id === 'ds64') data64 = Number(dv.getBigUint64(o + 16, true));
    if (id === 'fmt ') {
      let tag = dv.getUint16(o + 8, true);
      if (tag === 0xfffe) tag = dv.getUint16(o + 32, true);
      fmt = { tag, nch: dv.getUint16(o + 10, true), rate: dv.getUint32(o + 12, true), align: dv.getUint16(o + 20, true), bits: dv.getUint16(o + 22, true) };
    }
    if (id === 'data') {
      if (size === 0xffffffff && data64 !== null) size = data64;
      data = { off: o + 8, size: Math.min(size, u8.length - o - 8) };
    }
    o += 8 + size + (size & 1);
  }
  if (!fmt || !data) throw new Error('File WAV incompleto');
  if (fmt.tag !== 1 && fmt.tag !== 3) throw new Error('WAV compresso non supportato');
  const float = fmt.tag === 3;
  const bits = (fmt.align / fmt.nch) * 8; // dimensione del contenitore
  checkPcm(fmt.nch, fmt.rate, bits, float);
  const frames = Math.floor(data.size / fmt.align);
  return { rate: fmt.rate, bits, float, ch: pcmToFloat(dv, data.off, frames, fmt.nch, bits, float, true) };
}

function read80(dv, o) { // numero a 80 bit usato da AIFF per la frequenza
  const exp = dv.getUint16(o) & 0x7fff;
  const hi = dv.getUint32(o + 2), lo = dv.getUint32(o + 6);
  return (hi * 2 ** 32 + lo) * 2 ** (exp - 16383 - 63);
}

function decodeAiff(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const aifc = ascii(u8, 8, 4) === 'AIFC';
  let o = 12, com = null, data = null;
  while (o + 8 <= u8.length) {
    const id = ascii(u8, o, 4), size = dv.getUint32(o + 4);
    if (id === 'COMM') {
      com = { nch: dv.getUint16(o + 8), frames: dv.getUint32(o + 10), bits: dv.getUint16(o + 14), rate: read80(dv, o + 16), type: aifc ? ascii(u8, o + 26, 4) : 'NONE' };
    }
    if (id === 'SSND') {
      const skip = dv.getUint32(o + 8);
      data = { off: o + 16 + skip, size: Math.min(size - 8 - skip, u8.length - o - 16 - skip) };
    }
    o += 8 + size + (size & 1);
  }
  if (!com || !data) throw new Error('File AIFF incompleto');
  const float = /^fl(32|64)$/i.test(com.type);
  if (!float && !['NONE', 'sowt', 'twos', 'in24', 'in32'].includes(com.type)) throw new Error('AIFF compresso non supportato');
  const bits = Math.ceil(com.bits / 8) * 8;
  checkPcm(com.nch, com.rate, bits, float);
  const frames = Math.min(com.frames, Math.floor(data.size / (com.nch * bits / 8)));
  return { rate: com.rate, bits, float, ch: pcmToFloat(dv, data.off, frames, com.nch, bits, float, com.type === 'sowt') };
}

// ---------- FLAC ----------

function decodeFlac(u8) {
  let o = 4, info = null;
  for (;;) {
    if (o + 4 > u8.length) throw new Error('File FLAC incompleto');
    const last = u8[o] & 0x80, type = u8[o] & 0x7f;
    const len = (u8[o + 1] << 16) | (u8[o + 2] << 8) | u8[o + 3];
    if (type === 0) {
      const b = o + 4;
      info = {
        rate: (u8[b + 10] << 12) | (u8[b + 11] << 4) | (u8[b + 12] >> 4),
        nch: ((u8[b + 12] >> 1) & 7) + 1,
        bits: (((u8[b + 12] & 1) << 4) | (u8[b + 13] >> 4)) + 1,
        total: (u8[b + 13] & 15) * 2 ** 32 + new DataView(u8.buffer, u8.byteOffset + b + 14, 4).getUint32(0),
      };
    }
    o += 4 + len;
    if (last) break;
  }
  if (!info) throw new Error('File FLAC senza intestazione');

  let pos = o * 8;
  const end = u8.length * 8;
  const bit = () => {
    const v = (u8[pos >>> 3] >>> (7 - (pos & 7))) & 1;
    pos++;
    return v;
  };
  // fino a 33 bit senza segno
  const read = (n) => {
    let v = 0;
    while (n > 0) {
      const avail = 8 - (pos % 8);
      const take = n < avail ? n : avail;
      v = v * (1 << take) + ((u8[Math.floor(pos / 8)] >>> (avail - take)) & ((1 << take) - 1));
      pos += take;
      n -= take;
    }
    return v;
  };
  const signed = (n) => {
    if (n === 0) return 0;
    const v = read(n);
    return v >= 2 ** (n - 1) ? v - 2 ** n : v;
  };

  const FIXED = [[], [1], [2, -1], [3, -3, 1], [4, -6, 4, -1]];

  function residual(buf, order, n) {
    const method = read(2);
    if (method > 1) throw new Error('FLAC non valido');
    const pbits = method ? 5 : 4, escape = method ? 31 : 15;
    const porder = read(4), parts = 1 << porder, psize = n >> porder;
    let i = order;
    for (let p = 0; p < parts; p++) {
      const k = read(pbits);
      const stop = (p + 1) * psize;
      if (k === escape) {
        const raw = read(5);
        while (i < stop) buf[i++] = signed(raw);
      } else {
        const m = 2 ** k;
        while (i < stop) {
          let q = 0;
          while (!bit()) {
            q++;
            if (pos > end) throw new Error('FLAC troncato');
          }
          const v = q * m + read(k);
          buf[i++] = v % 2 ? -(v + 1) / 2 : v / 2;
        }
      }
    }
  }

  function subframe(buf, n, bps) {
    read(1);
    const type = read(6);
    let wasted = 0;
    if (read(1)) {
      wasted = 1;
      while (!bit()) wasted++;
      bps -= wasted;
    }
    if (type === 0) buf.fill(signed(bps), 0, n);
    else if (type === 1) for (let i = 0; i < n; i++) buf[i] = signed(bps);
    else {
      let order, coef, shift = 0;
      if (type >= 8 && type <= 12) order = type - 8;
      else if (type >= 32) order = type - 31;
      else throw new Error('FLAC non valido');
      for (let i = 0; i < order; i++) buf[i] = signed(bps);
      if (type >= 32) {
        const prec = read(4) + 1;
        shift = signed(5);
        coef = [];
        for (let i = 0; i < order; i++) coef.push(signed(prec));
      } else coef = FIXED[order];
      residual(buf, order, n);
      const div = 2 ** shift;
      for (let i = order; i < n; i++) {
        let s = 0;
        for (let j = 0; j < order; j++) s += coef[j] * buf[i - 1 - j];
        buf[i] += Math.floor(s / div);
      }
    }
    if (wasted) {
      const m = 2 ** wasted;
      for (let i = 0; i < n; i++) buf[i] *= m;
    }
  }

  let cap = info.total || info.rate * 60;
  let out = Array.from({ length: info.nch }, () => new Float32Array(cap));
  let done = 0;
  const tmp = Array.from({ length: info.nch }, () => new Float64Array(65536));

  while (pos + 48 <= end && (!info.total || done < info.total)) {
    if (read(14) !== 0x3ffe) {
      if (done) break; // dati estranei in coda
      throw new Error('FLAC non valido');
    }
    read(2);
    const bsCode = read(4), srCode = read(4), assign = read(4), szCode = read(3);
    read(1);
    let first = read(8); // numero di trama, codificato come UTF-8
    while (first & 0x80 && first & 0x40) {
      read(8);
      first = (first << 1) & 0xff;
    }
    let n;
    if (bsCode === 1) n = 192;
    else if (bsCode <= 5) n = 576 << (bsCode - 2);
    else if (bsCode === 6) n = read(8) + 1;
    else if (bsCode === 7) n = read(16) + 1;
    else n = 256 << (bsCode - 8);
    if (srCode === 12) read(8);
    else if (srCode === 13 || srCode === 14) read(16);
    read(8); // CRC-8
    const bps = [info.bits, 8, 12, info.bits, 16, 20, 24, 32][szCode];
    const nch = assign < 8 ? assign + 1 : 2;
    if (nch !== info.nch) throw new Error('FLAC: numero di canali variabile');
    for (let c = 0; c < nch; c++) {
      const side = (assign === 8 && c === 1) || (assign === 9 && c === 0) || (assign === 10 && c === 1);
      subframe(tmp[c], n, bps + (side ? 1 : 0));
    }
    const [a, b] = tmp;
    if (assign === 8) for (let i = 0; i < n; i++) b[i] = a[i] - b[i];
    else if (assign === 9) for (let i = 0; i < n; i++) a[i] += b[i];
    else if (assign === 10) {
      for (let i = 0; i < n; i++) {
        const side = b[i];
        const mid = a[i] * 2 + Math.abs(side % 2);
        a[i] = (mid + side) / 2;
        b[i] = (mid - side) / 2;
      }
    }
    pos = Math.ceil(pos / 8) * 8 + 16; // allineamento e CRC-16
    if (done + n > cap) {
      cap = Math.max(cap * 2, done + n);
      out = out.map((x) => { const y = new Float32Array(cap); y.set(x); return y; });
    }
    const scale = 1 / 2 ** (bps - 1);
    for (let c = 0; c < nch; c++) for (let i = 0; i < n; i++) out[c][done + i] = tmp[c][i] * scale;
    done += n;
  }
  if (!done) throw new Error('FLAC senza audio');
  return { rate: info.rate, bits: info.bits, float: false, ch: out.map((x) => x.subarray(0, done)) };
}

// Restituisce null se il formato va affidato al decodificatore del sistema.
function decodeFile(u8) {
  const head = ascii(u8, 0, 4), kind = ascii(u8, 8, 4);
  if ((head === 'RIFF' || head === 'RF64') && kind === 'WAVE') return decodeWav(u8);
  if (head === 'FORM' && (kind === 'AIFF' || kind === 'AIFC')) return decodeAiff(u8);
  if (head === 'fLaC') return decodeFlac(u8);
  return null;
}

// Frequenza originale di MP3 e M4A, perché il sistema non ricampioni.
function sniffRate(u8) {
  if (ascii(u8, 4, 4) === 'ftyp') {
    for (let i = 0; i + 32 < u8.length; i++) {
      if (u8[i] === 0x6d && ascii(u8, i, 4) === 'mdhd') {
        const dv = new DataView(u8.buffer, u8.byteOffset + i + 4);
        const scale = dv.getUint32(dv.getUint8(0) === 1 ? 20 : 12);
        if (scale >= 8000 && scale <= 384000) return scale;
      }
    }
    return null;
  }
  let o = 0;
  if (ascii(u8, 0, 3) === 'ID3') o = 10 + ((u8[6] << 21) | (u8[7] << 14) | (u8[8] << 7) | u8[9]);
  for (let i = o; i < Math.min(o + 4096, u8.length - 3); i++) {
    if (u8[i] === 0xff && (u8[i + 1] & 0xe0) === 0xe0 && ((u8[i + 1] >> 1) & 3) === 1) {
      const ver = (u8[i + 1] >> 3) & 3, sr = (u8[i + 2] >> 2) & 3;
      if (ver !== 1 && sr !== 3) return [44100, 48000, 32000][sr] / (ver === 3 ? 1 : ver === 2 ? 2 : 4);
    }
  }
  return null;
}

// ---------- scrittura ----------

// format: '16', '24', '32f'
function encodeWav(audio, format) {
  const { ch, rate } = audio;
  const nch = ch.length, frames = ch[0].length;
  const float = format === '32f';
  const bytes = float ? 4 : Number(format) / 8;
  const extensible = !float && (bytes > 2 || nch > 2);
  const fmtSize = extensible ? 40 : float ? 18 : 16;
  const dataSize = frames * nch * bytes;
  const headSize = 12 + 8 + fmtSize + (float ? 12 : 0) + 8;
  if (headSize + dataSize > 0xffffffff) throw new Error('File oltre 4 GB: non ancora supportato');
  const u8 = new Uint8Array(headSize + dataSize + (dataSize & 1));
  const dv = new DataView(u8.buffer);
  let o = 0;
  const str = (s) => { for (const c of s) u8[o++] = c.charCodeAt(0); };
  const u16 = (v) => { dv.setUint16(o, v, true); o += 2; };
  const u32 = (v) => { dv.setUint32(o, v, true); o += 4; };
  str('RIFF'); u32(u8.length - 8); str('WAVE');
  str('fmt '); u32(fmtSize);
  u16(extensible ? 0xfffe : float ? 3 : 1); u16(nch); u32(rate); u32(rate * nch * bytes); u16(nch * bytes); u16(bytes * 8);
  if (extensible) {
    u16(22); u16(bytes * 8); u32(nch === 1 ? 4 : nch === 2 ? 3 : 0);
    u16(1); u16(0); u16(0); u16(0x10); // GUID PCM
    for (const b of [0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71]) u8[o++] = b;
  } else if (float) {
    u16(0);
    str('fact'); u32(4); u32(frames);
  }
  str('data'); u32(dataSize);
  for (let c = 0; c < nch; c++) {
    let p = o + c * bytes, x;
    for (let k = 0; k < frames; k++, p += nch * bytes) {
      const i = k % 65536; // a pezzi, per non raddoppiare la memoria
      if (!i) { x = ch[c].subarray(k, k + 65536); if (!float) x = quantize(x, bytes * 8); }
      if (float) { dv.setFloat32(p, x[i], true); continue; }
      const v = x[i];
      if (bytes === 2) dv.setInt16(p, v, true);
      else { dv.setUint8(p, v & 255); dv.setUint8(p + 1, (v >> 8) & 255); dv.setUint8(p + 2, (v >> 16) & 255); }
    }
  }
  return u8;
}

// Campioni interi; dither solo se a 16 bit il valore non è già esatto.
function quantize(x, bits) {
  const max = 2 ** (bits - 1), out = new Int32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    let v = x[i] * max;
    if (bits === 16 && v !== Math.round(v)) v += Math.random() - Math.random();
    out[i] = Math.max(-max, Math.min(max - 1, Math.round(v)));
  }
  return out;
}

// Porta i campioni, sul posto, a 16 o 24 bit (con dither a 16).
function roundTo(ch, bits) {
  const max = 2 ** (bits - 1);
  for (const x of ch) for (let k = 0; k < x.length; k += 65536) {
    const part = x.subarray(k, k + 65536);
    quantize(part, bits).forEach((v, i) => { part[i] = v / max; });
  }
}

function encodeAiff(audio, format) {
  const { ch, rate } = audio;
  const nch = ch.length, frames = ch[0].length;
  const float = format === '32f';
  const bytes = float ? 4 : Number(format) / 8;
  const commSize = float ? 24 : 18; // AIFF-C aggiunge il tipo e un nome vuoto
  const dataSize = frames * nch * bytes;
  const head = 12 + (float ? 12 : 0) + 8 + commSize + 16;
  if (head + dataSize > 0xffffffff) throw new Error('File oltre 4 GB: non ancora supportato');
  const u8 = new Uint8Array(head + dataSize + (dataSize & 1));
  const dv = new DataView(u8.buffer);
  let o = 0;
  const str = (s) => { for (const c of s) u8[o++] = c.charCodeAt(0); };
  const u16 = (v) => { dv.setUint16(o, v); o += 2; };
  const u32 = (v) => { dv.setUint32(o, v); o += 4; };
  str('FORM'); u32(u8.length - 8); str(float ? 'AIFC' : 'AIFF');
  if (float) { str('FVER'); u32(4); u32(0xa2805140); }
  str('COMM'); u32(commSize); u16(nch); u32(frames); u16(bytes * 8);
  const exp = Math.floor(Math.log2(rate));
  u16(16383 + exp);
  const m = BigInt(Math.round(rate * 2 ** (52 - exp))) << 11n;
  dv.setBigUint64(o, m); o += 8;
  if (float) { str('fl32'); u16(0); }
  str('SSND'); u32(dataSize + 8); u32(0); u32(0);
  for (let c = 0; c < nch; c++) {
    let p = o + c * bytes, x;
    for (let k = 0; k < frames; k++, p += nch * bytes) {
      const i = k % 65536; // a pezzi, per non raddoppiare la memoria
      if (!i) { x = ch[c].subarray(k, k + 65536); if (!float) x = quantize(x, bytes * 8); }
      if (float) dv.setFloat32(p, x[i]);
      else if (bytes === 2) dv.setInt16(p, x[i]);
      else { u8[p] = (x[i] >> 16) & 255; u8[p + 1] = (x[i] >> 8) & 255; u8[p + 2] = x[i] & 255; }
    }
  }
  return u8;
}

// MP3 con la libreria lamejs; accetta mono o stereo a 32, 44,1 o 48 kHz.
function encodeMp3(audio, kbps, lib) {
  const { ch, rate } = audio;
  if (ch.length > 2) throw new Error('L\'MP3 accetta solo mono o stereo');
  if (![32000, 44100, 48000].includes(rate)) throw new Error('Frequenza non valida per MP3');
  const encoder = new lib.Mp3Encoder(ch.length, rate, kbps);
  const pcm = ch.map((x) => Int16Array.from(quantize(x, 16)));
  const parts = [];
  for (let i = 0; i < pcm[0].length; i += 1152) {
    const out = encoder.encodeBuffer(...pcm.map((x) => x.subarray(i, i + 1152)));
    if (out.length) parts.push(out);
  }
  parts.push(encoder.flush());
  const u8 = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { u8.set(p, o); o += p.length; }
  return u8;
}

function crcTable(bits, poly) {
  const top = 1 << (bits - 1), mask = (1 << bits) - 1;
  return Array.from({ length: 256 }, (_, i) => {
    let c = i << (bits - 8);
    for (let k = 0; k < 8; k++) c = c & top ? (c << 1) ^ poly : c << 1;
    return c & mask;
  });
}
const CRC8 = crcTable(8, 0x07), CRC16 = crcTable(16, 0x8005);

// FLAC con predittori fissi e codifica di Rice. Senza firma MD5 (facoltativa).
function encodeFlac(audio, format) {
  const { ch, rate } = audio;
  const bits = Number(format), nch = ch.length, frames = ch[0].length, BLOCK = 4096;
  if (bits !== 16 && bits !== 24) throw new Error('Il FLAC si esporta a 16 o 24 bit');
  if (nch > 8 || rate > 655350) throw new Error('Formato non esprimibile in FLAC');
  const u8 = new Uint8Array(Math.ceil(frames * nch * (bits / 8) * 1.05) + (Math.ceil(frames / BLOCK) + 1) * (32 + 8 * nch));
  let o = 0, acc = 0, used = 0;
  const put = (v, n) => { // n bit senza segno, al massimo 32
    while (n > 0) {
      const take = Math.min(8 - used, n);
      n -= take;
      acc = (acc << take) | (Math.floor(v / 2 ** n) & ((1 << take) - 1));
      used += take;
      if (used === 8) { u8[o++] = acc; acc = 0; used = 0; }
    }
  };
  const signed = (v, n) => put(v < 0 ? v + 2 ** n : v, n);
  const align = () => { if (used) put(0, 8 - used); };

  for (const c of 'fLaC') put(c.charCodeAt(0), 8);
  put(0x80, 8); put(34, 24);
  const size = frames > 0 && frames < BLOCK ? Math.max(16, frames) : BLOCK;
  put(size, 16); put(size, 16); put(0, 24); put(0, 24);
  put(rate, 20); put(nch - 1, 3); put(bits - 1, 5); put(0, 4); put(frames, 32);
  for (let i = 0; i < 16; i++) put(0, 8);

  const res = new Int32Array(BLOCK);
  for (let start = 0, num = 0; start < frames; start += BLOCK, num++) {
    const n = Math.min(BLOCK, frames - start), from = o;
    put(0x3ffe, 14); put(0, 2); put(7, 4); put(0, 4); put(nch - 1, 4); put(bits === 16 ? 4 : 6, 3); put(0, 1);
    if (num < 128) put(num, 8); // numero di trama in stile UTF-8
    else {
      let extra = 1;
      while (num >= 2 ** (6 * extra + 6 - extra)) extra++;
      put(((0xff00 >> (extra + 1)) & 255) | Math.floor(num / 64 ** extra), 8);
      for (let k = extra - 1; k >= 0; k--) put(0x80 | (Math.floor(num / 64 ** k) & 63), 8);
    }
    put(n - 1, 16);
    let crc = 0;
    for (let i = from; i < o; i++) crc = CRC8[crc ^ u8[i]];
    put(crc, 8);

    for (let c = 0; c < nch; c++) {
      const x = quantize(ch[c].subarray(start, start + n), bits);
      // sceglie l'ordine del predittore con il residuo più piccolo
      let order = 0, best = Infinity;
      for (let k = 0; k <= Math.min(4, n - 1); k++) {
        let sum = 0;
        for (let i = k; i < n; i++) sum += Math.abs(predict(x, i, k));
        if (sum < best) { best = sum; order = k; }
      }
      let sum = 0;
      for (let i = order; i < n; i++) {
        const r = predict(x, i, order);
        res[i] = r >= 0 ? 2 * r : -2 * r - 1;
        sum += res[i];
      }
      const guess = Math.max(0, Math.floor(Math.log2(sum / (n - order) || 1)));
      let k = 0, cost = Infinity;
      for (let t = Math.max(0, guess - 1); t <= Math.min(30, guess + 1); t++) {
        let total = 0;
        for (let i = order; i < n; i++) total += Math.floor(res[i] / 2 ** t) + 1 + t;
        if (total < cost) { cost = total; k = t; }
      }
      if (cost + order * bits + 11 >= n * bits) { // conviene salvare i campioni così come sono
        put(0, 1); put(1, 6); put(0, 1);
        for (let i = 0; i < n; i++) signed(x[i], bits);
        continue;
      }
      put(0, 1); put(8 + order, 6); put(0, 1);
      for (let i = 0; i < order; i++) signed(x[i], bits);
      const wide = k > 14 ? 1 : 0;
      put(wide, 2); put(0, 4); put(k, wide ? 5 : 4);
      for (let i = order; i < n; i++) {
        let q = Math.floor(res[i] / 2 ** k);
        while (q >= 32) { put(0, 32); q -= 32; }
        put(1, q + 1);
        put(res[i] % 2 ** k, k);
      }
    }
    align();
    let crc16 = 0;
    for (let i = from; i < o; i++) crc16 = ((crc16 << 8) ^ CRC16[(crc16 >> 8) ^ u8[i]]) & 0xffff;
    put(crc16, 16);
  }
  return u8.subarray(0, o);
}

function predict(x, i, order) {
  switch (order) {
    case 0: return x[i];
    case 1: return x[i] - x[i - 1];
    case 2: return x[i] - 2 * x[i - 1] + x[i - 2];
    case 3: return x[i] - 3 * x[i - 1] + 3 * x[i - 2] - x[i - 3];
    default: return x[i] - 4 * x[i - 1] + 6 * x[i - 2] - 4 * x[i - 3] + x[i - 4];
  }
}

// ZIP senza compressione: serve dove la pagina non può salvare direttamente l'audio.
function zipStore(files) { // files: [[nome, dati], ...]
  const table = Array.from({ length: 256 }, (_, i) => {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const list = files.map(([name, data]) => {
    let crc = 0xffffffff;
    for (let i = 0; i < data.length; i++) crc = table[(crc ^ data[i]) & 255] ^ (crc >>> 8);
    return { name: new TextEncoder().encode(name), data, crc: (crc ^ 0xffffffff) >>> 0 };
  });
  const central = list.reduce((n, f) => n + 46 + f.name.length, 0);
  const u8 = new Uint8Array(list.reduce((n, f) => n + 30 + f.name.length + f.data.length, 0) + central + 22);
  const dv = new DataView(u8.buffer);
  const u16 = (o, v) => dv.setUint16(o, v, true), u32 = (o, v) => dv.setUint32(o, v, true);
  const entry = (o, f) => { // campi comuni alle due intestazioni
    u16(o, 20); u16(o + 2, 0x800); u16(o + 8, 0x21); u32(o + 10, f.crc);
    u32(o + 14, f.data.length); u32(o + 18, f.data.length); u16(o + 22, f.name.length);
  };
  let o = 0;
  for (const f of list) {
    f.at = o;
    u32(o, 0x04034b50); entry(o + 4, f); u8.set(f.name, o + 30); u8.set(f.data, o + 30 + f.name.length);
    o += 30 + f.name.length + f.data.length;
  }
  const cd = o;
  for (const f of list) {
    u32(o, 0x02014b50); u16(o + 4, 20); entry(o + 6, f); u32(o + 42, f.at); u8.set(f.name, o + 46);
    o += 46 + f.name.length;
  }
  u32(o, 0x06054b50); u16(o + 8, list.length); u16(o + 10, list.length); u32(o + 12, central); u32(o + 16, cd);
  return u8;
}

// ---------- montaggio non distruttivo ----------
// Il documento è una lista di segmenti {buf, start, len}. I blocchi "buf" non
// vengono mai modificati, quindi l'annulla costa solo la lista precedente.

const PEAK = 256;

function makeBuf(ch) {
  const n = ch[0].length;
  const peaks = ch.map((x) => {
    const p = new Float32Array(Math.ceil(n / PEAK) * 2);
    for (let b = 0, i = 0; i < n; b++) {
      let lo = Infinity, hi = -Infinity;
      for (const stop = Math.min(i + PEAK, n); i < stop; i++) {
        if (x[i] < lo) lo = x[i];
        if (x[i] > hi) hi = x[i];
      }
      p[2 * b] = lo; p[2 * b + 1] = hi;
    }
    return p;
  });
  // somma dei quadrati per blocco, per disegnare il livello medio
  const energy = ch.map((x) => {
    const e = new Float64Array(Math.ceil(n / PEAK));
    for (let i = 0; i < n; i++) e[(i / PEAK) | 0] += x[i] * x[i];
    return e;
  });
  return { ch, peaks, energy, len: n, nch: ch.length };
}

const lengthOf = (segs) => segs.reduce((n, s) => n + s.len, 0);

function slice(segs, a, b) {
  const out = [];
  let t = 0;
  for (const s of segs) {
    const from = Math.max(a, t), to = Math.min(b, t + s.len);
    if (to > from) out.push({ buf: s.buf, start: s.start + from - t, len: to - from });
    t += s.len;
  }
  return out;
}

// Sostituisce l'intervallo [a, b) con i segmenti dati.
const splice = (segs, a, b, ins = []) => [...slice(segs, 0, a), ...ins, ...slice(segs, b, lengthOf(segs))];

function render(segs, nch, a = 0, b = lengthOf(segs)) {
  const out = Array.from({ length: nch }, () => new Float32Array(b - a));
  let t = 0;
  for (const s of slice(segs, a, b)) {
    for (let c = 0; c < nch; c++) out[c].set(s.buf.ch[c].subarray(s.start, s.start + s.len), t);
    t += s.len;
  }
  return out;
}

function peakOf(ch) {
  let m = 0;
  for (const x of ch) for (let i = 0; i < x.length; i++) { const v = Math.abs(x[i]); if (v > m) m = v; }
  return m;
}

// Guadagno da 0 a 1 in funzione della posizione da 0 a 1.
const CURVES = {
  linear: (t) => t,
  log: (t) => Math.log10(1 + 9 * t),
  exp: (t) => (10 ** t - 1) / 9,
  s: (t) => (1 - Math.cos(Math.PI * t)) / 2,
  power: (t) => Math.sin((Math.PI / 2) * t),
};

// Elaborazioni sul posto di una copia della selezione.
// Curva morbida (cubica monotòna) che passa per i punti [x, y], senza superarli.
function through(points) {
  const n = points.length, slope = [], m = [];
  for (let i = 0; i < n - 1; i++) slope.push((points[i + 1][1] - points[i][1]) / (points[i + 1][0] - points[i][0]));
  for (let i = 0; i < n; i++) {
    const s0 = slope[i - 1] ?? slope[0], s1 = slope[i] ?? slope[n - 2];
    m.push(s0 * s1 <= 0 ? 0 : (2 * s0 * s1) / (s0 + s1));
  }
  let i = 0;
  return (x) => {
    while (i < n - 2 && x > points[i + 1][0]) i++;
    while (i > 0 && x < points[i][0]) i--;
    const [x0, y0] = points[i], [x1, y1] = points[i + 1], w = x1 - x0, t = Math.max(0, Math.min(1, (x - x0) / w));
    const y = y0 * (1 + 2 * t) * (1 - t) ** 2 + m[i] * w * t * (1 - t) ** 2 + y1 * t * t * (3 - 2 * t) - m[i + 1] * w * t * t * (1 - t);
    return Math.max(0, Math.min(1, y));
  };
}

const effects = {
  swap(ch) { ch.reverse(); },
  envelope(ch, points) {
    const f = through(points);
    for (const x of ch) for (let i = 0; i < x.length; i++) x[i] *= f(x.length > 1 ? i / (x.length - 1) : 0);
  },
  gain(ch, db) { const g = 10 ** (db / 20); for (const x of ch) for (let i = 0; i < x.length; i++) x[i] *= g; },
  normalize(ch, db) {
    const m = peakOf(ch);
    if (m > 0) effects.gain(ch, db - 20 * Math.log10(m));
  },
  fadeIn(ch, curve = 'linear') { for (const x of ch) for (let i = 0; i < x.length; i++) x[i] *= x.length > 1 ? CURVES[curve](i / (x.length - 1)) : 0; },
  fadeOut(ch, curve = 'linear') { for (const x of ch) for (let i = 0; i < x.length; i++) x[i] *= x.length > 1 ? CURVES[curve](1 - i / (x.length - 1)) : 0; },
  reverse(ch) { for (const x of ch) x.reverse(); },
  silence(ch) { for (const x of ch) x.fill(0); },
  invert(ch) { for (const x of ch) for (let i = 0; i < x.length; i++) x[i] = -x[i]; },
  // Butterworth: 12 dB/ottava (una cella) o 24 dB/ottava (due celle)
  filter(ch, { type, freq, slope, rate }) {
    if (!(freq > 0 && freq < rate / 2)) throw new RangeError('Frequenza di taglio fuori intervallo');
    const w = (2 * Math.PI * freq) / rate, cos = Math.cos(w);
    for (const q of slope === 24 ? [0.5411961, 1.306563] : [Math.SQRT1_2]) {
      const alpha = Math.sin(w) / (2 * q), a0 = 1 + alpha;
      const b1 = (type === 'high' ? -(1 + cos) : 1 - cos) / a0;
      const b0 = Math.abs(b1) / 2, a1 = (-2 * cos) / a0, a2 = (1 - alpha) / a0;
      for (const x of ch) {
        let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
        for (let i = 0; i < x.length; i++) {
          const v = x[i], y = b0 * v + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
          x2 = x1; x1 = v; y2 = y1; y1 = y;
          x[i] = y;
        }
      }
    }
  },
  dcOffset(ch) { // toglie il valore medio, canale per canale
    for (const x of ch) {
      let sum = 0;
      for (let i = 0; i < x.length; i++) sum += x[i];
      const mean = sum / x.length;
      for (let i = 0; i < x.length; i++) x[i] -= mean;
    }
  },
};

// Minimo e massimo del canale c tra i campioni a e b del documento.
function range(segs, c, a, b) {
  let lo = Infinity, hi = -Infinity, t = 0;
  for (const s of segs) {
    let i = s.start + Math.max(a, t) - t;
    const stop = s.start + Math.min(b, t + s.len) - t;
    t += s.len;
    const x = s.buf.ch[c], p = s.buf.peaks[c];
    while (i < stop) {
      if (i % PEAK === 0 && i + PEAK <= stop) {
        const k = (i / PEAK) * 2;
        if (p[k] < lo) lo = p[k];
        if (p[k + 1] > hi) hi = p[k + 1];
        i += PEAK;
      } else {
        if (x[i] < lo) lo = x[i];
        if (x[i] > hi) hi = x[i];
        i++;
      }
    }
    if (t >= b) break;
  }
  return lo <= hi ? [lo, hi] : [0, 0];
}

// Livello medio (RMS) del canale c tra i campioni a e b del documento.
function rmsRange(segs, c, a, b) {
  let sum = 0, count = 0, t = 0;
  for (const s of segs) {
    let i = s.start + Math.max(a, t) - t;
    const stop = s.start + Math.min(b, t + s.len) - t;
    t += s.len;
    const x = s.buf.ch[c], e = s.buf.energy[c];
    if (stop > i) count += stop - i;
    while (i < stop) {
      if (i % PEAK === 0 && i + PEAK <= stop) { sum += e[i / PEAK]; i += PEAK; }
      else { sum += x[i] * x[i]; i++; }
    }
    if (t >= b) break;
  }
  return count ? Math.sqrt(sum / count) : 0;
}

if (typeof module !== 'undefined') {
  module.exports = { roundTo, decodeFile, decodeWav, decodeAiff, decodeFlac, encodeWav, encodeAiff, encodeFlac, encodeMp3, zipStore, CURVES, through, sniffRate, makeBuf, lengthOf, slice, splice, render, effects, range, rmsRange, peakOf };
}
