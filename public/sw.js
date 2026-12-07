// NEXUS app shell service worker.
// - Pages: always from the network. When the network fails, the last copy of that same page seen on this device is shown
//   read-only with a "You're offline" note (rules in /offline-copy.js), else the static offline page.
// - Copies are kept only for signed-in pages (never sign-in, API, download or export addresses) and are wiped whenever the
//   sign-in page opens, which every sign-out lands on, so the next person on a shared phone never sees them.
// - Styles and fonts from /_next/static are content-hashed and public, so they are kept to draw those copies.
importScripts("/offline-copy.js");
const { PAGES, MAX_PAGES, savablePath, isSignInPath, offlineCopy } = self.nexusOffline;
const SHELL = "nexus-shell-v4";
const STATIC = "nexus-static-v1";
const OFFLINE = "/offline.html";
const MAX_STATIC = 120;
let wipedAt = 0;

self.addEventListener("install", event => {
  event.waitUntil(caches.open(SHELL).then(cache => cache.addAll([OFFLINE, "/icons/ink/icon-192.png"])).then(() => self.skipWaiting()));
});

// A new worker takes over at once: it only changes how failures are answered, so an open page loses nothing.
self.addEventListener("activate", event => {
  const keep = [SHELL, STATIC, PAGES];
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => !keep.includes(key)).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

function wipePages() {
  wipedAt = Date.now();
  return caches.delete(PAGES);
}

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - max)).map(key => cache.delete(key)));
}

async function savePage(url, html) {
  const started = Date.now();
  const cache = await caches.open(PAGES);
  await cache.put(url, new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "x-nexus-saved-at": String(started) } }));
  // A sign-out while this copy was being written: drop it too.
  if (wipedAt >= started) return wipePages();
  await trim(PAGES, MAX_PAGES);
}

async function page(event, url) {
  try {
    const response = await fetch(event.request);
    // Landing on sign-in (a sign-out, an expired session) wipes every copy.
    if (isSignInPath(new URL(response.url || url.href).pathname)) event.waitUntil(wipePages());
    else if (response.status === 200 && !response.redirected && response.type === "basic" && savablePath(url.pathname)
      && (response.headers.get("content-type") || "").startsWith("text/html")) {
      event.waitUntil(response.clone().text().then(html => savePage(url.href, html)).catch(() => undefined));
    }
    return response;
  } catch {
    const copy = savablePath(url.pathname) && await (await caches.open(PAGES)).match(url.href);
    if (!copy) return caches.match(OFFLINE);
    return new Response(offlineCopy(await copy.text(), copy.headers.get("x-nexus-saved-at")),
      { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  }
}

async function staticAsset(request) {
  const cache = await caches.open(STATIC);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok && response.type === "basic") cache.put(request, response.clone()).then(() => trim(STATIC, MAX_STATIC)).catch(() => undefined);
  return response;
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    if (isSignInPath(url.pathname)) event.waitUntil(wipePages());
    event.respondWith(page(event, url));
    return;
  }
  if (url.pathname.startsWith("/_next/static/") && /\.(css|woff2)$/.test(url.pathname)) event.respondWith(staticAsset(request));
});

// The app (app/experience/offline-copies.tsx) sends a snapshot of a page opened inside the app (no full page load), and asks
// for a wipe at sign-out. The same rules decide whether a snapshot is kept.
self.addEventListener("message", event => {
  const data = event.data;
  if (data && data.type === "nexus-clear-pages") { event.waitUntil(wipePages()); return; }
  if (!data || data.type !== "nexus-save-page" || typeof data.url !== "string" || typeof data.html !== "string") return;
  let url;
  try { url = new URL(data.url); } catch { return; }
  if (url.origin !== self.location.origin || !savablePath(url.pathname) || data.html.length > 2_000_000) return;
  event.waitUntil(savePage(url.href, data.html));
});

// Phone notifications: the push carries no content. Fetch the member's own unread messages with their session.
self.addEventListener("push", event => {
  event.waitUntil(fetch("/api/push", { credentials: "same-origin", cache: "no-store" })
    .then(response => response.ok ? response.json() : [])
    .then(messages => messages.length
      ? Promise.all(messages.map(m => self.registration.showNotification(m.title, { body: m.body, data: m.url, icon: "/icons/ink/icon-192.png", tag: m.id })))
      : self.registration.showNotification("NEXUS", { body: "Open NEXUS for a new update.", data: "/", icon: "/icons/ink/icon-192.png" })));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const url = typeof event.notification.data === "string" && event.notification.data.startsWith("/") ? event.notification.data : "/";
  event.waitUntil(self.clients.matchAll({ type: "window" }).then(windows => {
    const open = windows.find(w => new URL(w.url).pathname === url);
    return open ? open.focus() : self.clients.openWindow(url);
  }));
});
