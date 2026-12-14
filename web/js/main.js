// App start: tabs, page stacks, mini player and Now Playing.
import { library } from "./library.js";
import { player } from "./player.js";
import { downloads, videoID } from "./youtube.js";
import { persistStorage } from "./db.js";
import { icon } from "./icons.js";
import { $, esc, bus, toast } from "./util.js";
import { app } from "./ui-common.js";
import { libraryHome, searchPage } from "./pages.js";
import { youtubePage, settingsPage } from "./tabs.js";
import { setupMiniPlayer, openNowPlaying, openSound } from "./nowplaying.js";

const TABS = [
  ["library", "Library", "library", libraryHome],
  ["search", "Search", "search", searchPage],
  ["youtube", "YouTube", "download", youtubePage],
  ["settings", "Settings", "gear", settingsPage],
];

const stacks = {};       // tab -> [{page, el, offs}]
let currentTab = null;

function pageElement(page, canGoBack) {
  const el = document.createElement("section");
  el.className = "page" + (page.large ? " large" : "");
  el.innerHTML = `<header class="navbar">
      <div class="bl">${canGoBack ? `<button class="back" data-back>${icon("back")}<span>Back</span></button>` : ""}</div>
      <div class="bt">${esc(page.title || "")}</div>
      <div class="br">${(page.right || []).map((r, i) => `<button class="iconbtn" data-right="${i}" aria-label="${esc(r.label || "")}">${icon(r.icon)}</button>`).join("")}</div>
    </header>
    <div class="body">${page.large ? `<h1 class="big-title">${esc(page.title)}</h1>` : ""}<div class="inner"></div></div>`;
  const body = el.querySelector(".body");
  // Small title appears in the bar once the large title scrolls away.
  if (page.large) body.addEventListener("scroll", () => el.classList.toggle("scrolled", body.scrollTop > 36), { passive: true });
  else el.classList.add("scrolled");
  el.querySelector("[data-back]")?.addEventListener("click", () => app.pop());
  el.querySelectorAll("[data-right]").forEach((b) => b.onclick = () => page.right[+b.dataset.right].action());
  page.setTitle = (t) => { el.querySelector(".bt").textContent = t || ""; };
  return el;
}

function mountPage(tab, page) {
  const stack = stacks[tab];
  const el = pageElement(page, stack.length > 0);
  $(`#view-${tab}`).appendChild(el);
  const inner = el.querySelector(".inner");
  // Pages render into .inner but scroll with .body.
  const body = new Proxy(inner, {
    get(target, prop) {
      if (prop === "scrollTop") return el.querySelector(".body").scrollTop;
      const v = target[prop];
      return typeof v === "function" ? v.bind(target) : v;
    },
    set(target, prop, value) {
      if (prop === "scrollTop") { el.querySelector(".body").scrollTop = value; return true; }
      target[prop] = value;
      return true;
    },
  });
  page.mount(body);
  const offs = (page.events || []).map((name) => bus.on(name, () => {
    // Only the visible page refreshes right away; others refresh when shown again.
    if (stack[stack.length - 1]?.page === page && currentTab === tab) page.refresh();
    else page.stale = true;
  }));
  stack.push({ page, el, offs });
  if (stack.length > 1) {
    const prev = stack[stack.length - 2].el;
    prev.classList.add("covered");
    el.classList.add("enter");
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove("enter")));
  }
}

app.push = (page) => mountPage(currentTab, page);

app.pop = () => {
  const stack = stacks[currentTab];
  if (stack.length < 2) return;
  const top = stack.pop();
  top.offs.forEach((f) => f());
  top.el.classList.add("leave");
  setTimeout(() => top.el.remove(), 300);
  const under = stack[stack.length - 1];
  under.el.classList.remove("covered");
  if (under.page.stale) { under.page.stale = false; under.page.refresh(); }
};

app.selectTab = (tab) => {
  if (tab === currentTab) {
    // Tapping the current tab again goes back to its first page.
    while (stacks[tab].length > 1) app.pop();
    return;
  }
  currentTab = tab;
  document.querySelectorAll(".view").forEach((v) => { v.hidden = v.id !== `view-${tab}`; });
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  if (!stacks[tab]) {
    stacks[tab] = [];
    mountPage(tab, TABS.find((t) => t[0] === tab)[3]());
  } else {
    const top = stacks[tab][stacks[tab].length - 1].page;
    if (top.stale) { top.stale = false; top.refresh(); }
    top.onShow?.();
  }
};

app.openNowPlaying = openNowPlaying;
app.openSound = openSound;

function buildShell() {
  $("#tabs").innerHTML = TABS.map(([id, label, ic]) => `<button data-tab="${id}">${icon(ic)}<span>${label}</span></button>`).join("");
  $("#tabs").onclick = (e) => { const b = e.target.closest("[data-tab]"); if (b) app.selectTab(b.dataset.tab); };
  $("#views").innerHTML = TABS.map(([id]) => `<div class="view" id="view-${id}" hidden></div>`).join("");
  $("#video-park").appendChild(player.video);
  // Download progress badge on the YouTube tab.
  const badge = () => {
    const n = downloads.active.length;
    const b = $('#tabs [data-tab="youtube"]');
    b.dataset.badge = n ? String(n) : "";
  };
  bus.on("downloads", badge);
  badge();
}

/** Links opened as …/index.html?link=<YouTube URL> (for example from a Shortcut) go to the YouTube tab. */
function handleIncomingLink() {
  const params = new URLSearchParams(location.search);
  const link = params.get("link") || params.get("url") || params.get("text");
  if (link && videoID(link)) {
    app.pendingLink = link;
    history.replaceState(null, "", location.pathname);
    app.selectTab("youtube");
    return true;
  }
  return false;
}

async function start() {
  buildShell();
  try {
    await library.load();
  } catch (e) {
    console.error(e);
    toast("The library could not be opened. Is private browsing on?", 6000);
  }
  setupMiniPlayer();
  player.restoreState();
  if (!handleIncomingLink()) app.selectTab("library");
  downloads.resumeAll();
  persistStorage();
  // Save before the app goes away.
  document.addEventListener("visibilitychange", () => { if (document.hidden) library.saveNow(); });
  // The offline cache is skipped on this computer (127.0.0.1) so edits show at once.
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  if ("serviceWorker" in navigator && !local) {
    navigator.serviceWorker.register("sw.js").catch((e) => console.warn("Offline cache not available", e));
  }
}

start();
