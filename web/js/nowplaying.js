// Mini player, Now Playing screen, scrubber, lyrics, queue and the Sound (equalizer) sheet.
import { library, displayTitle, displayArtist, subtitle } from "./library.js";
import { player, eq, EQ_FREQS, EQ_PRESETS } from "./player.js";
import { Prefs } from "./prefs.js";
import { parseLRC } from "./online.js";
import { icon } from "./icons.js";
import { $, esc, formatTime, bus, toast, actionSheet, sheet, clamp, haptic, makeReorderable } from "./util.js";
import {
  app, artHTML, hydrateArt, trackRowHTML, playlistPicker, editTrack, coverSearchSheet, shareFile, repeatMenu,
} from "./ui-common.js";

// ---------------------------------------------------------------- scrubber

/** Drag anywhere on the bar to move through the track. compact = the thin bar of the mini player. */
function makeScrubber(el, compact) {
  el.innerHTML = `<div class="scrub-track"><div class="scrub-fill"></div><div class="scrub-knob"></div></div>
    ${compact ? "" : '<div class="scrub-times"><span class="el">0:00</span><span class="rm">-0:00</span></div>'}`;
  const track = el.querySelector(".scrub-track"), fill = el.querySelector(".scrub-fill"), knob = el.querySelector(".scrub-knob");
  let dragging = null;
  const show = (time, dur) => {
    const p = dur > 0 ? clamp(time / dur, 0, 1) : 0;
    fill.style.width = p * 100 + "%";
    knob.style.left = p * 100 + "%";
    if (!compact) {
      el.querySelector(".el").textContent = formatTime(time);
      el.querySelector(".rm").textContent = "-" + formatTime(Math.max(dur - time, 0));
    }
  };
  const at = (e) => {
    const r = track.getBoundingClientRect();
    return clamp((e.clientX - r.left) / r.width, 0, 1) * player.duration;
  };
  if (!compact) {
    el.addEventListener("pointerdown", (e) => {
      if (!player.currentID) return;
      el.setPointerCapture(e.pointerId);
      el.classList.add("drag");
      dragging = at(e);
      show(dragging, player.duration);
    });
    el.addEventListener("pointermove", (e) => { if (dragging !== null) { dragging = at(e); show(dragging, player.duration); } });
    const end = () => {
      if (dragging === null) return;
      player.seek(dragging);
      dragging = null;
      el.classList.remove("drag");
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  }
  return { update() { if (dragging === null) show(player.position, player.duration); } };
}

// ---------------------------------------------------------------- mini player

export function setupMiniPlayer() {
  const mini = $("#mini");
  mini.innerHTML = `<div class="mini-scrub"></div><div class="mini-row">
    <div class="mini-art"></div><div class="tx"><div class="t1"></div><div class="t2"></div></div>
    <button class="iconbtn" data-prev aria-label="Previous">${icon("prev")}</button>
    <button class="iconbtn big" data-toggle aria-label="Play"></button>
    <button class="iconbtn" data-next aria-label="Next">${icon("next")}</button></div>`;
  const scrub = makeScrubber(mini.querySelector(".mini-scrub"), true);
  let shownArt = undefined;
  const render = () => {
    const t = player.currentTrack;
    document.body.classList.toggle("has-mini", !!t);
    if (!t) return;
    mini.querySelector(".t1").textContent = displayTitle(t);
    mini.querySelector(".t2").innerHTML = `${player.shuffle ? icon("shuffle", "tiny") : ""}${player.repeatMode !== "off" ? icon(player.repeatMode === "one" ? "repeat1" : "repeat", "tiny") : ""}${esc(displayArtist(t))}`;
    mini.querySelector("[data-toggle]").innerHTML = icon(player.isPlaying ? "pause" : "play");
    if (shownArt !== t.artworkFile + t.id) {
      shownArt = t.artworkFile + t.id;
      mini.querySelector(".mini-art").innerHTML = artHTML(t, "sm");
      hydrateArt(mini);
    }
  };
  bus.on("player", render);
  bus.on("track", render);
  bus.on("library", render);
  bus.on("artwork", () => { shownArt = undefined; render(); });
  bus.on("time", () => scrub.update());
  mini.addEventListener("click", (e) => {
    if (e.target.closest("[data-prev]")) return player.previous();
    if (e.target.closest("[data-next]")) return player.next();
    if (e.target.closest("[data-toggle]")) return player.togglePlay();
    if (!swiped) openNowPlaying();
  });
  // Swipe up opens Now Playing; left/right changes track.
  let sx = 0, sy = 0, swiped = false;
  mini.addEventListener("pointerdown", (e) => { sx = e.clientX; sy = e.clientY; swiped = false; });
  mini.addEventListener("pointerup", (e) => {
    const dx = e.clientX - sx, dy = e.clientY - sy;
    if (dy < -30 && Math.abs(dy) > Math.abs(dx)) { swiped = true; openNowPlaying(); }
    else if (dx < -60) { swiped = true; player.next(); }
    else if (dx > 60) { swiped = true; player.previous(); }
  });
  render();
}

// ---------------------------------------------------------------- Now Playing

let np = null;

export function openNowPlaying() {
  if (!player.currentTrack) return;
  if (np) return;
  const layer = document.createElement("div");
  layer.className = "np";
  layer.innerHTML = `<div class="np-bg"><div class="np-blur"></div><div class="np-shade"></div></div>
    <div class="np-in">
      <div class="np-head"><button class="iconbtn" data-close aria-label="Close">${icon("down")}</button>
        <div class="np-from"><div>PLAYING FROM</div><div class="np-ctx"></div></div>
        <button class="iconbtn" data-menu aria-label="More">${icon("more")}</button></div>
      <div class="np-stage"></div>
      <div class="np-title"><div class="tx"><div class="t1"></div><div class="t2"></div></div><button class="iconbtn" data-fav aria-label="Favorite"></button></div>
      <div class="np-scrub"></div>
      <div class="np-controls"></div>
      <div class="np-volume" hidden>${icon("volume", "dimc")}<input type="range" min="0" max="1" step="0.01" class="vol"></div>
      <div class="np-bar"></div>
    </div>`;
  document.body.appendChild(layer);
  document.body.classList.add("np-open");
  requestAnimationFrame(() => layer.classList.add("open"));
  const scrub = makeScrubber(layer.querySelector(".np-scrub"), false);
  let showLyrics = false, stageKey = "", lyricsLines = null, lyricsFor = null, lyricsSearched = new Set();

  const close = () => {
    layer.classList.remove("open");
    document.body.classList.remove("np-open");
    offs.forEach((f) => f());
    // Keep the video element alive for playback; move it out of the closing screen.
    if (player.video.parentNode && layer.contains(player.video)) {
      document.getElementById("video-park").appendChild(player.video);
    }
    setTimeout(() => layer.remove(), 300);
    np = null;
  };

  const render = () => {
    const t = player.currentTrack;
    if (!t) { close(); return; }
    layer.querySelector(".np-ctx").textContent = player.contextTitle || "Library";
    layer.querySelector(".t1").textContent = displayTitle(t);
    layer.querySelector(".t2").textContent = displayArtist(t);
    layer.querySelector("[data-fav]").innerHTML = icon(t.favorite ? "heartFill" : "heart", t.favorite ? "brandc" : "");
    renderStage(t);
    renderControls(t);
    renderBar(t);
  };

  const renderStage = (t) => {
    const stage = layer.querySelector(".np-stage");
    const key = `${t.id}|${t.kind}|${showLyrics}|${t.artworkFile}`;
    stage.classList.toggle("paused", !player.isPlaying);
    if (key === stageKey) return;
    stageKey = key;
    // Blurred backdrop from the cover.
    const blur = layer.querySelector(".np-blur");
    blur.style.backgroundImage = "";
    if (t.artworkFile) library.artURL(t.artworkFile).then((u) => { if (u) blur.style.backgroundImage = `url("${u}")`; });
    if (t.kind === "video") {
      stage.className = "np-stage video";
      stage.innerHTML = `<div class="video-box"></div><button class="pipbtn" data-pip aria-label="Picture in Picture">${icon("pip")}</button>`;
      stage.querySelector(".video-box").appendChild(player.video);
      player.video.controls = false;
      player.video.onclick = () => player.togglePlay();
    } else if (showLyrics) {
      stage.className = "np-stage lyrics";
      stage.innerHTML = '<div class="lyrics-box"></div>';
      renderLyrics(t);
    } else {
      stage.className = "np-stage art-stage" + (player.isPlaying ? "" : " paused");
      stage.innerHTML = `<div class="art-wrap">${artHTML(t, "npart")}<div class="zones"><i data-z="-10"></i><i data-z="fav"></i><i data-z="10"></i></div><div class="flash"></div></div>`;
      hydrateArt(stage);
      wireZones(stage, t);
    }
  };

  // Double-tap left / right to jump 10 seconds, the middle to favorite. Swipe to change track.
  const wireZones = (stage) => {
    let last = 0, lastZone = null, sx = 0, sy = 0;
    const zones = stage.querySelector(".zones");
    zones.addEventListener("pointerdown", (e) => { sx = e.clientX; sy = e.clientY; });
    zones.addEventListener("pointerup", (e) => {
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (dy > 80 && Math.abs(dy) > Math.abs(dx)) return close();
      if (dx < -60) return player.next();
      if (dx > 60) return player.previous();
      const z = e.target.closest("[data-z]")?.dataset.z;
      const now = Date.now();
      if (z && z === lastZone && now - last < 350) {
        last = 0;
        if (z === "fav") { const t = player.currentTrack; flash(t.favorite ? "heart" : "heartFill"); library.toggleFavorite(t.id); }
        else { player.skip(+z); flash(+z < 0 ? "back10" : "fwd10"); }
      } else { last = now; lastZone = z; }
    });
  };

  const flash = (name) => {
    haptic();
    const f = layer.querySelector(".flash");
    if (!f) return;
    f.innerHTML = icon(name);
    f.classList.remove("show");
    void f.offsetWidth;
    f.classList.add("show");
  };

  const renderLyrics = async (t) => {
    const box = layer.querySelector(".lyrics-box");
    if (!box) return;
    if (!t.lyrics) {
      if (Prefs.get("autoLyrics") && !lyricsSearched.has(t.id)) {
        lyricsSearched.add(t.id);
        box.innerHTML = '<div class="ly-msg">Looking for lyrics…</div>';
        const ok = await library.fetchLyrics(t.id);
        if (player.currentID !== t.id || !showLyrics) return;
        if (ok) { stageKey = ""; renderStage(library.track(t.id)); return; }
      }
      box.innerHTML = `<div class="ly-msg">No lyrics for this song.<div class="ly-btns"><button class="btn tonal small" data-ly="search">Search Online</button>
        <button class="btn tonal small" data-ly="add">Add Manually</button></div></div>`;
      box.onclick = async (e) => {
        const a = e.target.closest("[data-ly]")?.dataset.ly;
        if (a === "add") editTrack(t);
        if (a === "search") {
          box.innerHTML = '<div class="ly-msg">Looking for lyrics…</div>';
          const ok = await library.fetchLyrics(t.id);
          if (!ok) toast("No lyrics found");
          stageKey = ""; renderStage(library.track(t.id));
        }
      };
      return;
    }
    lyricsLines = parseLRC(t.lyrics);
    lyricsFor = t.id;
    if (!lyricsLines) {
      box.innerHTML = `<div class="ly-plain">${esc(t.lyrics)}</div>`;
      return;
    }
    box.innerHTML = `<div class="ly-pad"></div>${lyricsLines.map((l, i) => `<div class="ly-line" data-i="${i}">${esc(l.text) || "♪"}</div>`).join("")}<div class="ly-pad"></div>`;
    box.onclick = (e) => { const l = e.target.closest("[data-i]"); if (l) player.seek(lyricsLines[+l.dataset.i].time); };
    updateLyrics(true);
  };

  let lyIndex = -1;
  const updateLyrics = (force = false) => {
    if (!showLyrics || !lyricsLines || lyricsFor !== player.currentID) return;
    const time = player.position + 0.25;
    let i = -1;
    for (let k = 0; k < lyricsLines.length; k++) { if (lyricsLines[k].time <= time) i = k; else break; }
    if (i === lyIndex && !force) return;
    lyIndex = i;
    const box = layer.querySelector(".lyrics-box");
    if (!box) return;
    box.querySelectorAll(".ly-line.on").forEach((x) => x.classList.remove("on"));
    const el = box.querySelector(`[data-i="${i}"]`);
    if (el) {
      el.classList.add("on");
      box.scrollTo({ top: el.offsetTop - box.clientHeight / 2 + el.clientHeight / 2, behavior: force ? "auto" : "smooth" });
    }
  };

  const renderControls = (t) => {
    const c = layer.querySelector(".np-controls");
    const video = t.kind === "video";
    c.innerHTML = `${video ? `<button class="iconbtn" data-skip="-15">${icon("back15")}</button>` : ""}
      <button class="iconbtn xl" data-prev>${icon("prev")}</button>
      <button class="playbig" data-toggle>${icon(player.isPlaying ? "pause" : "play")}</button>
      <button class="iconbtn xl" data-next>${icon("next")}</button>
      ${video ? `<button class="iconbtn" data-skip="15">${icon("fwd15")}</button>` : ""}`;
  };

  const speedText = (r) => (Number.isInteger(r) ? `${r}×` : `${r}×`);

  const renderBar = (t) => {
    const b = layer.querySelector(".np-bar");
    const sleeping = player.sleepEnd || player.sleepAfterTrack;
    b.innerHTML = `
      <button class="iconbtn ${t.kind === "video" ? "ghost" : ""}" data-lyrics aria-label="Lyrics">${icon(showLyrics ? "quoteFill" : "quote")}</button>
      <button class="speed" data-speed>${speedText(player.rate)}</button>
      <button class="iconbtn" data-airplay aria-label="AirPlay">${icon("airplay")}</button>
      <button class="iconbtn ${sleeping ? "brandc" : ""}" data-sleep aria-label="Sleep timer">${icon("moon")}<span class="sleep-left"></span></button>
      <button class="ab ${player.loopA !== null ? "on" : ""}" data-ab>${player.loopA !== null && player.loopB === null ? "A–" : "A-B"}</button>
      <button class="iconbtn ${eq.enabled ? "brandc" : ""}" data-sound aria-label="Sound">${icon("sliders")}</button>
      <button class="iconbtn" data-queue aria-label="Queue">${icon("list")}</button>`;
    updateSleep();
  };

  const updateSleep = () => {
    const s = layer.querySelector(".sleep-left");
    if (!s) return;
    if (player.sleepEnd) {
      const left = Math.max(0, (player.sleepEnd - Date.now()) / 1000);
      s.textContent = formatTime(left);
    } else s.textContent = "";
  };

  layer.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const t = player.currentTrack;
    if (b.dataset.close !== undefined) close();
    else if (b.dataset.toggle !== undefined) { haptic(); player.togglePlay(); }
    else if (b.dataset.prev !== undefined) { haptic(); player.previous(); }
    else if (b.dataset.next !== undefined) { haptic(); player.next(); }
    else if (b.dataset.skip) player.skip(+b.dataset.skip);
    else if (b.dataset.fav !== undefined) library.toggleFavorite(t.id);
    else if (b.dataset.pip !== undefined) player.pictureInPicture();
    else if (b.dataset.lyrics !== undefined) { if (t.kind === "audio") { showLyrics = !showLyrics; lyIndex = -1; render(); } }
    else if (b.dataset.airplay !== undefined) player.airplay();
    else if (b.dataset.ab !== undefined) { haptic(); player.cycleLoop(); }
    else if (b.dataset.sound !== undefined) openSound();
    else if (b.dataset.queue !== undefined) openQueue();
    else if (b.dataset.speed !== undefined) {
      actionSheet("Playback Speed", [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((r) => ({
        label: speedText(r), checked: Math.abs(player.rate - r) < 0.01, action: () => player.setRate(r),
      })));
    } else if (b.dataset.sleep !== undefined) {
      const on = player.sleepEnd || player.sleepAfterTrack;
      actionSheet("Sleep Timer", [
        ...(on ? [{ label: "Turn Off Timer", icon: "x", danger: true, action: () => player.setSleepTimer(0) }] : []),
        ...[5, 10, 15, 30, 45, 60, 90].map((m) => ({ label: `${m} minutes`, action: () => player.setSleepTimer(m) })),
        { label: "End of Current Track", checked: player.sleepAfterTrack, action: () => player.sleepAtEndOfTrack() },
      ]);
    } else if (b.dataset.menu !== undefined) {
      const r = player.repeatMode;
      actionSheet(displayTitle(t), [
        { label: "Repeat: " + (r === "off" ? "Off" : r === "all" ? "All" : "This Song"), icon: r === "one" ? "repeat1" : "repeat", action: repeatMenu },
        { label: "Shuffle: " + (player.shuffle ? "On" : "Off"), icon: "shuffle", action: () => player.toggleShuffle() },
        "-",
        { label: "Add to Playlist…", icon: "playlist", action: () => playlistPicker([t.id]) },
        { label: "Edit Info & Lyrics", icon: "pencil", action: () => editTrack(t) },
        { label: t.kind === "video" ? "Find Poster" : "Find Cover", icon: "image", action: () => coverSearchSheet(t) },
        { label: "Share File", icon: "share", action: () => shareFile(t) },
        ...(t.sourceURL ? [{ label: "Open on YouTube", icon: "youtube", action: () => window.open(t.sourceURL, "_blank") }] : []),
      ]);
    }
  });

  // Volume: iPhone does not let web pages change the volume (use the side buttons).
  const vol = layer.querySelector(".vol");
  const probe = document.createElement("audio");
  probe.volume = 0.5;
  if (probe.volume === 0.5) {
    layer.querySelector(".np-volume").hidden = false;
    vol.value = player.el.volume;
    vol.oninput = () => { for (const el of [player.audioA, player.audioB, player.video]) el.volume = +vol.value; };
  }

  const offs = [
    bus.on("player", render),
    bus.on("track", () => { lyIndex = -1; render(); }),
    bus.on("library", render),
    bus.on("artwork", () => { stageKey = ""; render(); }),
    bus.on("eq", () => render()),
    bus.on("time", () => { scrub.update(); updateLyrics(); updateSleep(); }),
  ];
  np = { close };
  render();
  scrub.update();
}

export function closeNowPlaying() { np?.close(); }

// ---------------------------------------------------------------- queue

function openQueue() {
  const s = sheet("Queue", { left: { label: "Clear Up Next", action: () => { player.clearUpcoming(); } } });
  const render = () => {
    const cur = player.currentTrack;
    const up = player.queue.slice(player.index + 1).map((id) => library.track(id)).filter(Boolean);
    s.body.innerHTML = `${cur ? `<div class="hdr">Now Playing</div><div class="list now">${trackRowHTML(cur, 0)}</div>` : ""}
      <div class="hdr">Up Next${player.repeatMode === "all" ? " · repeats" : ""}${player.shuffle ? " · shuffled" : ""}</div>
      <div class="list up">${up.map((t, i) => trackRowHTML(t, i, { grip: true })).join("") || '<div class="empty-line">Nothing is up next.</div>'}</div>`;
    hydrateArt(s.body);
    const l = s.body.querySelector(".list.up");
    makeReorderable(l, (from, to) => player.moveUpcoming(from, to));
    l.onclick = (e) => {
      const row = e.target.closest("[data-index]");
      if (!row || e.target.closest("[data-grip]")) return;
      const i = +row.dataset.index;
      if (e.target.closest("[data-more]")) {
        actionSheet(displayTitle(up[i]), [
          { label: "Play Now", icon: "play", action: () => player.jumpToUpcoming(i) },
          { label: "Remove from Queue", icon: "x", danger: true, action: () => player.removeUpcoming(i) },
        ]);
        return;
      }
      player.jumpToUpcoming(i);
    };
  };
  const off = bus.on("player", render);
  const off2 = bus.on("track", render);
  s.onClose = () => { off(); off2(); };
  render();
}

// ---------------------------------------------------------------- sound: equalizer and crossfade

export function openSound() {
  const s = sheet("Sound");
  const label = (f) => (f >= 1000 ? `${f / 1000}k` : `${f}`);
  const render = () => {
    const cf = Prefs.get("crossfade");
    s.body.innerHTML = `
      <label class="row cell sw big"><span>Equalizer</span><input type="checkbox" data-eq ${eq.enabled ? "checked" : ""}><i class="switch"></i></label>
      <div class="presets">${EQ_PRESETS.map(([n], i) => `<button class="chip ${eq.presetName === n ? "on" : ""}" data-p="${i}">${esc(n)}</button>`).join("")}</div>
      <div class="bands ${eq.enabled ? "" : "off"}">${EQ_FREQS.map((f, b) => `<div class="band"><div class="bv">${eq.gains[b] > 0 ? "+" : ""}${Math.round(eq.gains[b])}</div>
        <div class="vslider" data-b="${b}"><div class="vs-line"></div><div class="vs-mid"></div><div class="vs-fill"></div><div class="vs-knob"></div></div><div class="bf">${label(f)}</div></div>`).join("")}</div>
      <div class="slider-row ${eq.enabled ? "" : "off"}"><div class="sl-head"><span>Preamp</span><span class="dim">${eq.preamp > 0 ? "+" : ""}${eq.preamp.toFixed(1)} dB</span></div>
        <input type="range" min="-12" max="12" step="0.5" value="${eq.preamp}" data-preamp></div>
      <div class="center"><button class="link" data-flat>Reset to Flat</button></div>
      <div class="divider"></div>
      <div class="slider-row"><div class="sl-head"><span>Crossfade</span><span class="dim">${cf ? cf + " s" : "Off"}</span></div>
        <input type="range" min="0" max="12" step="1" value="${cf}" data-cf></div>
      <div class="foot">Songs blend into each other at the end. Videos always play without crossfade.</div>
      <div class="foot">On iPhone the equalizer and crossfade use the browser's audio engine. If music stops when the screen locks, turn them off.</div>`;
    s.body.querySelectorAll(".vslider").forEach((v) => placeKnob(v, eq.gains[+v.dataset.b]));
  };
  const placeKnob = (v, value) => {
    const frac = (value + 12) / 24;
    const h = v.clientHeight || 180;
    const y = h * (1 - frac), mid = h / 2;
    v.querySelector(".vs-knob").style.top = `${y - 11}px`;
    const fill = v.querySelector(".vs-fill");
    fill.style.top = `${Math.min(mid, y)}px`;
    fill.style.height = `${Math.abs(mid - y)}px`;
  };
  s.body.addEventListener("change", (e) => {
    if (e.target.dataset.eq !== undefined) { eq.setEnabled(e.target.checked); render(); }
  });
  s.body.addEventListener("input", (e) => {
    if (e.target.dataset.preamp !== undefined) { eq.setPreamp(+e.target.value); s.body.querySelector(".slider-row .dim").textContent = `${eq.preamp > 0 ? "+" : ""}${eq.preamp.toFixed(1)} dB`; }
    if (e.target.dataset.cf !== undefined) {
      const v = +e.target.value;
      Prefs.set("crossfade", v);
      if (v > 0) player.connect(player.el);
      e.target.parentElement.querySelector(".dim").textContent = v ? v + " s" : "Off";
    }
  });
  s.body.addEventListener("click", (e) => {
    const p = e.target.closest("[data-p]");
    if (p) { eq.choose(EQ_PRESETS[+p.dataset.p]); render(); }
    if (e.target.closest("[data-flat]")) { eq.choose(EQ_PRESETS[0]); render(); }
  });
  // Vertical band sliders.
  s.body.addEventListener("pointerdown", (e) => {
    const v = e.target.closest(".vslider");
    if (!v) return;
    e.preventDefault();
    v.setPointerCapture(e.pointerId);
    const b = +v.dataset.b;
    const set = (ev) => {
      const r = v.getBoundingClientRect();
      const frac = 1 - clamp((ev.clientY - r.top) / r.height, 0, 1);
      const val = Math.round((frac * 24 - 12) * 2) / 2;
      if (val !== eq.gains[b]) {
        eq.setGain(b, val);
        placeKnob(v, val);
        v.parentElement.querySelector(".bv").textContent = `${val > 0 ? "+" : ""}${Math.round(val)}`;
        s.body.querySelectorAll(".chip.on").forEach((c) => c.classList.remove("on"));
        if (!eq.enabled) { eq.setEnabled(true); render(); }
      }
    };
    set(e);
    const move = (ev) => set(ev);
    const up = () => { v.removeEventListener("pointermove", move); v.removeEventListener("pointerup", up); v.removeEventListener("pointercancel", up); };
    v.addEventListener("pointermove", move);
    v.addEventListener("pointerup", up);
    v.addEventListener("pointercancel", up);
  });
  render();
  requestAnimationFrame(render);
}

export { subtitle };
