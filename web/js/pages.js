// Library and Search screens. Each page is {title, right, events, mount(body), refresh()}.
import { library, displayTitle, displayArtist, subtitle, isFromYouTube, matches, sortTracks, SORTS } from "./library.js";
import { player } from "./player.js";
import { icon } from "./icons.js";
import { esc, formatTime, toast, actionSheet, dialog, pickFiles, makeReorderable, compare } from "./util.js";
import {
  app, artHTML, hydrateArt, trackRowHTML, wireTrackList, trackMenu, playButtonsHTML, modesBarHTML,
  wirePlayButtons, emptyHTML, addTracksSheet,
} from "./ui-common.js";

export async function importFiles() {
  const files = await pickFiles("audio/*,video/*,image/*,.mp3,.m4a,.aac,.wav,.flac,.mp4,.m4v,.mov", true);
  if (files.length) await library.importFiles(files);
}

const keepScroll = (body, fn) => { const y = body.scrollTop; fn(); body.scrollTop = y; };

// ---------------------------------------------------------------- Library home

export function libraryHome() {
  const rows = [
    ["Playlists", "playlist", () => library.playlists.length, () => playlistsPage()],
    ["Artists", "mic", null, () => artistsPage()],
    ["Albums", "stack", null, () => albumsPage()],
    ["Songs", "music", () => library.songs.length, () => tracksPage("Songs", () => library.songs)],
    ["Videos", "film", () => library.videos.length, () => videosPage()],
    ["Favorites", "heart", null, () => tracksPage("Favorites", () => library.tracks.filter((t) => t.favorite), "Recently Added")],
    ["Recently Played", "clock", null, () => tracksPage("Recently Played", () => library.tracks.filter((t) => t.lastPlayed), "Recently Played")],
    ["Most Played", "chart", null, () => tracksPage("Most Played", () => library.tracks.filter((t) => t.playCount > 0), "Most Played")],
    ["From YouTube", "youtube", null, () => tracksPage("From YouTube", () => library.tracks.filter(isFromYouTube), "Recently Added")],
  ];
  let body;
  const page = {
    title: "Library", large: true, events: ["library"],
    right: [{ icon: "plusCircle", label: "Import", action: () => actionSheet(null, [
      { label: "Import Files…", icon: "folder", action: importFiles },
      { label: "Download from YouTube", icon: "download", action: () => app.selectTab("youtube") },
    ]) }],
    mount(b) { body = b; page.refresh(); },
    refresh() {
      const recent = sortTracks(library.tracks, "Recently Added").slice(0, 15);
      keepScroll(body, () => {
        body.innerHTML = `<div class="group nav">${rows.map(([t, ic, count], i) => {
          const c = count?.();
          return `<button class="row navrow" data-r="${i}">${icon(ic, "brandc")}<span>${t}</span>${c ? `<span class="dim">${c}</span>` : ""}${icon("chevron", "chev")}</button>`;
        }).join("")}</div>
        ${library.tracks.length ? `<div class="hdr big">Recently Added</div><div class="carousel">${recent.map((t, i) => `
          <button class="tile" data-i="${i}">${artHTML(t, "tile")}<div class="t1">${esc(displayTitle(t))}</div><div class="t2">${esc(displayArtist(t))}</div></button>`).join("")}</div>`
        : `${emptyHTML("library", "Your library is empty", "Tap + to import music and videos from the Files app, or download from YouTube.")}
          <div class="group"><button class="row cell" data-import>${icon("folder", "brandc")}<span>Import Files</span></button>
          <button class="row cell" data-yt>${icon("download", "brandc")}<span>Download from YouTube</span></button></div>`}`;
      });
      hydrateArt(body);
      body.onclick = (e) => {
        const r = e.target.closest("[data-r]");
        if (r) return app.push(rows[+r.dataset.r][3]());
        const tile = e.target.closest(".tile");
        if (tile) {
          const t = recent[+tile.dataset.i];
          player.play(recent, { startAt: +tile.dataset.i, context: "Recently Added" });
          if (t.kind === "video") app.openNowPlaying();
        }
        if (e.target.closest("[data-import]")) importFiles();
        if (e.target.closest("[data-yt]")) app.selectTab("youtube");
      };
      body.oncontextmenu = (e) => {
        const tile = e.target.closest(".tile");
        if (tile) { e.preventDefault(); trackMenu(recent[+tile.dataset.i]); }
      };
    },
  };
  return page;
}

// ---------------------------------------------------------------- track list with filter and sort

export function tracksPage(title, getTracks, defaultSort = "Title", { showSort = true } = {}) {
  let sort = defaultSort, query = "", body, list = [];
  const page = {
    title, events: ["library", "player"],
    right: showSort ? [{ icon: "sort", label: "Sort", action: () => actionSheet("Sort", SORTS.map((s) => ({
      label: s, checked: s === sort, action: () => { sort = s; page.refresh(); },
    }))) }] : [],
    mount(b) {
      body = b;
      body.innerHTML = `<div class="searchbar">${icon("search")}<input type="search" placeholder="Filter" class="q"></div><div class="content"></div>`;
      body.querySelector(".q").oninput = (e) => { query = e.target.value; page.refresh(); };
      wirePlayButtons(body, () => list, title);
      page.refresh();
    },
    refresh() {
      const all = getTracks();
      list = sortTracks(query ? all.filter((t) => matches(t, query)) : all, sort);
      const c = body.querySelector(".content");
      keepScroll(body, () => {
        c.innerHTML = all.length ? `${playButtonsHTML()}${modesBarHTML()}<div class="list">${list.map((t, i) => trackRowHTML(t, i)).join("")}</div>
          ${query && !list.length ? `<div class="empty-line">No results for "${esc(query)}"</div>` : ""}`
          : emptyHTML("music", "Nothing here yet", "Import files from the Library tab or download from YouTube.");
      });
      const l = c.querySelector(".list");
      if (l) wireTrackList(l, list, title);
    },
  };
  return page;
}

// ---------------------------------------------------------------- albums

function albumsPage() {
  let body;
  const page = {
    title: "Albums", events: ["library"],
    mount(b) { body = b; page.refresh(); },
    refresh() {
      const albums = library.albums;
      keepScroll(body, () => {
        body.innerHTML = albums.length ? `<div class="grid">${albums.map((a, i) => `<button class="tile" data-i="${i}">${artHTML(a.cover, "tile")}
          <div class="t1">${esc(a.name)}</div><div class="t2">${esc(a.artist)}</div></button>`).join("")}</div>`
          : emptyHTML("stack", "No albums", "Songs with an album name in their info appear here.");
      });
      hydrateArt(body);
      body.onclick = (e) => {
        const tile = e.target.closest("[data-i]");
        if (tile) app.push(albumDetail(albums[+tile.dataset.i].id));
      };
    },
  };
  return page;
}

function albumDetail(albumID) {
  let body, album;
  const page = {
    title: "", events: ["library", "player"],
    mount(b) { body = b; wirePlayButtons(body, () => album?.tracks || [], album?.name || "Album"); page.refresh(); },
    refresh() {
      album = library.albums.find((a) => a.id === albumID);
      if (!album) { body.innerHTML = emptyHTML("stack", "Album removed", ""); return; }
      const total = album.tracks.reduce((s, t) => s + t.duration, 0);
      keepScroll(body, () => {
        body.innerHTML = `<div class="album-head">${artHTML(album.cover, "hero")}
          <div class="ah1">${esc(album.name)}</div><div class="ah2 brandc">${esc(album.artist)}</div>
          <div class="ah3">${[album.year, `${album.tracks.length} songs`, formatTime(total)].filter(Boolean).join(" · ")}</div></div>
          ${playButtonsHTML()}${modesBarHTML()}
          <div class="list">${album.tracks.map((t, i) => trackRowHTML(t, i, { number: t.trackNumber || i + 1 })).join("")}</div>`;
      });
      hydrateArt(body);
      wireTrackList(body.querySelector(".list"), album.tracks, album.name);
    },
  };
  return page;
}

// ---------------------------------------------------------------- artists

function artistsPage() {
  let body;
  const page = {
    title: "Artists", events: ["library"],
    mount(b) { body = b; page.refresh(); },
    refresh() {
      const artists = library.artists;
      keepScroll(body, () => {
        body.innerHTML = artists.length ? `<div class="group">${artists.map((a, i) => `<button class="row navrow artist" data-i="${i}">
          ${artHTML(a.cover, "round")}<div class="tx"><div class="t1">${esc(a.name)}</div><div class="t2">${a.tracks.length} songs</div></div>${icon("chevron", "chev")}</button>`).join("")}</div>`
          : emptyHTML("mic", "No artists", "Import songs to see their artists here.");
      });
      hydrateArt(body);
      body.onclick = (e) => {
        const r = e.target.closest("[data-i]");
        if (!r) return;
        const a = artists[+r.dataset.i];
        app.push(tracksPage(a.name, () => library.songs.filter((t) => displayArtist(t).toLowerCase() === a.id), "Album"));
      };
    },
  };
  return page;
}

// ---------------------------------------------------------------- videos

export function videosPage() {
  let body, list = [], sort = "Recently Added";
  const page = {
    title: "Videos", events: ["library", "player"],
    right: [{ icon: "sort", label: "Sort", action: () => actionSheet("Sort", SORTS.map((s) => ({ label: s, checked: s === sort, action: () => { sort = s; page.refresh(); } }))) }],
    mount(b) { body = b; wirePlayButtons(body, () => list, "Videos"); page.refresh(); },
    refresh() {
      list = sortTracks(library.videos, sort);
      keepScroll(body, () => {
        body.innerHTML = list.length ? `${playButtonsHTML()}<div class="vgrid">${list.map((t, i) => `<div class="vtile" data-i="${i}">
          <div class="vthumb">${artHTML(t, "wide")}${t.duration ? `<span class="badge">${formatTime(t.duration)}</span>` : ""}${t.resumePosition ? `<span class="resume" style="width:${Math.min(100, (t.resumePosition / (t.duration || 1)) * 100)}%"></span>` : ""}</div>
          <div class="vtx"><div class="tx"><div class="t1">${esc(displayTitle(t))}</div><div class="t2">${esc(displayArtist(t))}</div></div>
          <button class="more" data-more>${icon("more")}</button></div></div>`).join("")}</div>`
          : emptyHTML("film", "No videos", "Download videos from YouTube or import MP4 files.");
      });
      hydrateArt(body);
      body.onclick = (e) => {
        const tile = e.target.closest("[data-i]");
        if (!tile) return;
        const t = list[+tile.dataset.i];
        if (e.target.closest("[data-more]")) return trackMenu(t);
        player.play(list, { startAt: +tile.dataset.i, context: "Videos" });
        app.openNowPlaying();
      };
    },
  };
  return page;
}

// ---------------------------------------------------------------- playlists

function playlistsPage() {
  let body;
  const page = {
    title: "Playlists", events: ["library"],
    mount(b) { body = b; page.refresh(); },
    refresh() {
      keepScroll(body, () => {
        body.innerHTML = `<div class="group"><button class="row cell" data-new>${icon("plus", "brandc")}<span>New Playlist</span></button></div>
          <div class="group">${library.playlists.map((p) => {
            const first = library.tracksIn(p).find((t) => t.artworkFile) || library.tracksIn(p)[0];
            return `<button class="row navrow artist" data-id="${p.id}">${artHTML(first, "sm")}<div class="tx"><div class="t1">${esc(p.name)}</div><div class="t2">${p.trackIDs.length} items</div></div>${icon("chevron", "chev")}</button>`;
          }).join("")}</div>`;
      });
      hydrateArt(body);
      body.onclick = async (e) => {
        if (e.target.closest("[data-new]")) {
          const name = await dialog({ title: "New Playlist", input: "", ok: "Create" });
          if (name !== null) library.createPlaylist(name);
          return;
        }
        const r = e.target.closest("[data-id]");
        if (r) app.push(playlistDetail(r.dataset.id));
      };
    },
  };
  return page;
}

function playlistDetail(id) {
  let body, items = [], editing = false;
  const page = {
    title: library.playlist(id)?.name || "Playlist", events: ["library", "player"],
    right: [{ icon: "more", label: "Playlist", action: () => actionSheet(library.playlist(id)?.name, [
      { label: "Add Items", icon: "plus", action: () => addTracksSheet(id) },
      { label: editing ? "Done Reordering" : "Reorder", icon: "grip", action: () => { editing = !editing; page.refresh(); } },
      { label: "Rename", icon: "pencil", action: async () => {
        const n = await dialog({ title: "Rename Playlist", input: library.playlist(id)?.name || "", ok: "Save" });
        if (n !== null) { library.renamePlaylist(id, n); page.setTitle?.(library.playlist(id)?.name); }
      } },
      "-",
      { label: "Delete Playlist", icon: "trash", danger: true, action: async () => {
        if (await dialog({ title: "Delete this playlist?", message: "The songs stay in your library.", ok: "Delete", danger: true })) {
          library.deletePlaylist(id); app.pop();
        }
      } },
    ]) }],
    mount(b) {
      body = b;
      wirePlayButtons(body, () => items, library.playlist(id)?.name || "Playlist");
      page.refresh();
    },
    refresh() {
      const p = library.playlist(id);
      if (!p) { body.innerHTML = emptyHTML("playlist", "Playlist removed", ""); return; }
      items = library.tracksIn(p);
      const total = items.reduce((s, t) => s + t.duration, 0);
      keepScroll(body, () => {
        body.innerHTML = `<div class="pl-head"><div class="dim">${items.length} items · ${formatTime(total)}</div>
          ${editing ? '<button class="link bold" data-done>Done</button>' : ""}</div>
          ${items.length ? playButtonsHTML() + modesBarHTML() : ""}
          <div class="list">${items.map((t, i) => trackRowHTML(t, i, { grip: editing })).join("")}</div>
          ${items.length ? "" : `${emptyHTML("playlist", "This playlist is empty", "Add songs and videos to it.")}<div class="center"><button class="btn" data-add>${icon("plus")} Add Items</button></div>`}`;
      });
      const l = body.querySelector(".list");
      wireTrackList(l, items, p.name, {
        extra: (t, i) => [{ label: "Remove from Playlist", icon: "x", action: () => library.removeFromPlaylist(id, i) }],
      });
      if (editing) makeReorderable(l, (from, to) => library.movePlaylistTrack(id, from, to));
      body.querySelector("[data-add]")?.addEventListener("click", () => addTracksSheet(id));
      body.querySelector("[data-done]")?.addEventListener("click", () => { editing = false; page.refresh(); });
    },
  };
  return page;
}

// ---------------------------------------------------------------- search

export function searchPage() {
  let body, query = "";
  const page = {
    title: "Search", large: true, events: ["library", "player"],
    mount(b) {
      body = b;
      body.innerHTML = `<div class="searchbar">${icon("search")}<input type="search" class="q" placeholder="Songs, videos, albums, artists" enterkeyhint="search"></div><div class="content"></div>`;
      body.querySelector(".q").oninput = (e) => { query = e.target.value; page.refresh(); };
      page.refresh();
    },
    refresh() {
      const c = body.querySelector(".content");
      const q = query.trim();
      if (!q) { c.innerHTML = emptyHTML("search", "Search your library", "Search your songs, videos, albums, artists and playlists."); return; }
      const lq = q.toLowerCase();
      const artists = library.artists.filter((a) => a.name.toLowerCase().includes(lq)).slice(0, 8);
      const albums = library.albums.filter((a) => a.name.toLowerCase().includes(lq) || a.artist.toLowerCase().includes(lq)).slice(0, 12);
      const songs = sortTracks(library.songs.filter((t) => matches(t, q)), "Title").slice(0, 60);
      const videos = sortTracks(library.videos.filter((t) => matches(t, q)), "Title").slice(0, 30);
      const lists = library.playlists.filter((p) => p.name.toLowerCase().includes(lq));
      const none = !artists.length && !albums.length && !songs.length && !videos.length && !lists.length;
      c.innerHTML = none ? `<div class="empty-line">No results for "${esc(q)}"</div>` : `
        ${artists.length ? `<div class="hdr">Artists</div><div class="group">${artists.map((a, i) => `<button class="row navrow artist" data-artist="${i}">${artHTML(a.cover, "round")}<div class="tx"><div class="t1">${esc(a.name)}</div><div class="t2">${a.tracks.length} songs</div></div>${icon("chevron", "chev")}</button>`).join("")}</div>` : ""}
        ${albums.length ? `<div class="hdr">Albums</div><div class="carousel">${albums.map((a, i) => `<button class="tile" data-album="${i}">${artHTML(a.cover, "tile")}<div class="t1">${esc(a.name)}</div><div class="t2">${esc(a.artist)}</div></button>`).join("")}</div>` : ""}
        ${songs.length ? `<div class="hdr">Songs</div><div class="list songs">${songs.map((t, i) => trackRowHTML(t, i)).join("")}</div>` : ""}
        ${videos.length ? `<div class="hdr">Videos</div><div class="list videos">${videos.map((t, i) => trackRowHTML(t, i)).join("")}</div>` : ""}
        ${lists.length ? `<div class="hdr">Playlists</div><div class="group">${lists.map((p) => `<button class="row navrow" data-pl="${p.id}">${icon("playlist", "brandc")}<span>${esc(p.name)}</span>${icon("chevron", "chev")}</button>`).join("")}</div>` : ""}`;
      hydrateArt(c);
      const sl = c.querySelector(".list.songs"), vl = c.querySelector(".list.videos");
      if (sl) wireTrackList(sl, songs, "Search");
      if (vl) wireTrackList(vl, videos, "Search");
      c.querySelectorAll("[data-artist]").forEach((b) => b.onclick = () => {
        const a = artists[+b.dataset.artist];
        app.push(tracksPage(a.name, () => library.songs.filter((t) => displayArtist(t).toLowerCase() === a.id), "Album"));
      });
      c.querySelectorAll("[data-album]").forEach((b) => b.onclick = () => app.push(albumDetail(albums[+b.dataset.album].id)));
      c.querySelectorAll("[data-pl]").forEach((b) => b.onclick = () => app.push(playlistDetail(b.dataset.pl)));
    },
  };
  return page;
}

export { compare, toast, subtitle };
