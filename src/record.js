// Registrazione dal microfono o dalla scheda audio, in campioni a 32 bit float.
const WORKLET = `
class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.parts = []; this.n = 0;
    this.port.onmessage = () => { this.flush(); this.port.postMessage(null); };
  }
  flush() {
    if (!this.n) return;
    const out = this.parts[0].map((_, c) => {
      const x = new Float32Array(this.n);
      let o = 0;
      for (const p of this.parts) { x.set(p[c], o); o += p[c].length; }
      return x;
    });
    this.port.postMessage(out);
    this.parts = []; this.n = 0;
  }
  process(inputs) {
    const i = inputs[0];
    if (i.length) {
      this.parts.push(i.map((x) => x.slice()));
      this.n += i[0].length;
      if (this.n >= 2048) this.flush();
    }
    return true;
  }
}
registerProcessor('recorder', Recorder);`;

async function startRecorder(onData, wanted, deviceId) {
  if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
  // niente elaborazioni "da telefonata" sul segnale
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 }, ...(deviceId && { deviceId: { exact: deviceId } }) },
  });
  let ac;
  try {
    const track = stream.getAudioTracks()[0];
    ac = wanted ? new AudioContext({ sampleRate: wanted }) : new AudioContext();
    await ac.resume();
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
    await ac.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    // sempre due canali: una scheda stereo resta stereo, un microfono mono va su entrambi
    const nch = 2, sourceNch = track.getSettings().channelCount || null;
    const source = ac.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ac, 'recorder', { channelCount: nch, channelCountMode: 'explicit', outputChannelCount: [nch] });
    const chunks = [];
    let capturing = false;
    let done;
    node.port.onmessage = (e) => {
      if (!e.data) return done();
      if (capturing) chunks.push(e.data);
      onData(e.data, ac.sampleRate, capturing);
    };
    const mute = ac.createGain();
    mute.gain.value = 0; // nessun ritorno in cuffia, ma il nodo resta attivo
    source.connect(node).connect(mute).connect(ac.destination);
    return {
      rate: ac.sampleRate,
      deviceRate: track.getSettings().sampleRate || null, // non tutti i browser lo dicono
      nch,
      sourceNch,
      label: track.label,
      start() { capturing = true; },
      hold(on) { capturing = !on; }, // pausa: l'ingresso resta aperto
      async stop() {
        await new Promise((r) => { done = r; node.port.postMessage('stop'); setTimeout(r, 500); });
        stream.getTracks().forEach((t) => t.stop());
        ac.close();
        if (navigator.audioSession) navigator.audioSession.type = 'playback';
        return Array.from({ length: nch }, (_, c) => {
          const x = new Float32Array(chunks.reduce((n, p) => n + p[c].length, 0));
          let o = 0;
          for (const p of chunks) { x.set(p[c], o); o += p[c].length; }
          return x;
        });
      },
    };
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    ac?.close();
    throw e;
  }
}
