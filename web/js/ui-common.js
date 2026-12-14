// Shared UI pieces: artwork, track rows, track menus, edit info, cover search, playlist picker.
import { library, displayTitle, displayArtist, subtitle, isFromYouTube, matches } from "./library.js";
import { player } from "./player.js";
import { coverSearch, fetchImage } from "./online.js";
import { icon } from "./icons.js";
import { esc, formatTime, formatBytes, toast, actionSheet, dialog, sheet, pickFiles, bus, nonEmpty } from "./util.js";

export const app = {
  openNowPlaying: () => {},
  push: () => {},
  selectTab: () => {},
};

// ---------------------------------------------------------------- artwork

/** A cover box; the image is filled in by hydrateArt(). */
export function artHTML(t, cls = "") {
  const ph = t?.kind === "video" ? "film" : "music";
  return `<div class="art ${cls}" ${t?.artworkFile ? `data-art="${esc(t.artworkFile)}"` : ""}>${icon(ph)}</div>`;
}

export function hydrateArt(root) {
  root.querySelectorAll("[data-art]").forEach(async (el) => {
    const url = await library.artURL(el.dataset.art);
    if (url) { el.style.backgroundImage = `url("${url}")`; el.classList.add("has"); }
  });
}

// ---------------------------------------------------------------- rows

export function trackRowHTML(t, i, { number = null, grip = false, playing = false } = {}) {
  const lead = number !== null ? `<div class="num">${number}</div>` : artHTML(t, "sm");
  const cur = player.currentID === t.id;
  return `<div class="row track ${cur ? "current" : ""}" data-index="${i}" data-id="${t.id}">
    ${grip ? `<div class="grip" data-grip>${icon("grip")}</div>` : ""}
    ${lead}
    <div class="tx"><div class="t1">${cur ? `<span class="eqbars ${player.isPlaying ? "on" : ""}"><i></i><i></i><i></i></span>` : ""}${esc(displayTitle(t))}</div>
    <div class="t2">${t.favorite ? icon("heartFill", "tiny brandc") : ""}${t.kind === "video" ? icon("film", "tiny") : ""}${esc(subtitle(t))}</div></div>
    <div class="dur">${t.duration ? formatTime(t.duration) : ""}</div>
    <button class="more" data-more aria-label="More">${icon("more")}</button>
  </div>`;
}

/**
 * Wires a list of track rows: tap plays the list from that row, "⋯" opens the track menu,
 * long press opens it too. extra(t, i) may add menu items (e.g. Remove from Playlist).
 */
export function wireTrackList(container, list, context, { extra = null, onTap = null } = {}) {
  let pressTimer = null, pressed = false;
  container.onclick = (e) => {
    const row = e.target.closest(".row.track");
    if (!row || pressed) { pressed = false; return; }
    const i = +row.dataset.index;
    const t = list[i];
    if (!t) return;
    if (e.target.closest("[data-more]")) { trackMenu(t, extra ? extra(t, i) : []); return; }
    if (e.target.closest("[data-grip]")) return;
    if (onTap) return onTap(t, i);
    player.play(list, { startAt: i, context });
    if (t.kind === "video") app.openNowPlaying();
  };
  container.oncontextmenu = (e) => { if (e.target.closest(".row.track")) e.preventDefault(); };
  container.onpointerdown = (e) => {
    const row = e.target.closest(".row.track");
    if (!row || e.target.closest("button,[data-grip]")) return;
    pressed = false;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      pressed = true;
      const i = +row.dataset.index;
      if (list[i]) trackMenu(list[i], extra ? extra(list[i], i) : []);
    }, 550);
  };
  const cancel = () => clearTimeout(pressTimer);
  container.onpointerup = cancel;
  container.onpointercancel = cancel;
  container.onpointermove = (e) => { if (Math.abs(e.movementY) > 4 || Math.abs(e.movementX) > 4) cancel(); };
  hydrateArt(container);
}

// ---------------------------------------------------------------- track menu

export function trackMenu(t, extra = []) {
  const items = [
    { label: "Play Next", icon: "insertNext", action: () => { player.playNext([t.id]); toast("Playing next"); } },
    { label: "Add to Queue", icon: "append", action: () => { player.addToQueue([t.id]); toast("Added to queue"); } },
    { label: "Add to Playlist…", icon: "playlist", action: () => playlistPicker([t.id]) },
    { label: t.favorite ? "Remove from Favorites" : "Add to Favorites", icon: t.favorite ? "heartFill" : "heart", action: () => library.toggleFavorite(t.id) },
    "-",
    { label: "Edit Info", icon: "pencil", action: () => editTrack(t) },
    { label: t.kind === "video" ? "Find Poster" : "Find Cover", icon: "image", action: () => coverSearchSheet(t) },
    { label: "Share File", icon: "share", action: () => shareFile(t) },
    ...(t.sourceURL ? [{ label: "Open on YouTube", icon: "youtube", action: () => window.open(t.sourceURL, "_blank") }] : []),
    ...extra,
    "-",
    { label: "Delete", icon: "trash", danger: true, action: () => confirmDelete([t]) },
  ];
  return actionSheet(displayTitle(t), items);
}

export async function confirmDelete(tracks) {
  const title = tracks.length === 1 ? `Delete "${displayTitle(tracks[0])}"?` : `Delete ${tracks.length} items?`;
  if (!await dialog({ title, message: "The file is removed from this device.", ok: "Delete", danger: true })) return;
  const ids = tracks.map((t) => t.id);
  player.remove(ids);
  await library.delete(ids);
  toast(tracks.length === 1 ? "Deleted" : `Deleted ${tracks.length} items`);
}

/** Share sheet (Save to Files, AirDrop, …). A second tap is needed because iOS requires it. */
export async function shareFile(t) {
  const blob = await library.fileBlob(t);
  if (!blob) { toast("File not found"); return; }
  const file = new File([blob], t.fileName || `${displayTitle(t)}.${t.kind === "video" ? "mp4" : "m4a"}`,
    { type: blob.type || t.mime || (t.kind === "video" ? "video/mp4" : "audio/mp4") });
  const canShare = navigator.canShare?.({ files: [file] });
  const go = await dialog({ title: "Share File", message: `${file.name}\n${formatBytes(file.size)}`, ok: canShare ? "Share…" : "Download" });
  if (!go) return;
  if (canShare) {
    try { await navigator.share({ files: [file], title: displayTitle(t) }); } catch { /* cancelled */ }
  } else {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
}

// ---------------------------------------------------------------- playlist picker

export function playlistPicker(ids) {
  const s = sheet("Add to Playlist", { left: { label: "Cancel", action: (x) => x.close() }, right: { label: "", action: () => {} } });
  const render = () => {
    s.body.innerHTML = `<div class="group"><button class="row cell" data-new>${icon("plus", "brandc")}<span>New Playlist…</span></button></div>
      <div class="group">${library.playlists.map((p) => `<button class="row cell" data-id="${p.id}">${icon("playlist", "brandc")}<span>${esc(p.name)}</span><span class="dim">${p.trackIDs.length}</span></button>`).join("") || '<div class="empty-line">No playlists yet</div>'}</div>`;
  };
  render();
  s.body.onclick = async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.new !== undefined) {
      const name = await dialog({ title: "New Playlist", input: "", ok: "Create" });
      if (name === null) return;
      library.createPlaylist(name || "New Playlist", ids);
      toast("Added to playlist");
      s.close();
    } else if (b.dataset.id) {
      library.addToPlaylist(b.dataset.id, ids);
      toast("Added to " + library.playlist(b.dataset.id).name);
      s.close();
    }
  };
}

/** Pick tracks to add to a playlist. */
export function addTracksSheet(playlistID) {
  const sel = new Set();
  let query = "";
  const s = sheet("Add Items", {
    left: { label: "Cancel", action: (x) => x.close() },
    right: { label: "Add", bold: true, action: (x) => { library.addToPlaylist(playlistID, [...sel]); if (sel.size) toast(`Added ${sel.size} item(s)`); x.close(); } },
  });
  s.body.innerHTML = `<div class="searchbar">${icon("search")}<input type="search" placeholder="Filter" class="q"></div><div class="list pick"></div>`;
  const list = s.body.querySelector(".list");
  const render = () => {
    const items = library.tracks.filter((t) => matches(t, query)).sort((a, b) => displayTitle(a).localeCompare(displayTitle(b)));
    list.innerHTML = items.map((t) => `<div class="row track pickrow ${sel.has(t.id) ? "sel" : ""}" data-id="${t.id}">
      <div class="check">${icon("check")}</div>${artHTML(t, "sm")}<div class="tx"><div class="t1">${esc(displayTitle(t))}</div><div class="t2">${esc(subtitle(t))}</div></div></div>`).join("");
    hydrateArt(list);
    s.setTitle(sel.size ? `Add Items (${sel.size})` : "Add Items");
  };
  s.body.querySelector(".q").oninput = (e) => { query = e.target.value; render(); };
  list.onclick = (e) => {
    const row = e.target.closest("[data-id]");
    if (!row) return;
    const id = row.dataset.id;
    sel.has(id) ? sel.delete(id) : sel.add(id);
    row.classList.toggle("sel");
    s.setTitle(sel.size ? `Add Items (${sel.size})` : "Add Items");
  };
  render();
}

// ---------------------------------------------------------------- edit info

export function editTrack(orig) {
  const t = library.track(orig.id);
  if (!t) return;
  const draft = { ...t };
  const s = sheet("Edit Info", {
    left: { label: "Cancel", action: (x) => x.close() },
    right: { label: "Save", bold: true, action: (x) => save(x) },
  });
  const field = (key, label, type = "text") => `<label class="frow"><span>${label}</span>
    <input class="field" data-k="${key}" type="${type}" ${type === "number" ? 'inputmode="numeric"' : ""} value="${esc(draft[key] ?? "")}"></label>`;
  s.body.innerHTML = `
    <div class="edit-cover">${artHTML(t, t.kind === "video" ? "wide" : "lg")}
      <div class="edit-cover-btns">
        <button class="pill" data-a="photo">${icon("image")} Choose from Photos</button>
        <button class="pill" data-a="find">${icon("search")} ${t.kind === "video" ? "Find Poster" : "Find Cover"}</button>
        ${t.kind === "video" ? `<button class="pill" data-a="frame">${icon("film")} Use Frame from Video</button>` : ""}
        ${t.artworkFile ? `<button class="pill danger" data-a="remove">${icon("trash")} Remove Cover</button>` : ""}
      </div></div>
    <div class="hdr">Details</div>
    <div class="group form">
      ${field("title", "Title")}${field("artist", "Artist")}${field("album", "Album")}
      ${field("genre", "Genre")}${field("year", "Year")}${field("trackNumber", "Track #", "number")}
    </div>
    <div class="hdr">Lyrics <button class="link small" data-a="lyrics">${icon("quote")} Search Lyrics Online</button></div>
    <textarea class="field area" data-k="lyrics" rows="8" placeholder="Paste lyrics here. Timed LRC lines ([01:23.45] text) scroll with the song.">${esc(draft.lyrics || "")}</textarea>
    ${t.notes ? `<div class="hdr">Description</div><textarea class="field area" data-k="notes" rows="5">${esc(t.notes)}</textarea>` : ""}
    <div class="hdr">File</div>
    <div class="group info">
      <div class="irow"><span>Name</span><span>${esc(t.fileName)}</span></div>
      <div class="irow"><span>Size</span><span>${formatBytes(t.size)}</span></div>
      <div class="irow"><span>Length</span><span>${formatTime(t.duration)}</span></div>
      <div class="irow"><span>Plays</span><span>${t.playCount}</span></div>
      ${isFromYouTube(t) && t.sourceURL ? `<a class="irow link" href="${esc(t.sourceURL)}" target="_blank" rel="noopener">${icon("youtube")} Open on YouTube</a>` : ""}
    </div>`;
  hydrateArt(s.body);
  s.body.addEventListener("input", (e) => {
    const k = e.target.dataset.k;
    if (k) draft[k] = e.target.value;
  });
  s.body.onclick = async (e) => {
    const a = e.target.closest("[data-a]")?.dataset.a;
    if (!a) return;
    if (a === "photo") {
      const [f] = await pickFiles("image/*", false);
      if (f) { await library.setArtwork(t.id, f, t.kind === "audio"); refreshCover(); }
    } else if (a === "find") {
      coverSearchSheet(t, refreshCover);
    } else if (a === "frame") {
      const v = player.video;
      if (player.currentID !== t.id || !v.videoWidth) { toast("Play the video and pause at the frame you want."); return; }
      await library.setArtwork(t.id, v, false);
      refreshCover();
    } else if (a === "remove") {
      library.removeArtwork(t.id);
      refreshCover();
    } else if (a === "lyrics") {
      toast("Looking for lyrics…");
      const ok = await library.fetchLyrics(t.id);
      if (ok) { draft.lyrics = library.track(t.id).lyrics; s.body.querySelector('[data-k="lyrics"]').value = draft.lyrics; toast("Lyrics found"); }
      else toast("No lyrics found");
    }
  };
  const refreshCover = () => {
    const box = s.body.querySelector(".edit-cover .art");
    const fresh = library.track(t.id);
    box.outerHTML = artHTML(fresh, t.kind === "video" ? "wide" : "lg");
    hydrateArt(s.body);
  };
  function save(x) {
    library.mutate(t.id, (tr) => {
      tr.title = (draft.title || "").trim();
      tr.artist = (draft.artist || "").trim();
      tr.album = (draft.album || "").trim();
      tr.genre = (draft.genre || "").trim();
      tr.year = (draft.year || "").trim();
      const n = parseInt(draft.trackNumber, 10);
      tr.trackNumber = n > 0 ? n : null;
      tr.lyrics = nonEmpty(draft.lyrics);
      if (tr.notes !== null || draft.notes) tr.notes = nonEmpty(draft.notes);
    });
    if (player.currentID === t.id) player.updateNowPlaying();
    x.close();
  }
}

// ---------------------------------------------------------------- cover search

export function coverSearchSheet(t, after = null) {
  const s = sheet(t.kind === "video" ? "Find Poster" : "Find Cover");
  let term = [t.artist || t.channel || "", nonEmpty(t.title) || displayTitle(t)].filter(Boolean).join(" ");
  s.body.innerHTML = `<div class="searchbar">${icon("search")}<input type="search" class="q" value="${esc(term)}" enterkeyhint="search"><button class="btn small" data-go>Search</button></div>
    <div class="cover-grid"></div>`;
  const grid = s.body.querySelector(".cover-grid");
  const run = async () => {
    term = s.body.querySelector(".q").value.trim();
    if (!term) return;
    grid.innerHTML = '<div class="spinner"></div>';
    const results = await coverSearch(term, t.kind, 24);
    if (!results.length) { grid.innerHTML = '<div class="empty-line">No covers found. Try other words.</div>'; return; }
    grid.innerHTML = results.map((r, i) => `<button class="cover-item" data-i="${i}"><img src="${esc(r.thumb)}" alt="" loading="lazy"><span>${esc(r.title || r.album)}</span><span class="dim">${esc(r.artist)}</span></button>`).join("");
    grid.onclick = async (e) => {
      const b = e.target.closest("[data-i]");
      if (!b) return;
      const r = results[+b.dataset.i];
      b.classList.add("busy");
      const img = await fetchImage(r.full) || await fetchImage(r.thumb);
      if (!img) { toast("The cover could not be downloaded."); b.classList.remove("busy"); return; }
      await library.setArtwork(t.id, img, t.kind === "audio");
      toast("Cover saved");
      if (player.currentID === t.id) player.updateNowPlaying();
      after?.();
      s.close();
    };
  };
  s.body.querySelector("[data-go]").onclick = run;
  s.body.querySelector(".q").onkeydown = (e) => { if (e.key === "Enter") run(); };
  run();
}

// ---------------------------------------------------------------- play / random and mode pills

export function playButtonsHTML() {
  return `<div class="playbtns"><button class="btn tonal" data-play>${icon("play")} Play</button>
    <button class="btn tonal" data-random>${icon("shuffle")} Random</button></div>`;
}

export function modesBarHTML() {
  const r = player.repeatMode;
  return `<div class="modes">
    <button class="mode ${player.shuffle ? "on" : ""}" data-shuffle>${icon("shuffle")} Shuffle: ${player.shuffle ? "On" : "Off"}</button>
    <button class="mode ${r !== "off" ? "on" : ""}" data-repeat>${icon(r === "one" ? "repeat1" : "repeat")} Repeat: ${r === "off" ? "Off" : r === "all" ? "All" : "1 Song"}</button>
  </div>`;
}

export function repeatMenu() {
  const r = player.repeatMode;
  actionSheet("Repeat", [
    { label: "Repeat Off", icon: "arrowRight", checked: r === "off", action: () => player.setRepeat("off") },
    { label: "Repeat All (non-stop)", icon: "repeat", checked: r === "all", action: () => player.setRepeat("all") },
    { label: "Repeat 1 Song", icon: "repeat1", checked: r === "one", action: () => player.setRepeat("one") },
  ]);
}

/** Handles clicks on Play / Random / Shuffle / Repeat inside a container. */
export function wirePlayButtons(container, getList, context) {
  container.addEventListener("click", (e) => {
    if (e.target.closest("[data-play]")) {
      const list = getList();
      player.setShuffle(false);
      player.play(list, { context });
      if (list[0]?.kind === "video") app.openNowPlaying();
    } else if (e.target.closest("[data-random]")) {
      const list = getList();
      player.play(list, { shuffled: true, context });
      if (player.currentTrack?.kind === "video") app.openNowPlaying();
    } else if (e.target.closest("[data-shuffle]")) {
      player.toggleShuffle();
    } else if (e.target.closest("[data-repeat]")) {
      repeatMenu();
    }
  });
}

export function emptyHTML(ic, title, msg) {
  return `<div class="empty">${icon(ic)}<div class="et">${esc(title)}</div><div class="em">${esc(msg)}</div></div>`;
}

export { bus, displayTitle, displayArtist };
