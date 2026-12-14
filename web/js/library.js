// The library: tracks, playlists, files, covers and lyrics. Mirrors LibraryStore in the iOS app.
import { DB } from "./db.js";
import { Prefs } from "./prefs.js";
import { readTags } from "./tags.js";
import { coverSearch, bestMatch, fetchImage, findLyrics } from "./online.js";
import { bus, uuid, nonEmpty, trimmed, compare, fold, toast, prepareImage, sleep } from "./util.js";

// ---------------------------------------------------------------- model helpers

export function newTrack(fields = {}) {
  return Object.assign({
    id: uuid(), kind: "audio", fileName: "", mime: "", size: 0,
    title: "", artist: "", album: "", genre: "", year: "", trackNumber: null,
    duration: 0, artworkFile: null, dateAdded: Date.now(), lastPlayed: null, playCount: 0,
    favorite: false, source: "files", sourceURL: null, channel: null, notes: null, lyrics: null,
    resumePosition: null,
  }, fields);
}

export const displayTitle = (t) => nonEmpty(t.title) || t.fileName.replace(/\.[^.]+$/, "") || "Untitled";
export const displayArtist = (t) => nonEmpty(t.artist) || nonEmpty(t.channel) || (t.kind === "video" ? "Video" : "Unknown Artist");
export const subtitle = (t) => [displayArtist(t), nonEmpty(t.album)].filter(Boolean).join(" · ");
export const isFromYouTube = (t) => t.source === "youtube";

export function matches(t, query) {
  const q = fold(trimmed(query));
  if (!q) return true;
  return [t.title, t.artist, t.album, t.channel, t.genre].some((v) => fold(v).includes(q));
}

export const SORTS = ["Title", "Artist", "Album", "Recently Added", "Recently Played", "Most Played", "Duration"];

export function sortTracks(list, sort) {
  const num = (t) => t.trackNumber ?? 999;
  const a = [...list];
  switch (sort) {
    case "Artist": return a.sort((x, y) => compare(displayArtist(x), displayArtist(y)) || compare(x.album, y.album) || num(x) - num(y));
    case "Album": return a.sort((x, y) => compare(x.album, y.album) || num(x) - num(y));
    case "Recently Added": return a.sort((x, y) => y.dateAdded - x.dateAdded);
    case "Recently Played": return a.sort((x, y) => (y.lastPlayed || 0) - (x.lastPlayed || 0));
    case "Most Played": return a.sort((x, y) => y.playCount - x.playCount);
    case "Duration": return a.sort((x, y) => y.duration - x.duration);
    default: return a.sort((x, y) => compare(displayTitle(x), displayTitle(y)));
  }
}

const AUDIO_EXT = /\.(mp3|m4a|aac|wav|aiff?|flac|caf|alac|opus|ogg)$/i;
const VIDEO_EXT = /\.(mp4|m4v|mov|webm)$/i;
const IMAGE_EXT = /\.(jpe?g|png|heic|webp|gif)$/i;

export function kindOf(file) {
  const type = file.type || "";
  if (type.startsWith("video/") || VIDEO_EXT.test(file.name)) return "video";
  if (type.startsWith("audio/") || AUDIO_EXT.test(file.name)) return "audio";
  return null;
}
const isImage = (f) => (f.type || "").startsWith("image/") || IMAGE_EXT.test(f.name);

/** Reads the length of a media file with a hidden player. */
export function mediaDuration(blob, kind) {
  return new Promise((resolve) => {
    const el = document.createElement(kind === "video" ? "video" : "audio");
    const url = URL.createObjectURL(blob);
    let done = false;
    const finish = (v) => { if (done) return; done = true; URL.revokeObjectURL(url); el.removeAttribute("src"); resolve(v); };
    el.preload = "metadata";
    el.muted = true;
    el.onloadedmetadata = () => finish(isFinite(el.duration) ? el.duration : 0);
    el.onerror = () => finish(0);
    setTimeout(() => finish(0), 8000);
    el.src = url;
  });
}

// ---------------------------------------------------------------- store

class LibraryStore {
  constructor() {
    this.tracks = [];
    this.playlists = [];
    this.byID = new Map();
    this.artURLs = new Map();
    this.importing = false;
    this.saveTimer = null;
  }

  async load() {
    const snap = await DB.get("meta", "library");
    if (snap) {
      this.tracks = (snap.tracks || []).map((t) => newTrack(t));
      this.playlists = snap.playlists || [];
    }
    this.reindex();
  }

  reindex() { this.byID = new Map(this.tracks.map((t) => [t.id, t])); }

  changed() {
    this.reindex();
    bus.emit("library");
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 400);
  }

  saveNow() {
    clearTimeout(this.saveTimer);
    return DB.put("meta", "library", { tracks: this.tracks, playlists: this.playlists }).catch((e) => console.error(e));
  }

  // ---------- lookup
  track(id) { return this.byID.get(id) || null; }
  get songs() { return this.tracks.filter((t) => t.kind === "audio"); }
  get videos() { return this.tracks.filter((t) => t.kind === "video"); }

  async fileURL(t) {
    const blob = await DB.get("media", t.id);
    return blob ? URL.createObjectURL(blob) : null;
  }
  fileBlob(t) { return DB.get("media", t.id); }

  /** Object URL for a cover image (cached). */
  async artURL(name) {
    if (!name) return null;
    if (this.artURLs.has(name)) return this.artURLs.get(name);
    const blob = await DB.get("art", name);
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    this.artURLs.set(name, url);
    return url;
  }

  get albums() {
    const groups = new Map();
    for (const t of this.songs) {
      const key = trimmed(t.album).toLowerCase();
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    }
    return [...groups.entries()].map(([key, list]) => {
      const tracks = [...list].sort((a, b) => (a.trackNumber ?? 999) - (b.trackNumber ?? 999) || compare(displayTitle(a), displayTitle(b)));
      const artists = new Set(list.map((t) => trimmed(t.artist).toLowerCase()));
      return {
        id: key, name: trimmed(list[0].album), tracks,
        artist: artists.size > 1 ? "Various Artists" : displayArtist(list[0]),
        year: list.map((t) => nonEmpty(t.year)).find(Boolean) || "",
        cover: tracks.find((t) => t.artworkFile) || tracks[0],
      };
    }).sort((a, b) => compare(a.name, b.name));
  }

  get artists() {
    const groups = new Map();
    for (const t of this.songs) {
      const key = displayArtist(t).toLowerCase();
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    }
    return [...groups.entries()].map(([key, list]) => ({
      id: key, name: displayArtist(list[0]), tracks: sortTracks(list, "Album"),
      cover: list.find((t) => t.artworkFile) || list[0],
    })).sort((a, b) => compare(a.name, b.name));
  }

  // ---------- editing
  add(list) { if (!list.length) return; this.tracks.push(...list); this.changed(); }

  mutate(id, fn) {
    const t = this.track(id);
    if (!t) return;
    fn(t);
    this.changed();
  }

  toggleFavorite(id) { this.mutate(id, (t) => { t.favorite = !t.favorite; }); }
  markPlayed(id) { this.mutate(id, (t) => { t.playCount += 1; t.lastPlayed = Date.now(); }); }
  setResume(id, pos) {
    const t = this.track(id);
    if (!t || t.resumePosition === pos) return;
    t.resumePosition = pos;
    this.changed();
  }

  async saveArtwork(blob) {
    const name = uuid() + ".jpg";
    await DB.put("art", name, blob);
    return name;
  }

  async setArtwork(id, imageSource, square) {
    const blob = await prepareImage(imageSource, { square, max: 1200 });
    if (!blob) return;
    const name = await this.saveArtwork(blob);
    const t = this.track(id);
    if (!t) return;
    const old = t.artworkFile;
    t.artworkFile = name;
    this.changed();
    if (old) this.dropArt(old);
    bus.emit("artwork", id);
  }

  removeArtwork(id) {
    const t = this.track(id);
    if (!t?.artworkFile) return;
    const old = t.artworkFile;
    t.artworkFile = null;
    this.changed();
    this.dropArt(old);
    bus.emit("artwork", id);
  }

  dropArt(name) {
    const url = this.artURLs.get(name);
    if (url) URL.revokeObjectURL(url);
    this.artURLs.delete(name);
    DB.del("art", name).catch(() => {});
  }

  async delete(ids) {
    const set = new Set(ids);
    for (const t of this.tracks.filter((x) => set.has(x.id))) {
      await DB.del("media", t.id).catch(() => {});
      if (t.artworkFile) this.dropArt(t.artworkFile);
    }
    this.tracks = this.tracks.filter((t) => !set.has(t.id));
    for (const p of this.playlists) p.trackIDs = p.trackIDs.filter((x) => !set.has(x));
    this.changed();
  }

  // ---------- playlists
  playlist(id) { return this.playlists.find((p) => p.id === id) || null; }
  tracksIn(p) { return p.trackIDs.map((id) => this.track(id)).filter(Boolean); }
  createPlaylist(name, trackIDs = []) {
    const p = { id: uuid(), name: nonEmpty(name) || "New Playlist", trackIDs: [...trackIDs], created: Date.now() };
    this.playlists.push(p);
    this.changed();
    return p;
  }
  renamePlaylist(id, name) { const p = this.playlist(id); if (p && nonEmpty(name)) { p.name = name.trim(); this.changed(); } }
  deletePlaylist(id) { this.playlists = this.playlists.filter((p) => p.id !== id); this.changed(); }
  addToPlaylist(id, ids) { const p = this.playlist(id); if (p) { p.trackIDs.push(...ids); this.changed(); } }
  removeFromPlaylist(id, index) { const p = this.playlist(id); if (p) { p.trackIDs.splice(index, 1); this.changed(); } }
  movePlaylistTrack(id, from, to) {
    const p = this.playlist(id);
    if (!p) return;
    const [x] = p.trackIDs.splice(from, 1);
    p.trackIDs.splice(to, 0, x);
    this.changed();
  }

  // ---------- import
  /** Imports picked files. A single picked image becomes the cover of songs without one. */
  async importFiles(files) {
    const media = files.filter(kindOf);
    const images = files.filter((f) => !kindOf(f) && isImage(f));
    if (!media.length) {
      toast(images.length ? "Pick songs or videos together with the cover image." : "Nothing was imported");
      return [];
    }
    this.importing = true;
    bus.emit("importing", true);
    toast("Importing…");
    const added = [];
    let failed = 0;
    const sidecar = images.length === 1 ? images[0]
      : images.find((f) => /^(cover|folder|front|album)\./i.test(f.name)) || null;
    for (const file of media) {
      try {
        added.push(await this.importOne(file, sidecar));
      } catch (e) {
        console.error(e);
        failed++;
        if (/quota|space/i.test(String(e))) { toast("The phone is out of space for Encore."); break; }
      }
    }
    this.add(added);
    this.importing = false;
    bus.emit("importing", false);
    let msg = added.length ? `Imported ${added.length} item(s)` : "Nothing was imported";
    if (failed) msg += `, ${failed} failed`;
    toast(msg);
    if (Prefs.get("autoCovers")) this.fetchMissingCovers(added);
    return added;
  }

  async importOne(file, sidecar) {
    const kind = kindOf(file);
    const tags = kind === "audio" || /\.(m4v|mp4)$/i.test(file.name) ? await readTags(file) : {};
    const t = newTrack({
      kind, fileName: file.name, mime: file.type || "", size: file.size,
      title: tags.title || file.name.replace(/\.[^.]+$/, ""),
      artist: tags.artist || "", album: tags.album || "", genre: tags.genre || "", year: tags.year || "",
      trackNumber: tags.trackNumber || null, lyrics: tags.lyrics || null,
    });
    t.duration = await mediaDuration(file, kind);
    await DB.put("media", t.id, file);
    const cover = tags.cover || sidecar;
    if (cover) {
      try {
        const blob = await prepareImage(cover, { square: kind === "audio", max: 1200, trimBars: false });
        if (blob) t.artworkFile = await this.saveArtwork(blob);
      } catch { /* a broken cover is ignored */ }
    }
    return t;
  }

  /** Stores a finished download. */
  async addDownloaded(blob, fields, coverBlob) {
    const t = newTrack(fields);
    t.size = blob.size;
    t.duration = await mediaDuration(blob, t.kind);
    await DB.put("media", t.id, blob);
    if (coverBlob) {
      try { t.artworkFile = await this.saveArtwork(await prepareImage(coverBlob, { square: t.kind === "audio", max: 1200 })); } catch { /* ignore */ }
    }
    this.add([t]);
    return t;
  }

  async fetchMissingCovers(list, { report = false } = {}) {
    let found = 0;
    for (const t of list) {
      if (t.artworkFile || t.kind !== "audio") continue;
      const term = [t.artist, t.title].filter(Boolean).join(" ");
      if (!term) continue;
      const results = await coverSearch(term, "audio", 10);
      const best = bestMatch(t, results);
      if (best) {
        const img = await fetchImage(best.full);
        if (img) { await this.setArtwork(t.id, img, true); found++; }
      }
      await sleep(250);
    }
    if (report) toast(found ? `Found ${found} cover(s)` : "No new covers found");
  }

  async fetchLyrics(id) {
    const t = this.track(id);
    if (!t) return false;
    const text = await findLyrics({ title: nonEmpty(t.title) || displayTitle(t), artist: t.artist, album: t.album, duration: t.duration });
    if (!text) return false;
    this.mutate(id, (x) => { x.lyrics = text; });
    return true;
  }

  storageUsed() { return this.tracks.reduce((s, t) => s + (t.size || 0), 0); }
}

export const library = new LibraryStore();
