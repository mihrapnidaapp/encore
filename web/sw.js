// Offline cache for the Encore web app. Bump VERSION when any file changes
// (tools/web_version.py does it together with index.html).
const VERSION = "encore-web-1.0.0";
const FILES = [
  "./", "index.html", "style.css", "manifest.json", "icon-180.png", "icon-192.png", "icon-512.png",
  "js/main.js", "js/util.js", "js/icons.js", "js/db.js", "js/prefs.js", "js/tags.js", "js/online.js",
  "js/library.js", "js/player.js", "js/youtube.js", "js/ui-common.js", "js/pages.js", "js/tabs.js", "js/nowplaying.js",
];

self.addEventListener("install", (e) => {
  // cache: "reload" skips the browser HTTP cache, so a new VERSION always stores fresh files.
  e.waitUntil(caches.open(VERSION)
    .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// App files: cache first, then network. Other sites (server, covers, lyrics) are not cached.
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request)));
});
