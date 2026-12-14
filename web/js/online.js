// Online lookups: iTunes Search (covers), LRCLIB (lyrics). No API keys are needed.
// When a site blocks requests from the browser, the request goes through the download
// server's /relay instead (if a server is set up in Settings).
import { Prefs, serverBase, hasServer } from "./prefs.js";
import { fold } from "./util.js";

async function fetchDirectOrRelay(url, { json = false } = {}) {
  try {
    const r = await fetch(url, { mode: "cors" });
    if (r.ok) return json ? await r.json() : await r.blob();
    if (r.status === 404) return null;
  } catch { /* blocked by CORS or offline: try the relay */ }
  if (!hasServer()) return null;
  try {
    const r = await fetch(`${serverBase()}/relay?u=${encodeURIComponent(url)}`,
      { headers: { "X-Encore-Key": Prefs.get("serverKey") } });
    if (!r.ok) return null;
    return json ? await r.json() : await r.blob();
  } catch { return null; }
}

export const fetchImage = (url) => fetchDirectOrRelay(url);

// ---------------------------------------------------------------- covers

export async function coverSearch(term, kind = "audio", limit = 24) {
  const lang = (navigator.language || "en-US").split("-")[1] || "US";
  const countries = lang.toUpperCase() === "US" ? ["US"] : [lang.toUpperCase(), "US"];
  for (const country of countries) {
    const q = new URLSearchParams({
      term, limit: String(limit), country,
      media: kind === "video" ? "movie" : "music",
      entity: kind === "video" ? "movie" : "song",
    });
    const res = await fetchDirectOrRelay(`https://itunes.apple.com/search?${q}`, { json: true });
    const items = (res?.results || []).filter((i) => i.artworkUrl100).map((i) => ({
      thumb: i.artworkUrl100,
      full: i.artworkUrl100.replace(/\/\d+x\d+bb\./, "/600x600bb."),
      artist: i.artistName || "", title: i.trackName || "", album: i.collectionName || "",
    }));
    if (items.length) {
      const seen = new Set();
      return items.filter((i) => !seen.has(i.full) && seen.add(i.full));
    }
  }
  return [];
}

const norm = (s) => fold(s).replace(/[^a-z0-9]/g, "");

/** Picks the result that best resembles the track; null when nothing is close. */
export function bestMatch(t, results) {
  const title = norm(t.title), artist = norm(t.artist), album = norm(t.album);
  let best = null, bestScore = -1;
  for (const r of results) {
    let s = 0;
    const rt = norm(r.title), ra = norm(r.artist);
    if (title) { if (rt === title) s += 4; else if (rt.includes(title) || title.includes(rt)) s += 2; }
    if (artist) { if (ra === artist) s += 4; else if (ra.includes(artist) || artist.includes(ra)) s += 2; }
    if (album && norm(r.album) === album) s += 2;
    if (s > bestScore) { bestScore = s; best = r; }
  }
  return bestScore >= 4 ? best : null;
}

// ---------------------------------------------------------------- lyrics

/** Returns synced (LRC) lyrics when available, otherwise plain text, or null. */
export async function findLyrics({ title, artist, album, duration }) {
  if (artist && duration > 0) {
    const q = new URLSearchParams({ track_name: title, artist_name: artist, album_name: album || "", duration: String(Math.round(duration)) });
    const item = await fetchDirectOrRelay(`https://lrclib.net/api/get?${q}`, { json: true });
    const text = item && (item.syncedLyrics?.trim() || item.plainLyrics?.trim());
    if (text) return text;
  }
  const q = new URLSearchParams(artist ? { track_name: title, artist_name: artist } : { q: title });
  const items = await fetchDirectOrRelay(`https://lrclib.net/api/search?${q}`, { json: true });
  if (!Array.isArray(items) || !items.length) return null;
  const usable = items.filter((i) => !i.instrumental && (i.syncedLyrics?.trim() || i.plainLyrics?.trim()));
  const closeness = (i) => (duration > 0 ? Math.abs((i.duration || 0) - duration) : 0);
  usable.sort((a, b) => ((a.syncedLyrics ? 0 : 1) - (b.syncedLyrics ? 0 : 1)) || closeness(a) - closeness(b));
  const best = usable[0];
  if (!best || (duration > 0 && closeness(best) >= 8)) return null;
  return best.syncedLyrics?.trim() || best.plainLyrics?.trim();
}

// ---------------------------------------------------------------- LRC

/** Parses "[mm:ss.xx] text" lines. Returns [{time, text}] sorted, or null if not synced. */
export function parseLRC(text) {
  if (!text) return null;
  const lines = [];
  let offset = 0;
  for (const raw of text.split(/\r?\n/)) {
    const off = raw.match(/^\[offset:([+-]?\d+)\]/i);
    if (off) { offset = parseInt(off[1], 10) / 1000; continue; }
    const stamps = [...raw.matchAll(/\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g)];
    if (!stamps.length) continue;
    const words = raw.replace(/\[[^\]]*\]/g, "").trim();
    for (const m of stamps) {
      const t = parseInt(m[1], 10) * 60 + parseFloat(m[2].replace(":", "."));
      lines.push({ time: Math.max(t - offset, 0), text: words });
    }
  }
  if (lines.length < 2) return null;
  return lines.sort((a, b) => a.time - b.time);
}
