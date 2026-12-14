// YouTube downloads through the Encore download server (yt-dlp in the cloud).
// The server downloads and converts; the phone then fetches the finished file.
// Jobs are saved, so a download continues after the app is closed and opened again.
import { Prefs, serverBase, hasServer } from "./prefs.js";
import { library } from "./library.js";
import { fetchImage } from "./online.js";
import { bus, toast, uuid, sleep, formatBytes } from "./util.js";

/** Accepts watch, youtu.be, shorts, embed, live and music.youtube.com links, or a bare ID. */
export function videoID(text) {
  const s = String(text || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  const candidate = s.split(/\s+/).find((w) => w.includes("youtu")) || s;
  let u;
  try { u = new URL(candidate.includes("://") ? candidate : "https://" + candidate); } catch { return null; }
  const host = u.hostname.toLowerCase();
  if (!host.includes("youtu")) return null;
  const valid = (id) => (id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null);
  const parts = u.pathname.split("/").filter(Boolean);
  if (host.includes("youtu.be")) return valid(parts[0]);
  if (u.searchParams.get("v")) return valid(u.searchParams.get("v"));
  if (parts.length >= 2 && ["shorts", "embed", "live", "v", "e"].includes(parts[0])) return valid(parts[1]);
  return null;
}

/** "Artist - Song (Official Video)" → {artist, title}. Falls back to the channel name as artist. */
export function parseTitle(raw, channel, clean) {
  let t = raw;
  if (clean) {
    const junk = /\s*[([【][^)\]】]*(official|video|audio|lyric|visuali[sz]er|clip|\bhd\b|\bhq\b|4k|\bmv\b|m\/v|remaster|klip|sözleri|sozleri)[^)\]】]*[)\]】]/gi;
    t = t.replace(junk, "").replace(/\s*\|.*$/, "").replace(/\s+/g, " ").trim();
  }
  const ch = (channel || "").replace(" - Topic", "").replace(/VEVO$/, "").trim();
  if (clean) {
    for (const sep of [" - ", " – ", " — "]) {
      const i = t.indexOf(sep);
      if (i > 0) {
        const a = t.slice(0, i).trim(), b = t.slice(i + sep.length).trim();
        if (a && b) return { artist: a, title: b };
      }
    }
  }
  return { artist: ch, title: t || raw };
}

// ---------------------------------------------------------------- server calls

export class ServerError extends Error {}

async function call(path, { method = "GET", body = null, timeout = 90000 } = {}) {
  if (!hasServer()) throw new ServerError("Set up the download server in Settings first.");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  let r;
  try {
    r = await fetch(serverBase() + path, {
      method, signal: ctrl.signal,
      headers: { "X-Encore-Key": Prefs.get("serverKey"), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : null,
    });
  } catch (e) {
    throw new ServerError(e.name === "AbortError" ? "The server did not answer. Try again in a minute."
      : "Can't reach the download server. Check the internet connection and the server address.");
  } finally { clearTimeout(timer); }
  if (!r.ok) {
    let msg = `Server error ${r.status}.`;
    try { msg = (await r.json()).error || msg; } catch { /* not JSON */ }
    if (r.status === 401) msg = "The server key is wrong. Check it in Settings.";
    throw new ServerError(msg);
  }
  return r;
}

export async function serverHealth() {
  const r = await fetch(serverBase() + "/health", { cache: "no-store" });
  if (!r.ok) throw new ServerError(`Server error ${r.status}.`);
  const h = await r.json();
  await call("/jobs/none").catch((e) => { if (/key/i.test(e.message)) throw e; });  // checks the key
  return h;
}

/** Video info. Slow the first time after the free server has slept (about a minute). */
export async function fetchInfo(link) {
  const id = videoID(link);
  if (!id) throw new ServerError("This doesn't look like a YouTube link.");
  const r = await call(`/info?url=${encodeURIComponent(id)}`, { timeout: 150000 });
  return r.json();
}

// ---------------------------------------------------------------- download manager

const KEY = "yt.jobs";

class DownloadManager {
  constructor() {
    this.jobs = [];
    try { this.jobs = JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { this.jobs = []; }
    this.running = new Set();
  }

  save() {
    localStorage.setItem(KEY, JSON.stringify(this.jobs));
    bus.emit("downloads");
  }

  get active() { return this.jobs.filter((j) => ["waiting", "server", "transfer", "saving"].includes(j.state)); }

  /** Resumes saved jobs after the app was closed. */
  resumeAll() {
    for (const j of this.active) this.run(j.id);
  }

  start(info, kind, height) {
    const job = {
      id: uuid(), videoID: info.id, title: info.title, channel: info.channel || "",
      description: info.description || "", thumbnail: info.thumbnail, kind, height: kind === "video" ? height : null,
      state: "waiting", progress: 0, detail: "", error: "", serverJob: null, trackID: null, created: Date.now(),
    };
    this.jobs.unshift(job);
    this.save();
    toast(kind === "audio" ? "Downloading music…" : "Downloading video…");
    this.run(job.id);
  }

  job(id) { return this.jobs.find((j) => j.id === id); }

  update(id, fields) {
    const j = this.job(id);
    if (!j) return;
    Object.assign(j, fields);
    this.save();
  }

  async run(id) {
    if (this.running.has(id)) return;
    this.running.add(id);
    try {
      await this.work(id);
    } catch (e) {
      const j = this.job(id);
      if (j && j.state !== "cancelled") {
        const message = e instanceof ServerError ? e.message : (e.message || "The download failed.");
        this.update(id, { state: "failed", error: message, detail: "" });
        toast("Download failed: " + message, 4000);
      }
    } finally {
      this.running.delete(id);
    }
  }

  async work(id) {
    let j = this.job(id);
    if (!j) return;
    // 1. Ask the server to download.
    if (!j.serverJob) {
      this.update(id, { state: "server", detail: "Contacting the server…" });
      const slow = setTimeout(() => { if (this.job(id)?.detail === "Contacting the server…") this.update(id, { detail: "Waking up the server (up to a minute)…" }); }, 6000);
      try {
        const r = await call("/jobs", { method: "POST", body: { url: j.videoID, kind: j.kind, height: j.height }, timeout: 150000 });
        const sj = await r.json();
        this.update(id, { serverJob: sj.id });
      } finally { clearTimeout(slow); }
    }
    // 2. Wait for the server.
    for (;;) {
      j = this.job(id);
      if (!j || j.state === "cancelled") return;
      const s = await (await call(`/jobs/${j.serverJob}`)).json();
      if (s.state === "failed") throw new ServerError(s.error || "The server could not download this video.");
      if (s.state === "cancelled") return;
      if (s.state === "done") { this.update(id, { size: s.size }); break; }
      this.update(id, { state: "server", progress: s.progress * 0.7, detail: s.detail || (s.state === "processing" ? "Server: processing…" : "Server: starting…") });
      await sleep(1000);
    }
    // 3. Fetch the file.
    this.update(id, { state: "transfer", detail: "Saving to this phone…" });
    const blob = await this.fetchFile(id, j.serverJob);
    if (!blob) return;
    // 4. Cover, tags and the library.
    this.update(id, { state: "saving", progress: 1, detail: "" });
    j = this.job(id);
    const names = parseTitle(j.title, j.channel, Prefs.get("cleanTitles"));
    let cover = null;
    for (const name of ["maxresdefault.jpg", "sddefault.jpg", "hqdefault.jpg"]) {
      cover = await fetchImage(`https://i.ytimg.com/vi/${j.videoID}/${name}`);
      if (cover && cover.size > 2000) break;
    }
    const t = await library.addDownloaded(blob, {
      kind: j.kind, fileName: `${names.artist ? names.artist + " - " : ""}${names.title}.${j.kind === "audio" ? "m4a" : "mp4"}`,
      mime: j.kind === "audio" ? "audio/mp4" : "video/mp4",
      title: names.title, artist: names.artist, channel: j.channel || null, notes: j.description || null,
      source: "youtube", sourceURL: `https://www.youtube.com/watch?v=${j.videoID}`,
    }, cover);
    this.update(id, { state: "done", trackID: t.id, detail: "" });
    call(`/jobs/${j.serverJob}`, { method: "DELETE" }).catch(() => {});
    toast("Downloaded: " + names.title);
  }

  async fetchFile(id, serverJob) {
    const r = await call(`/jobs/${serverJob}/file`, { timeout: 60000 });
    const total = +r.headers.get("Content-Length") || this.job(id)?.size || 0;
    if (!r.body?.getReader) return r.blob();
    const reader = r.body.getReader();
    const chunks = [];
    let got = 0, last = 0;
    const started = Date.now();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (this.job(id)?.state === "cancelled") { reader.cancel(); return null; }
      chunks.push(value);
      got += value.length;
      if (Date.now() - last > 300) {
        last = Date.now();
        const speed = got / Math.max((Date.now() - started) / 1000, 0.1);
        this.update(id, {
          progress: 0.7 + (total ? (got / total) * 0.3 : 0.15),
          detail: `To phone: ${formatBytes(got)}${total ? " of " + formatBytes(total) : ""} · ${formatBytes(speed)}/s`,
        });
      }
    }
    return new Blob(chunks, { type: this.job(id)?.kind === "audio" ? "audio/mp4" : "video/mp4" });
  }

  cancel(id) {
    const j = this.job(id);
    if (!j) return;
    this.update(id, { state: "cancelled", error: "Cancelled", detail: "" });
    if (j.serverJob) call(`/jobs/${j.serverJob}`, { method: "DELETE" }).catch(() => {});
  }

  remove(id) {
    const j = this.job(id);
    if (j && this.active.includes(j)) this.cancel(id);
    this.jobs = this.jobs.filter((x) => x.id !== id);
    this.save();
  }

  retry(id) {
    const j = this.job(id);
    if (!j) return;
    this.update(id, { state: "waiting", error: "", progress: 0, detail: "", serverJob: null });
    this.run(id);
  }

  clearFinished() {
    this.jobs = this.jobs.filter((j) => this.active.includes(j));
    this.save();
  }
}

export const downloads = new DownloadManager();
