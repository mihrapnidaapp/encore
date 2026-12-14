// YouTube and Settings screens.
import { library } from "./library.js";
import { player } from "./player.js";
import { Prefs, hasServer, serverBase } from "./prefs.js";
import { downloads, fetchInfo, videoID, serverHealth } from "./youtube.js";
import { storageEstimate, persistStorage } from "./db.js";
import { icon } from "./icons.js";
import { esc, toast, formatBytes, dialog } from "./util.js";
import { app, emptyHTML } from "./ui-common.js";
import { importFiles } from "./pages.js";

// ---------------------------------------------------------------- YouTube

export function youtubePage() {
  let body, info = null, loading = false, error = "", quality = 0, link = "";
  const page = {
    title: "YouTube", large: true, events: ["downloads"],
    mount(b) {
      body = b;
      body.innerHTML = `
        <div class="group form yt">
          <div class="frow link-row">${icon("link", "dimc")}<input class="field q" type="url" placeholder="YouTube or YouTube Music link" autocapitalize="off" autocorrect="off" enterkeyhint="go">
            <button class="clear" data-clear hidden>${icon("xCircle")}</button></div>
          <div class="frow btns"><button class="btn tonal small" data-paste>${icon("paste")} Paste</button>
            <a class="btn tonal small" href="https://m.youtube.com" target="_blank" rel="noopener">${icon("external")} Open YouTube</a></div>
          <button class="row cell getv" data-get><span class="brandc bold">Get Video</span><span class="spin-slot"></span></button>
        </div>
        <div class="foot">Copy a link in the YouTube app (Share → Copy link), then tap Paste. The download server fetches the video and sends the file to this phone.</div>
        <div class="err-slot"></div><div class="dl-slot"></div><div class="info-slot"></div>`;
      const q = body.querySelector(".q");
      q.oninput = () => { link = q.value; body.querySelector("[data-clear]").hidden = !link; };
      q.onkeydown = (e) => { if (e.key === "Enter") fetch(); };
      body.querySelector("[data-clear]").onclick = () => { link = ""; q.value = ""; info = null; error = ""; page.refresh(); body.querySelector("[data-clear]").hidden = true; };
      body.querySelector("[data-paste]").onclick = async () => {
        try {
          const text = await navigator.clipboard.readText();
          if (!text) { toast("The clipboard is empty."); return; }
          link = text.trim(); q.value = link; body.querySelector("[data-clear]").hidden = false;
          fetch();
        } catch { toast("Paste was not allowed. Long-press the link field and choose Paste."); q.focus(); }
      };
      body.querySelector("[data-get]").onclick = () => fetch();
      body.addEventListener("click", onClick);
      if (app.pendingLink) { link = app.pendingLink; app.pendingLink = null; q.value = link; fetch(); }
      page.refresh();
    },
    refresh() {
      body.querySelector(".spin-slot").innerHTML = loading ? '<div class="spinner small"></div>' : "";
      body.querySelector("[data-get]").disabled = loading;
      body.querySelector(".err-slot").innerHTML = error ? `<div class="group"><div class="row cell err">${icon("x")}<span>${esc(error)}</span></div></div>` : "";
      if (!hasServer() && !error) {
        body.querySelector(".err-slot").innerHTML = `<div class="group"><button class="row cell" data-setup>${icon("server", "brandc")}<span>Set up the download server in Settings</span>${icon("chevron", "chev")}</button></div>`;
      }
      renderDownloads();
      renderInfo();
    },
    onShow() {
      if (app.pendingLink) { const q = body.querySelector(".q"); link = app.pendingLink; app.pendingLink = null; q.value = link; fetch(); }
    },
  };

  async function fetch() {
    const id = videoID(link);
    if (!id) { error = "This doesn't look like a YouTube link."; info = null; page.refresh(); return; }
    loading = true; error = ""; info = null; page.refresh();
    const slow = setTimeout(() => { if (loading) toast("Waking up the download server (up to a minute)…", 5000); }, 5000);
    try {
      info = await fetchInfo(id);
      const pref = Prefs.get("videoHeight");
      const fitting = info.heights.filter((h) => h <= pref);
      quality = fitting[0] || info.heights[info.heights.length - 1] || 0;
    } catch (e) {
      error = e.message;
    } finally {
      clearTimeout(slow);
      loading = false;
      page.refresh();
    }
  }

  function renderInfo() {
    const slot = body.querySelector(".info-slot");
    if (!info) { slot.innerHTML = ""; return; }
    slot.innerHTML = `<div class="group card">
      <div class="thumb16"><img src="${esc(info.thumbnail)}" alt=""></div>
      <div class="ct1">${esc(info.title)}</div>${info.channel ? `<div class="ct2">${esc(info.channel)}</div>` : ""}
      <button class="btn big" data-music ${info.hasAudio ? "" : "disabled"}>${icon("music")} Download Music (M4A)</button>
      ${info.heights.length ? `<label class="frow"><span>Video quality</span><select class="field sel" data-quality>${info.heights.map((h) => `<option value="${h}" ${h === quality ? "selected" : ""}>${h >= 720 ? h + "p HD" : h + "p"}</option>`).join("")}</select></label>
      <button class="btn big blue" data-video>${icon("film")} Download Video (MP4)</button>`
      : '<div class="foot">No video stream was offered for this video, so only music can be downloaded.</div>'}
      <div class="tiny-note">${esc(info.formats || "")}</div></div>`;
    slot.querySelector("[data-quality]")?.addEventListener("change", (e) => { quality = +e.target.value; });
  }

  function renderDownloads() {
    const slot = body.querySelector(".dl-slot");
    const jobs = downloads.jobs;
    if (!jobs.length) { slot.innerHTML = ""; return; }
    slot.innerHTML = `<div class="hdr">Downloads ${jobs.some((j) => !downloads.active.includes(j)) ? '<button class="link small" data-clearfin>Clear</button>' : ""}</div>
      <div class="group">${jobs.map((j) => {
        const active = downloads.active.includes(j);
        let status;
        if (j.state === "done") status = `<div class="ok">${j.kind === "audio" ? "Saved to Songs" : "Saved to Videos" + (j.height ? ` · ${j.height}p` : "")}</div>`;
        else if (j.state === "failed" || j.state === "cancelled") status = `<div class="bad">${esc(j.error || "Failed")}</div>`;
        else status = `<div class="prog"><div class="bar"><i style="width:${Math.round((j.progress || 0) * 100)}%"></i></div><span>${Math.round((j.progress || 0) * 100)}%</span></div>
          <div class="detail">${esc(j.detail || (j.state === "waiting" ? "Waiting…" : ""))}</div>`;
        const action = active ? `<button class="iconbtn" data-cancel="${j.id}" aria-label="Cancel">${icon("xCircle")}</button>`
          : j.state === "done" ? `<button class="iconbtn brandc" data-playdl="${j.id}" aria-label="Play">${icon("play")}</button>`
          : `<button class="iconbtn" data-retry="${j.id}" aria-label="Retry">${icon("refresh")}</button>`;
        return `<div class="row dl"><div class="dlthumb"><img src="https://i.ytimg.com/vi/${esc(j.videoID)}/mqdefault.jpg" alt="">${icon(j.kind === "audio" ? "music" : "film", "dlkind")}</div>
          <div class="tx"><div class="t1">${esc(j.title)}</div>${status}</div>${action}
          ${active ? "" : `<button class="iconbtn dimc" data-remove="${j.id}" aria-label="Remove">${icon("x")}</button>`}</div>`;
      }).join("")}</div>
      <div class="foot">Keep Encore open while the file comes to the phone. If you leave, it continues the next time you open Encore.</div>`;
  }

  function onClick(e) {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.music !== undefined) downloads.start(info, "audio", null);
    else if (b.dataset.video !== undefined) downloads.start(info, "video", quality || info.heights[0]);
    else if (b.dataset.cancel) downloads.cancel(b.dataset.cancel);
    else if (b.dataset.retry) downloads.retry(b.dataset.retry);
    else if (b.dataset.remove) downloads.remove(b.dataset.remove);
    else if (b.dataset.clearfin !== undefined) downloads.clearFinished();
    else if (b.dataset.setup !== undefined) app.selectTab("settings");
    else if (b.dataset.playdl) {
      const j = downloads.job(b.dataset.playdl);
      const t = j && library.track(j.trackID);
      if (!t) { toast("This item is no longer in the library."); return; }
      player.play([t], { context: "Downloads" });
      if (t.kind === "video") app.openNowPlaying();
    }
  }

  return page;
}

// ---------------------------------------------------------------- Settings

export function settingsPage() {
  let body;
  const toggle = (key, label) => `<label class="row cell sw"><span>${label}</span><input type="checkbox" data-pref="${key}" ${Prefs.get(key) ? "checked" : ""}><i class="switch"></i></label>`;
  const page = {
    // No live refresh: rebuilding the form would close the keyboard while typing.
    title: "Settings", large: true, events: [],
    mount(b) { body = b; page.refresh(); },
    async refresh() {
      const y = body.scrollTop;
      body.innerHTML = `
        <div class="hdr">Library</div>
        <div class="group">${toggle("autoCovers", "Find missing covers online")}${toggle("autoLyrics", "Find lyrics automatically")}${toggle("resumeLong", "Resume long tracks and videos")}
          <button class="row cell" data-a="covers">${icon("image", "brandc")}<span>Find Covers for Whole Library</span></button>
          <button class="row cell" data-a="import">${icon("folder", "brandc")}<span>Import Files…</span></button></div>
        <div class="foot">Covers come from the iTunes Search API, lyrics from LRCLIB. To move songs from the Encore iPhone app, tap Import Files and pick them in On My iPhone › Encore › Media.</div>

        <div class="hdr">Sound</div>
        <div class="group"><button class="row cell" data-a="sound">${icon("sliders", "brandc")}<span>Equalizer & Crossfade</span>${icon("chevron", "chev")}</button></div>
        <div class="foot">The lock screen, Control Center, AirPods and the car's Now Playing screen show the cover and control playback.</div>

        <div class="hdr">YouTube</div>
        <div class="group">${toggle("cleanTitles", "Clean up video titles")}
          <label class="row cell"><span>Preferred video quality</span><select class="field sel inline" data-pref-num="videoHeight">${[360, 480, 720, 1080, 1440, 2160].map((h) => `<option value="${h}" ${+Prefs.get("videoHeight") === h ? "selected" : ""}>${h}p</option>`).join("")}</select></label></div>
        <div class="foot">Clean up turns "Artist - Song (Official Video)" into artist and title.</div>

        <div class="hdr">Download Server</div>
        <div class="group form">
          <label class="frow"><span>Address</span><input class="field" data-pref-text="serverURL" type="url" placeholder="https://encore-server.onrender.com" value="${esc(Prefs.get("serverURL") || "")}" autocapitalize="off" autocorrect="off"></label>
          <label class="frow"><span>Key</span><input class="field" data-pref-text="serverKey" type="password" placeholder="ENCORE_KEY from the server" value="${esc(Prefs.get("serverKey") || "")}" autocapitalize="off" autocorrect="off"></label>
          <button class="row cell" data-a="test">${icon("server", "brandc")}<span>Test Connection</span><span class="test-out dim"></span></button></div>
        <div class="foot">The server runs yt-dlp in the cloud and is needed only for YouTube downloads. The free server sleeps when unused; the first request after a break takes about a minute.</div>

        <div class="hdr">Storage</div>
        <div class="group info"><div class="irow"><span>Media files</span><span>${library.tracks.length} items · ${formatBytes(library.storageUsed())}</span></div>
          <div class="irow"><span>Space for Encore</span><span class="quota dim">…</span></div>
          <div class="irow"><span>Protected from clean-up</span><span class="persist dim">…</span></div></div>
        <div class="foot">Files are kept inside this web app on this phone. Add Encore to the Home Screen (Share → Add to Home Screen) so iPhone keeps them.</div>

        <div class="hdr">About</div>
        <div class="group info"><div class="irow"><span>Encore Web</span><span>${esc(window.ENCORE_VERSION || "")}</span></div></div>
        <div class="foot">Encore plays music and videos stored on this device. YouTube downloads are for your own offline use.</div>`;
      body.scrollTop = y;
      body.onchange = (e) => {
        const el = e.target;
        if (el.dataset.pref) Prefs.set(el.dataset.pref, el.checked);
        if (el.dataset.prefNum) Prefs.set(el.dataset.prefNum, +el.value);
      };
      body.oninput = (e) => { const el = e.target; if (el.dataset.prefText) Prefs.set(el.dataset.prefText, el.value.trim()); };
      body.onclick = async (e) => {
        const a = e.target.closest("[data-a]")?.dataset.a;
        if (a === "covers") { toast("Looking for covers…"); library.fetchMissingCovers(library.tracks, { report: true }); }
        if (a === "import") importFiles();
        if (a === "sound") app.openSound();
        if (a === "test") testServer();
      };
      const est = await storageEstimate();
      const q = body.querySelector(".quota");
      if (q) q.textContent = est ? `${formatBytes(est.usage)} used of ${formatBytes(est.quota)}` : "Unknown";
      const persisted = await persistStorage();
      const p = body.querySelector(".persist");
      if (p) p.textContent = persisted ? "Yes" : "No (add to Home Screen)";
    },
  };

  async function testServer() {
    const out = body.querySelector(".test-out");
    if (!serverBase()) { out.textContent = "Enter the address"; return; }
    out.textContent = "Checking… (may take a minute)";
    try {
      const h = await serverHealth();
      out.textContent = `OK · yt-dlp ${h.ytdlp}${h.cookies ? " · cookies" : ""}`;
      toast("The server works");
    } catch (e) {
      out.textContent = "Failed";
      dialog({ title: "Server check failed", message: e.message || "Can't reach the server.", cancel: null });
    }
  }
  return page;
}

export { emptyHTML };
