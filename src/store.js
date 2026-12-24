// Copia dei blocchi audio sul dispositivo (IndexedDB). Serve a due cose:
// l'annulla non occupa memoria, e dopo un crash si ritrova il lavoro.
// Un blocco salvato può avere buf.ch = null: load() lo rilegge.
const STEP = 1 << 20; // campioni per pezzo, così non si duplicano mai blocchi interi

const store = {
  db: null, ok: false, queue: Promise.resolve(), pending: 0, next: 0,

  // Apre l'archivio e restituisce lo stato dell'ultima volta, se c'è.
  async open() {
    try {
      // una sola finestra alla volta può usare l'archivio
      const claim = () => new Promise((resolve) => {
        if (!navigator.locks) return resolve(true);
        navigator.locks.request('soundino-studio', { ifAvailable: true }, (lock) => { resolve(!!lock); return lock ? new Promise(() => {}) : null; });
      });
      let mine = await claim();
      // ricaricando, la pagina di prima può metterci un momento a lasciarlo
      for (let i = 0; i < 6 && !mine; i++) { await new Promise((r) => setTimeout(r, 300)); mine = await claim(); }
      if (!mine) return null;
      this.db = await new Promise((resolve, reject) => {
        const r = indexedDB.open('soundino-studio', 1);
        r.onupgradeneeded = () => { r.result.createObjectStore('data'); r.result.createObjectStore('meta'); };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      this.ok = true;
      return (await this.run('meta', 'readonly', (s) => s.get('state'))) ?? null;
    } catch (e) {
      console.warn('archivio non disponibile', e);
      return null;
    }
  },

  run(name, mode, fn) {
    return new Promise((resolve, reject) => {
      const t = this.db.transaction(name, mode), r = fn(t.objectStore(name));
      t.oncomplete = () => resolve(r?.result);
      t.onabort = t.onerror = () => reject(t.error ?? new Error('archivio'));
    });
  },

  later(job) { // i lavori vanno in fila; un errore (di solito: spazio finito) spegne l'archivio
    this.pending++;
    this.queue = this.queue.then(async () => { if (this.ok) await job(); })
      .catch((e) => { console.warn('archivio', e); this.ok = false; })
      .finally(() => { this.pending--; });
    return this.queue;
  },

  save(buf) {
    if (buf.id) return;
    buf.id = `${Date.now().toString(36)}-${this.next++}`;
    this.later(async () => {
      const len = buf.ch[0].length;
      for (let c = 0; c < buf.ch.length; c++) {
        for (let k = 0; k * STEP < len; k++) {
          const part = buf.ch[c].slice(k * STEP, (k + 1) * STEP);
          await this.run('data', 'readwrite', (s) => { s.put(part, [buf.id, c, k]); });
        }
      }
      await this.run('meta', 'readwrite', (s) => { s.put({ nch: buf.ch.length, len, peaks: buf.peaks, energy: buf.energy }, buf.id); });
      buf.saved = true;
    });
  },

  async load(buf) {
    if (buf.ch) return;
    const ch = [];
    for (let c = 0; c < buf.nch; c++) {
      const x = new Float32Array(buf.len);
      for (let k = 0; k * STEP < buf.len; k++) {
        const part = await this.run('data', 'readonly', (s) => s.get([buf.id, c, k]));
        if (!part) throw new Error('Un pezzo di audio non è più nell\'archivio');
        x.set(part, k * STEP);
      }
      ch.push(x);
    }
    buf.ch = ch;
  },

  // Dopo un riavvio: il blocco senza audio, con quanto serve a disegnarlo.
  async find(id) {
    const m = await this.run('meta', 'readonly', (s) => s.get(id));
    if (!m) throw new Error('Manca un blocco');
    return { id, saved: true, ch: null, ...m };
  },

  // Scrive lo stato e poi butta i blocchi che non servono più.
  state(value, ids) {
    return this.later(async () => {
      await this.run('meta', 'readwrite', (s) => { s.put(value, 'state'); });
      const keep = new Set(ids);
      for (const id of await this.run('meta', 'readonly', (s) => s.getAllKeys())) {
        if (id === 'state' || keep.has(id)) continue;
        await this.run('data', 'readwrite', (s) => { s.delete(IDBKeyRange.bound([id], [id, []])); });
        await this.run('meta', 'readwrite', (s) => { s.delete(id); });
      }
      // resti di un salvataggio interrotto a metà
      for (const [id] of await this.run('data', 'readonly', (s) => s.getAllKeys())) {
        if (!keep.has(id)) await this.run('data', 'readwrite', (s) => { s.delete(IDBKeyRange.bound([id], [id, []])); });
      }
    });
  },
};
