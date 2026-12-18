/* Kalorien-Coach – Spracheingabe
 *
 * Nimmt selbst auf (Mikrofon → 16 kHz Mono), schneidet die Aufnahme an Sprechpausen in Stücke
 * (ca. 2–15 s, geschnitten an Atem- und Satzpausen) und lässt jedes Stück auf dem Server mit Whisper umschreiben. Dadurch:
 *  - keine Abbrüche bei Denkpausen: aufgenommen wird, bis man auf „Fertig“ tippt (max. 15 Min.)
 *  - Text erscheint schon während des Sprechens, Stück für Stück
 *  - nichts geht verloren: jedes Stück liegt bis zur erfolgreichen Umschrift im Handy-Speicher
 *    (IndexedDB) und wird bei Netzproblemen oder nach einem Neuladen automatisch nachgereicht
 *
 * Öffentliche Schnittstelle: window.KCStimme
 *   supported()             → true, wenn Aufnahme im Browser möglich ist
 *   start(opts)             → Aufnahme starten (opts: getToken, api, onText, onLevel, onState, onError)
 *   finish()                → Aufnahme beenden, Rest umschreiben
 *   cancel()                → Aufnahme verwerfen
 *   recover(opts)           → nach Neuladen: liegengebliebene Stücke umschreiben
 *   state                   → "idle" | "recording"
 *   pending                 → Anzahl Stücke, die noch umgeschrieben werden
 */
(function () {
  "use strict";

  const RATE = 16000;
  const MAX_TOTAL_SEC = 15 * 60;
  const RETRY_DELAYS = [1000, 3000, 8000, 20000];

  // ------------------------------------------------------------ Zwischenspeicher (IndexedDB)
  const db = (() => {
    let p = null;
    function open() {
      if (p) return p;
      p = new Promise((res) => {
        try {
          const r = indexedDB.open("kc-stimme", 1);
          r.onupgradeneeded = () => r.result.createObjectStore("stuecke", { keyPath: "id" });
          r.onsuccess = () => res(r.result);
          r.onerror = () => res(null);
          r.onblocked = () => res(null);
        } catch { res(null); }
      });
      return p;
    }
    async function tx(mode, fn) {
      const d = await open();
      if (!d) return null;
      return new Promise((res) => {
        try {
          const t = d.transaction("stuecke", mode);
          const s = t.objectStore("stuecke");
          const out = fn(s);
          t.oncomplete = () => res(out && "result" in out ? out.result : true);
          t.onerror = t.onabort = () => res(null);
        } catch { res(null); }
      });
    }
    return {
      put: item => tx("readwrite", s => s.put(item)),
      del: id => tx("readwrite", s => s.delete(id)),
      all: () => tx("readonly", s => s.getAll()),
    };
  })();

  // ------------------------------------------------------------ WAV
  function wav(chunks, length) {
    const buf = new ArrayBuffer(44 + length * 2);
    const v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, "RIFF"); v.setUint32(4, 36 + length * 2, true); w(8, "WAVE");
    w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, "data"); v.setUint32(40, length * 2, true);
    let o = 44;
    for (const c of chunks) for (let i = 0; i < c.length; i++) {
      const s = Math.max(-1, Math.min(1, c[i]));
      v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2;
    }
    return new Blob([buf], { type: "audio/wav" });
  }

  // ------------------------------------------------------------ Zustand
  const K = {
    kontext: {},       // sid -> zuletzt erkannter Text (für Whisper als Kontext)
    state: "idle",
    pending: 0,
    sid: null,
    seq: 0,
    opts: {},
    // Audio
    stream: null, ctx: null, src: null, proc: null, wake: null,
    // aktuelles Stück
    chunks: [], len: 0, speech: 0, silenceRun: 0,
    noise: 0.004, total: 0, ds: { acc: 0, n: 0, frac: 0 },
    // Warteschlange
    queue: [], working: false, retryTimer: null,
  };

  const emit = (name, ...a) => { try { K.opts[name] && K.opts[name](...a); } catch (e) { console.error(e); } };
  const setState = s => { K.state = s; emit("onState", s); };
  const setPending = n => { K.pending = n; emit("onState", K.state); };

  function supported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && (window.AudioContext || window.webkitAudioContext));
  }

  // Ein Puffer Mikrofon-Daten kommt an (ca. 85 ms)
  function onAudio(input) {
    // Lautstärke (RMS) für Anzeige und Pausen-Erkennung
    let sum = 0;
    for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
    const rms = Math.sqrt(sum / input.length);
    // Grundrauschen langsam mitführen
    if (rms < K.noise * 1.5) K.noise = K.noise * 0.95 + rms * 0.05;
    else K.noise = K.noise * 0.999 + rms * 0.001;
    const thr = Math.max(0.006, K.noise * 2.5);
    const isSpeech = rms > thr;
    emit("onLevel", Math.min(1, rms / Math.max(thr * 4, 0.05)), isSpeech);

    // auf 16 kHz herunterrechnen (Mittelwert je Block)
    const ratio = K.ctx.sampleRate / RATE;
    const out = new Float32Array(Math.ceil(input.length / ratio) + 1);
    let n = 0;
    const d = K.ds;
    for (let i = 0; i < input.length; i++) {
      d.acc += input[i]; d.n++; d.frac += 1;
      if (d.frac >= ratio) { out[n++] = d.acc / d.n; d.acc = 0; d.n = 0; d.frac -= ratio; }
    }
    const part = out.subarray(0, n);
    K.chunks.push(part.slice());
    K.len += n;
    K.total += n / RATE;
    const sec = n / RATE;
    if (isSpeech) { K.speech += sec; K.silenceRun = 0; } else K.silenceRun += sec;

    // An Pausen schneiden, damit kein Wort zerteilt wird
    const segSec = K.len / RATE;
    // Kurze Stücke = Text erscheint fast live. Geschnitten wird an Atem- und Satzpausen.
    if ((segSec >= 2.5 && K.silenceRun >= 0.45) || (segSec >= 7 && K.silenceRun >= 0.25) || segSec >= 15) cut();
    if (K.total >= MAX_TOTAL_SEC) { emit("onError", { code: "MAX", message: "Die Aufnahme war 15 Minuten lang und wurde automatisch beendet." }); finish(); }
  }

  // aktuelles Stück abschließen und in die Warteschlange legen
  function cut() {
    const chunks = K.chunks, len = K.len, speech = K.speech;
    K.chunks = []; K.len = 0; K.speech = 0;
    if (speech < 0.35 || len < RATE * 0.5) return;   // nur Stille → nichts schicken
    const item = { id: `${K.sid}-${String(K.seq).padStart(4, "0")}`, sid: K.sid, seq: K.seq++, blob: wav(chunks, len), sek: len / RATE, created: Date.now() };
    enqueue(item);
  }

  async function enqueue(item) {
    K.queue.push(item);
    K.queue.sort((a, b) => (a.created - b.created) || (a.seq - b.seq));
    setPending(K.queue.length);
    await db.put(item);
    work();
  }

  // Stücke der Reihe nach umschreiben
  async function work() {
    if (K.working) return;
    K.working = true;
    clearTimeout(K.retryTimer);
    while (K.queue.length) {
      const item = K.queue[0];
      let ok = false, lastErr = null;
      for (let attempt = 0; attempt <= RETRY_DELAYS.length && !ok; attempt++) {
        if (attempt > 0) await new Promise(r => setTimeout(r, RETRY_DELAYS[attempt - 1]));
        if (navigator.onLine === false) { lastErr = { code: "OFFLINE" }; continue; }
        try {
          const text = await upload(item);
          ok = true;
          K.queue.shift();
          await db.del(item.id);
          setPending(K.queue.length);
          if (text) { K.kontext[item.sid] = ((K.kontext[item.sid] || "") + " " + text).slice(-300); emit("onText", text, item); }
        } catch (e) {
          lastErr = e;
          if (e && (e.status === 401 || e.status === 413 || e.code === "SETUP_AI" || e.status === 429)) break; // Wiederholen hilft nicht
        }
      }
      if (!ok) {
        K.working = false;
        emit("onError", lastErr || { code: "UNBEKANNT" }, K.queue.length);
        // später automatisch nochmal (wenn wieder online oder in 30 s)
        if (!(lastErr && (lastErr.status === 401 || lastErr.code === "SETUP_AI"))) K.retryTimer = setTimeout(work, 30000);
        return;
      }
    }
    K.working = false;
  }

  async function upload(item) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 60000);
    try {
      const token = K.opts.getToken ? K.opts.getToken() : null;
      const d = new Date(item.created), p2 = n => String(n).padStart(2, "0");
      const datum = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
      const res = await fetch(`${K.opts.api || ""}/api/transkription?seq=${item.seq}&datum=${datum}`, {
        method: "POST",
        headers: { "content-type": "audio/wav", "x-kontext": encodeURIComponent((K.kontext[item.sid] || "").trim()), ...(token ? { authorization: "Bearer " + token } : {}) },
        body: item.blob,
        signal: ctrl.signal,
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { const e = new Error(j.error || ("HTTP " + res.status)); e.status = res.status; e.code = j.code; throw e; }
      return String(j.text || "").trim();
    } catch (e) {
      if (e.name === "AbortError") { const x = new Error("Zeitüberschreitung"); x.code = "TIMEOUT"; throw x; }
      throw e;
    } finally { clearTimeout(t); }
  }

  // ------------------------------------------------------------ Aufnahme
  async function start(opts) {
    if (K.state === "recording") return;
    K.opts = opts || {};
    if (!supported()) { const e = new Error("nicht unterstützt"); e.code = "NICHT_UNTERSTUETZT"; throw e; }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      const x = new Error(e && e.message || "Mikrofon"); x.code = (e && (e.name === "NotAllowedError" || e.name === "SecurityError")) ? "NICHT_ERLAUBT" : "KEIN_MIKROFON"; throw x;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    try { await ctx.resume(); } catch {}
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    proc.onaudioprocess = ev => { if (K.state === "recording") onAudio(ev.inputBuffer.getChannelData(0)); };
    src.connect(proc);
    const mute = ctx.createGain(); mute.gain.value = 0;   // nichts aus dem Lautsprecher
    proc.connect(mute); mute.connect(ctx.destination);
    Object.assign(K, { stream, ctx, src, proc, chunks: [], len: 0, speech: 0, silenceRun: 0, total: 0, noise: 0.004, ds: { acc: 0, n: 0, frac: 0 },
      sid: Date.now().toString(36), seq: 0 });
    // Bildschirm während der Aufnahme anlassen (wo möglich)
    try { if (navigator.wakeLock) K.wake = await navigator.wakeLock.request("screen"); } catch {}
    // Mikrofon wird von außen beendet (Anruf, anderes Programm)
    stream.getAudioTracks().forEach(t => t.onended = () => { if (K.state === "recording") { emit("onError", { code: "UNTERBROCHEN" }); finish(); } });
    setState("recording");
  }

  function teardown() {
    try { K.proc && (K.proc.onaudioprocess = null); K.src && K.src.disconnect(); K.proc && K.proc.disconnect(); } catch {}
    try { K.stream && K.stream.getTracks().forEach(t => t.stop()); } catch {}
    try { K.ctx && K.ctx.close(); } catch {}
    try { K.wake && K.wake.release(); } catch {}
    Object.assign(K, { stream: null, ctx: null, src: null, proc: null, wake: null });
  }

  function finish() {
    if (K.state !== "recording") return;
    cut();          // letztes Stück mitnehmen
    teardown();
    setState("idle");
  }

  async function cancel() {
    if (K.state !== "recording") return;
    const sid = K.sid;
    K.chunks = []; K.len = 0; K.speech = 0;
    teardown();
    // noch nicht verschickte Stücke dieser Aufnahme verwerfen (das gerade laufende bleibt, sein Text wird ignoriert)
    const keep = [], drop = [];
    K.queue.forEach((it, i) => ((it.sid === sid && !(i === 0 && K.working)) ? drop : keep).push(it));
    K.queue = keep;
    K.cancelled = sid;
    for (const it of drop) await db.del(it.id);
    setPending(K.queue.length);
    setState("idle");
  }

  // Nach dem Neuladen: was noch im Speicher liegt, umschreiben
  async function recover(opts) {
    K.opts = Object.assign({}, K.opts, opts || {});
    const items = (await db.all()) || [];
    const known = new Set(K.queue.map(i => i.id));
    const fresh = items.filter(i => !known.has(i.id) && i.blob);
    if (!fresh.length) return 0;
    K.queue.push(...fresh);
    K.queue.sort((a, b) => (a.created - b.created) || (a.seq - b.seq));
    setPending(K.queue.length);
    work();
    return fresh.length;
  }

  // Bildschirm aus / App im Hintergrund: Aufnahme sauber abschließen, damit nichts verloren geht
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && K.state === "recording") { emit("onError", { code: "HINTERGRUND" }); finish(); }
  });
  window.addEventListener("online", () => { if (K.queue.length) work(); });

  window.KCStimme = {
    supported, start, finish, cancel, recover,
    get state() { return K.state; },
    get pending() { return K.pending; },
    get seconds() { return K.total; },
    isCancelled: sid => K.cancelled === sid,
    retry: () => work(),
  };
})();
