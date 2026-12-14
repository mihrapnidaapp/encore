// Playback engine. Mirrors PlayerEngine in the iOS app: queue, shuffle/repeat, previous
// (restart, then previous within 4 s), A-B loop, sleep timer, crossfade, resume of long
// tracks, the equalizer and lock-screen / Control Center controls (Media Session).
import { library, displayTitle, displayArtist } from "./library.js";
import { Prefs } from "./prefs.js";
import { bus, toast, formatTime, clamp } from "./util.js";

export const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ_PRESETS = [
  ["Flat", [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
  ["Bass Booster", [6, 5, 4, 2.5, 1, 0, 0, 0, 0, 0]],
  ["Bass Reducer", [-6, -5, -4, -2.5, -1, 0, 0, 0, 0, 0]],
  ["Treble Booster", [0, 0, 0, 0, 0, 1, 2.5, 4, 5, 6]],
  ["Treble Reducer", [0, 0, 0, 0, 0, -1, -2.5, -4, -5, -6]],
  ["Vocal Booster", [-2, -2, -1, 1, 3.5, 3.5, 3, 1.5, 0, -1]],
  ["Loudness", [6, 4, 0, 0, -2, 0, -1, -4, 4, 2]],
  ["Rock", [5, 4, 3, 1.5, -0.5, -1, 0.5, 2.5, 3.5, 4.5]],
  ["Pop", [-1.5, -1, 0, 2, 4, 4, 2, 0, -1, -1.5]],
  ["Hip-Hop", [5, 4, 1.5, 3, -1, -1, 1.5, -0.5, 2, 3]],
  ["Electronic", [4.5, 4, 1.5, 0, -2, 2, 1, 1.5, 4, 5]],
  ["Dance", [4, 6.5, 5, 0, 2, 3.5, 5, 4.5, 3.5, 0]],
  ["Jazz", [4, 3, 1.5, 2, -1.5, -1.5, 0, 1.5, 3, 3.5]],
  ["Classical", [4.5, 3.5, 3, 2.5, -1.5, -1.5, 0, 2, 3, 3.5]],
  ["Acoustic", [4.5, 4.5, 3.5, 1, 2, 1.5, 3, 3.5, 3, 2]],
  ["Piano", [3, 2, 0, 2.5, 3, 1.5, 3.5, 4.5, 3, 3.5]],
  ["R&B", [2.5, 7, 5.5, 1.5, -2.5, -1.5, 2.5, 3, 3, 3.5]],
  ["Latin", [4.5, 3, 0, 0, -1.5, -1.5, -1.5, 0, 3, 4.5]],
  ["Deep", [5, 3.5, 1.5, 1, 3, 2.5, 1.5, -2, -3.5, -4.5]],
  ["Late Night", [3, 2, 1, 0, 0, 0, 0, -1, -3, -4]],
  ["Spoken Word", [-3.5, -0.5, 0, 0.5, 3.5, 4.5, 4.5, 4, 2, 0]],
  ["Small Speakers", [5.5, 4, 3.5, 2.5, 1.5, 0, -1.5, -2.5, -3.5, -4]],
  ["Headphones", [3, 2, 1, 0, 0, 0, 1, 2, 2.5, 2]],
];

const ls = {
  get: (k, d) => { const v = localStorage.getItem(k); if (v === null) return d; try { return JSON.parse(v); } catch { return d; } },
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
};

// ---------------------------------------------------------------- equalizer store

class EqualizerStore {
  constructor() {
    this.enabled = ls.get("eq.enabled", false);
    const g = ls.get("eq.gains", null);
    this.gains = Array.isArray(g) && g.length === 10 ? g : Array(10).fill(0);
    this.preamp = ls.get("eq.preamp", 0);
    this.presetName = ls.get("eq.preset", "Flat");
  }
  save() {
    ls.set("eq.enabled", this.enabled); ls.set("eq.gains", this.gains);
    ls.set("eq.preamp", this.preamp); ls.set("eq.preset", this.presetName);
    player.applyEQ();
    bus.emit("eq");
  }
  setEnabled(on) { this.enabled = on; this.save(); }
  choose([name, gains]) {
    this.presetName = name;
    this.gains = [...gains];
    // Lower the overall level when bands are boosted so loud songs don't clip.
    this.preamp = -Math.min(Math.max(Math.max(...gains), 0) * 0.5, 6);
    this.enabled = true;
    this.save();
  }
  setGain(band, value) {
    this.gains[band] = Math.round(value * 2) / 2;
    this.presetName = "Custom";
    this.save();
  }
  setPreamp(v) { this.preamp = Math.round(v * 2) / 2; this.save(); }
}

// ---------------------------------------------------------------- engine

class PlayerEngine {
  constructor() {
    this.audioA = this.makeAudio();
    this.audioB = this.makeAudio();
    this.video = document.createElement("video");
    this.video.playsInline = true;
    this.video.setAttribute("playsinline", "");
    this.video.setAttribute("autopictureinpicture", "");
    this.video.preload = "auto";
    this.video.className = "video-surface";
    this.bind(this.video);
    this.el = this.audioA;          // the audible element
    this.queue = [];
    this.originalQueue = [];
    this.index = 0;
    this.currentID = null;
    this.isPlaying = false;
    this.shuffle = false;
    this.repeatMode = "off";        // off, all, one
    this.rate = 1;
    this.contextTitle = "";
    this.sleepEnd = null;
    this.sleepAfterTrack = false;
    this.sleepTimer = null;
    this.loopA = null;
    this.loopB = null;
    this.lastRestart = 0;
    this.countedCurrent = false;
    this.fade = null;               // running crossfade
    this.urls = new Map();          // element -> object URL
    this.ctx = null;                // Web Audio graph, made on first need
    this.gains = new Map();
    this.lastPersist = 0;
    setInterval(() => this.tick(), 250);
    this.setupRemote();
    document.addEventListener("visibilitychange", () => { if (document.hidden) this.persistState(); });
    window.addEventListener("pagehide", () => this.persistState());
  }

  makeAudio() {
    const a = document.createElement("audio");
    a.preload = "auto";
    a.setAttribute("playsinline", "");
    document.body.appendChild(a);
    this.bind(a);
    return a;
  }

  bind(el) {
    el.addEventListener("ended", () => { if (el === this.el) this.itemEnded(); });
    el.addEventListener("play", () => { if (el === this.el) this.syncPlaying(); });
    el.addEventListener("pause", () => { if (el === this.el) this.syncPlaying(); });
    el.addEventListener("loadedmetadata", () => { if (el === this.el) { this.fixDuration(); bus.emit("player"); } });
    el.addEventListener("error", () => {
      if (el === this.el && el.getAttribute("src")) toast("This file can't be played on this device.");
    });
  }

  get currentTrack() { return this.currentID ? library.track(this.currentID) : null; }
  get position() { return this.el.currentTime || 0; }
  get duration() {
    const d = this.el.duration;
    return isFinite(d) && d > 0 ? d : (this.currentTrack?.duration || 0);
  }

  fixDuration() {
    const t = this.currentTrack, d = this.el.duration;
    if (t && isFinite(d) && d > 0 && Math.abs((t.duration || 0) - d) > 1) library.mutate(t.id, (x) => { x.duration = d; });
  }

  syncPlaying() {
    const playing = !this.el.paused && !this.el.ended;
    if (playing !== this.isPlaying) {
      this.isPlaying = playing;
      if ("mediaSession" in navigator) navigator.mediaSession.playbackState = playing ? "playing" : "paused";
      bus.emit("player");
    }
  }

  // ---------- Web Audio (equalizer, crossfade, fades)
  needsGraph() { return eq.enabled || Prefs.get("crossfade") > 0; }

  ensureGraph() {
    if (this.ctx) return this.ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    const ctx = new AC();
    this.ctx = ctx;
    this.preampNode = ctx.createGain();
    this.filters = EQ_FREQS.map((f, i) => {
      const b = ctx.createBiquadFilter();
      b.type = i === 0 ? "lowshelf" : i === EQ_FREQS.length - 1 ? "highshelf" : "peaking";
      b.frequency.value = f;
      b.Q.value = 1.1;
      return b;
    });
    let node = this.preampNode;
    for (const f of this.filters) { node.connect(f); node = f; }
    node.connect(ctx.destination);
    this.applyEQ();
    return ctx;
  }

  /** Routes an element through the graph (once; it can't be undone). */
  connect(el) {
    if (this.gains.has(el) || !this.ensureGraph()) return;
    try {
      const src = this.ctx.createMediaElementSource(el);
      const g = this.ctx.createGain();
      src.connect(g);
      g.connect(this.preampNode);
      this.gains.set(el, g);
    } catch (e) { console.warn("Web Audio connect failed", e); }
  }

  applyEQ() {
    if (!this.ctx) { if (eq.enabled) this.connect(this.el); if (!this.ctx) return; }
    const on = eq.enabled;
    this.preampNode.gain.value = on ? Math.pow(10, eq.preamp / 20) : 1;
    this.filters.forEach((f, i) => { f.gain.value = on ? eq.gains[i] : 0; });
    if (on) this.connect(this.el);
  }

  setGain(el, v) {
    const g = this.gains.get(el);
    if (g) { g.gain.cancelScheduledValues(this.ctx.currentTime); g.gain.value = v; } else el.volume = clamp(v, 0, 1);
  }

  // ---------- starting playback
  play(tracks, { startAt = 0, shuffled = false, context = "" } = {}) {
    if (!tracks.length) return;
    const ids = tracks.map((t) => t.id);
    const first = clamp(startAt, 0, ids.length - 1);
    this.originalQueue = ids;
    this.contextTitle = context;
    if (shuffled) this.shuffle = true;
    if (this.shuffle) {
      const rest = [...ids];
      const pick = shuffled ? Math.floor(Math.random() * ids.length) : first;
      const [head] = rest.splice(pick, 1);
      shuffleArray(rest);
      this.queue = [head, ...rest];
      this.load(0, true);
    } else {
      this.queue = ids;
      this.load(first, true);
    }
  }

  playNext(ids) {
    if (!this.queue.length) return this.play(ids.map((id) => library.track(id)).filter(Boolean));
    this.queue.splice(this.index + 1, 0, ...ids);
    this.originalQueue.push(...ids);
    this.persistState(); bus.emit("player");
  }

  addToQueue(ids) {
    if (!this.queue.length) return this.play(ids.map((id) => library.track(id)).filter(Boolean));
    this.queue.push(...ids);
    this.originalQueue.push(...ids);
    this.persistState(); bus.emit("player");
  }

  async load(i, autoplay, startAt = null) {
    this.finishFade();
    this.saveResumePosition();
    this.clearLoop();
    const t = this.queue[i] && library.track(this.queue[i]);
    if (!t) { this.stop(); return; }
    this.index = i;
    this.currentID = t.id;
    this.countedCurrent = false;
    const el = t.kind === "video" ? this.video : (this.el === this.video ? this.audioA : this.el);
    for (const other of [this.audioA, this.audioB, this.video]) if (other !== el) { other.pause(); this.release(other); }
    this.el = el;
    if (this.needsGraph() && el !== this.video) this.connect(el);
    if (eq.enabled && el === this.video) this.connect(el);
    this.setGain(el, 1);
    bus.emit("player");
    const url = await library.fileURL(t);
    if (this.currentID !== t.id) return;  // another track was chosen meanwhile
    if (!url) { toast(`File not found: ${displayTitle(t)}`); this.updateNowPlaying(); return; }
    this.release(el);
    this.urls.set(el, url);
    el.src = url;
    el.playbackRate = this.rate;
    el.defaultPlaybackRate = this.rate;

    let start = startAt;
    if (start === null && Prefs.get("resumeLong") && t.resumePosition &&
        (t.kind === "video" || t.duration > 600) && t.resumePosition > 5 && t.resumePosition < t.duration - 10) {
      start = t.resumePosition;
    }
    if (start > 0) {
      const apply = () => { el.currentTime = start; };
      if (el.readyState >= 1) apply(); else el.addEventListener("loadedmetadata", apply, { once: true });
    }
    if (autoplay) this.resume(); else el.load();
    this.updateNowPlaying();
    this.persistState();
    bus.emit("track");
  }

  release(el) {
    const u = this.urls.get(el);
    if (u) { URL.revokeObjectURL(u); this.urls.delete(el); }
  }

  // ---------- transport
  resume() {
    if (!this.el.getAttribute("src")) { if (this.queue.length) this.load(this.index, true); return; }
    if (this.ctx?.state === "suspended") this.ctx.resume();
    const d = this.duration;
    if (d > 0 && this.position >= d - 0.5) this.el.currentTime = 0;
    this.el.playbackRate = this.rate;
    const p = this.el.play();
    p?.catch((e) => { if (e.name === "NotAllowedError") toast("Tap play to start."); });
    if (this.currentID && !this.countedCurrent) { this.countedCurrent = true; library.markPlayed(this.currentID); }
  }

  pause() {
    this.finishFade();
    this.el.pause();
    this.saveResumePosition();
    this.persistState();
  }

  togglePlay() { this.isPlaying ? this.pause() : this.resume(); }

  next(auto = false) {
    if (!this.queue.length) return;
    if (this.index + 1 < this.queue.length) this.load(this.index + 1, true);
    else if (this.repeatMode === "all") this.load(0, true);
    else if (auto) { this.el.pause(); this.el.currentTime = 0; this.updateNowPlaying(); }
    else this.load(0, false);
  }

  /** First press restarts the song; pressing again within 4 s goes to the previous song. */
  previous() {
    if (!this.queue.length) return;
    this.finishFade();
    const now = Date.now();
    const again = now - this.lastRestart < 4000;
    if (this.position > 2 && !again) { this.seek(0); this.lastRestart = now; return; }
    this.lastRestart = 0;
    if (this.index > 0) this.load(this.index - 1, true);
    else if (this.repeatMode === "all") this.load(this.queue.length - 1, true);
    else { this.seek(0); this.lastRestart = now; }
  }

  seek(s) {
    if (!this.el.getAttribute("src")) return;
    const d = this.duration;
    this.el.currentTime = d > 0 ? clamp(s, 0, Math.max(d - 0.25, 0)) : Math.max(0, s);
    this.updatePosition();
    bus.emit("time");
  }

  skip(by) { this.seek(this.position + by); }

  setRate(r) {
    this.rate = r;
    for (const el of [this.audioA, this.audioB, this.video]) { el.playbackRate = r; el.defaultPlaybackRate = r; }
    this.updatePosition();
    this.persistState(); bus.emit("player");
  }

  toggleShuffle() {
    if (!this.queue.length) { this.shuffle = !this.shuffle; this.persistState(); bus.emit("player"); return; }
    const current = this.queue[this.index];
    if (!this.shuffle) {
      this.originalQueue = [...this.queue];
      const rest = this.queue.filter((_, i) => i !== this.index);
      shuffleArray(rest);
      this.queue = [current, ...rest];
      this.index = 0;
      this.shuffle = true;
    } else {
      const restored = this.originalQueue.filter((id) => this.queue.includes(id));
      for (const id of this.queue) if (!restored.includes(id)) restored.push(id);
      this.queue = restored;
      this.index = Math.max(restored.indexOf(current), 0);
      this.shuffle = false;
    }
    this.persistState(); bus.emit("player");
  }
  setShuffle(on) { if (on !== this.shuffle) this.toggleShuffle(); }
  setRepeat(mode) { this.repeatMode = mode; this.persistState(); bus.emit("player"); }
  cycleRepeat() { this.setRepeat({ off: "all", all: "one", one: "off" }[this.repeatMode]); }

  itemEnded() {
    if (this.currentID) library.setResume(this.currentID, null);
    if (this.sleepAfterTrack) { this.sleepAfterTrack = false; this.el.currentTime = 0; bus.emit("player"); return; }
    if (this.repeatMode === "one") { this.el.currentTime = 0; this.el.play(); }
    else this.next(true);
  }

  stop() {
    this.finishFade();
    this.saveResumePosition();
    for (const el of [this.audioA, this.audioB, this.video]) { el.pause(); el.removeAttribute("src"); el.load(); this.release(el); }
    this.queue = []; this.originalQueue = []; this.index = 0; this.currentID = null;
    this.clearLoop();
    if ("mediaSession" in navigator) navigator.mediaSession.metadata = null;
    this.isPlaying = false;
    this.persistState(); bus.emit("player"); bus.emit("track");
  }

  // ---------- ticking: A-B loop, crossfade, resume saving
  tick() {
    if (!this.currentID) return;
    const time = this.position;
    if (this.loopA !== null && this.loopB !== null && time >= this.loopB) this.el.currentTime = this.loopA;
    if (this.isPlaying) {
      this.checkCrossfade(time, this.duration);
      if (Date.now() - this.lastPersist > 5000) this.persistState();
      if (Date.now() - (this.lastPositionUpdate || 0) > 5000) this.updatePosition();
    }
    bus.emit("time");
  }

  // ---------- A-B loop
  cycleLoop() {
    const pos = this.position;
    if (this.loopA === null) {
      this.loopA = pos;
      toast(`Loop start (A) set at ${formatTime(pos)}`);
    } else if (this.loopB === null) {
      if (pos <= this.loopA + 0.5) { toast("B must be after A"); return; }
      this.loopB = pos;
      toast(`Looping ${formatTime(this.loopA)} – ${formatTime(pos)}`);
      this.seek(this.loopA);
    } else {
      this.clearLoop();
      toast("Loop off");
    }
    bus.emit("player");
  }
  clearLoop() { this.loopA = null; this.loopB = null; }

  // ---------- crossfade
  checkCrossfade(time, d) {
    const fade = Prefs.get("crossfade");
    const cur = this.currentTrack;
    if (!(fade > 0) || this.fade || this.loopB !== null || this.repeatMode === "one" || this.sleepAfterTrack ||
        !cur || cur.kind !== "audio" || !(d > fade * 2 + 4) || this.el === this.video) return;
    const remaining = (d - time) / Math.max(this.rate, 0.1);
    if (remaining > fade || remaining <= 0.3) return;
    let ni;
    if (this.index + 1 < this.queue.length) ni = this.index + 1;
    else if (this.repeatMode === "all") ni = 0;
    else return;
    const nt = library.track(this.queue[ni]);
    if (!nt || nt.kind !== "audio") return;
    this.startCrossfade(ni, nt, remaining);
  }

  async startCrossfade(ni, nt, seconds) {
    const outgoing = this.el;
    const incoming = outgoing === this.audioA ? this.audioB : this.audioA;
    this.fade = { outgoing, incoming, timer: null };
    const url = await library.fileURL(nt);
    if (!url || this.fade?.incoming !== incoming) { this.fade = null; return; }
    this.connect(outgoing);
    this.connect(incoming);
    if (this.currentID) library.setResume(this.currentID, null);
    this.release(incoming);
    this.urls.set(incoming, url);
    incoming.src = url;
    incoming.playbackRate = this.rate;
    this.setGain(incoming, 0);
    incoming.play().catch(() => {});
    this.el = incoming;
    this.index = ni;
    this.currentID = nt.id;
    this.countedCurrent = true;
    library.markPlayed(nt.id);
    this.updateNowPlaying();
    this.persistState();
    bus.emit("player"); bus.emit("track");

    const gi = this.gains.get(incoming), go = this.gains.get(outgoing);
    if (gi && go && this.ctx) {
      // Equal-power curve keeps the loudness steady through the fade.
      const n = 64, up = new Float32Array(n), down = new Float32Array(n);
      for (let i = 0; i < n; i++) { const p = i / (n - 1); up[i] = Math.sin(p * Math.PI / 2); down[i] = Math.cos(p * Math.PI / 2); }
      const t0 = this.ctx.currentTime + 0.05;
      gi.gain.cancelScheduledValues(0); go.gain.cancelScheduledValues(0);
      gi.gain.setValueCurveAtTime(up, t0, seconds);
      go.gain.setValueCurveAtTime(down, t0, seconds);
    }
    this.fade.timer = setTimeout(() => this.finishFade(), seconds * 1000 + 150);
  }

  /** Ends a running crossfade at once: the new song at full volume, the old one stopped. */
  finishFade() {
    const f = this.fade;
    if (!f) return;
    this.fade = null;
    clearTimeout(f.timer);
    f.outgoing.pause();
    f.outgoing.removeAttribute("src");
    this.release(f.outgoing);
    this.setGain(f.outgoing, 1);
    this.setGain(this.el, 1);
  }

  // ---------- queue editing
  jumpToUpcoming(offset) { this.load(this.index + 1 + offset, true); }
  moveUpcoming(from, to) {
    const up = this.queue.slice(this.index + 1);
    const [x] = up.splice(from, 1);
    up.splice(to, 0, x);
    this.queue = [...this.queue.slice(0, this.index + 1), ...up];
    this.persistState(); bus.emit("player");
  }
  removeUpcoming(offset) { this.queue.splice(this.index + 1 + offset, 1); this.persistState(); bus.emit("player"); }
  clearUpcoming() { this.queue = this.queue.slice(0, this.index + 1); this.persistState(); bus.emit("player"); }

  /** Called when tracks are deleted from the library. */
  remove(ids) {
    if (!this.queue.length) return;
    const set = new Set(ids);
    if (this.currentID && set.has(this.currentID)) { this.stop(); return; }
    const cur = this.currentID;
    this.queue = this.queue.filter((id) => !set.has(id));
    this.originalQueue = this.originalQueue.filter((id) => !set.has(id));
    this.index = Math.max(this.queue.indexOf(cur), 0);
    this.persistState(); bus.emit("player");
  }

  // ---------- sleep timer
  setSleepTimer(minutes) {
    clearTimeout(this.sleepTimer);
    this.sleepTimer = null;
    this.sleepEnd = null;
    this.sleepAfterTrack = false;
    if (minutes > 0) {
      this.sleepEnd = Date.now() + minutes * 60000;
      this.sleepTimer = setTimeout(() => this.fadeOutAndPause(), minutes * 60000);
      toast(`Sleep timer: ${minutes} minutes`);
    }
    bus.emit("player");
  }
  sleepAtEndOfTrack() { this.setSleepTimer(0); this.sleepAfterTrack = true; toast("Stops at the end of this track"); bus.emit("player"); }

  async fadeOutAndPause() {
    this.finishFade();
    const el = this.el, g = this.gains.get(el);
    if (g && this.ctx) {
      g.gain.cancelScheduledValues(0);
      g.gain.setValueAtTime(g.gain.value, this.ctx.currentTime);
      g.gain.linearRampToValueAtTime(0, this.ctx.currentTime + 4);
      await new Promise((r) => setTimeout(r, 4100));
    } else {
      for (let v = 10; v >= 0; v--) { el.volume = v / 10; await new Promise((r) => setTimeout(r, 400)); }
    }
    this.pause();
    this.setGain(el, 1);
    this.sleepEnd = null;
    this.sleepTimer = null;
    bus.emit("player");
  }

  // ---------- resume and persistence
  saveResumePosition() {
    const t = this.currentTrack;
    if (!t || !(t.kind === "video" || t.duration > 600)) return;
    const pos = this.position;
    library.setResume(t.id, pos > 5 && pos < t.duration - 10 ? pos : null);
  }

  persistState() {
    this.lastPersist = Date.now();
    ls.set("pe.queue", this.queue); ls.set("pe.index", this.index); ls.set("pe.time", this.position);
    ls.set("pe.shuffle", this.shuffle); ls.set("pe.repeat", this.repeatMode); ls.set("pe.rate", this.rate);
    ls.set("pe.context", this.contextTitle);
  }

  restoreState() {
    this.repeatMode = ls.get("pe.repeat", "off");
    if (!["off", "all", "one"].includes(this.repeatMode)) this.repeatMode = "off";
    this.rate = ls.get("pe.rate", 1) || 1;
    this.shuffle = !!ls.get("pe.shuffle", false);
    this.contextTitle = ls.get("pe.context", "");
    const ids = (ls.get("pe.queue", []) || []).filter((id) => library.track(id));
    if (!ids.length) return;
    this.queue = ids;
    this.originalQueue = [...ids];
    const i = clamp(ls.get("pe.index", 0) || 0, 0, ids.length - 1);
    this.load(i, false, ls.get("pe.time", 0) || 0);
  }

  // ---------- lock screen, Control Center, car (Media Session)
  setupRemote() {
    if (!("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (a, fn) => { try { ms.setActionHandler(a, fn); } catch { /* not supported */ } };
    set("play", () => this.resume());
    set("pause", () => this.pause());
    set("nexttrack", () => this.next());
    set("previoustrack", () => this.previous());
    set("seekto", (d) => this.seek(d.seekTime));
    set("seekbackward", (d) => this.skip(-(d.seekOffset || 15)));
    set("seekforward", (d) => this.skip(d.seekOffset || 15));
    set("stop", () => this.pause());
  }

  async updateNowPlaying() {
    if (!("mediaSession" in navigator)) return;
    const t = this.currentTrack;
    if (!t) { navigator.mediaSession.metadata = null; return; }
    const art = await library.artURL(t.artworkFile);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: displayTitle(t), artist: displayArtist(t), album: t.album || "",
      artwork: art ? [{ src: art, sizes: "600x600", type: "image/jpeg" }]
        : [{ src: new URL("icon-512.png", location.href).href, sizes: "512x512", type: "image/png" }],
    });
    this.updatePosition();
  }

  updatePosition() {
    this.lastPositionUpdate = Date.now();
    try {
      const d = this.duration;
      if (d > 0 && "setPositionState" in navigator.mediaSession) {
        navigator.mediaSession.setPositionState({ duration: d, playbackRate: this.rate, position: clamp(this.position, 0, d) });
      }
    } catch { /* ignore */ }
  }

  // ---------- video helpers
  async pictureInPicture() {
    const v = this.video;
    try {
      if (v.webkitSupportsPresentationMode?.("picture-in-picture")) {
        v.webkitSetPresentationMode(v.webkitPresentationMode === "picture-in-picture" ? "inline" : "picture-in-picture");
      } else if (document.pictureInPictureEnabled) {
        if (document.pictureInPictureElement) await document.exitPictureInPicture(); else await v.requestPictureInPicture();
      } else toast("Picture in Picture is not available here.");
    } catch { toast("Picture in Picture could not start."); }
  }

  airplay() {
    const el = this.el;
    if (el.webkitShowPlaybackTargetPicker) el.webkitShowPlaybackTargetPicker();
    else toast("AirPlay is available in Safari on iPhone, iPad and Mac.");
  }
}

function shuffleArray(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

export const eq = new EqualizerStore();
export const player = new PlayerEngine();
