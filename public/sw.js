// NEXUS app shell service worker.
// - Pages: a page this person has seen today opens from its last copy at once, and the page itself takes its place as soon as it has come. A page
//   with a form in it, or one that was not seen, waits for the network. When the network fails, the copy says when it was seen; without one the
//   static offline page is shown. What may be kept, for whom, for how long, and what may open at once: /offline-copy.js.
// - Copies belong to one person in one role. They are wiped whenever the sign-in page opens, which every sign-out lands on, and when a page of
//   somebody else arrives, so the next person on a shared phone never sees them.
// - Styles and fonts from /_next/static are content-hashed and public, so they are kept to draw those copies.
importScripts("/offline-copy.js");
const { PAGES, MAX_PAGES, KEEP_MS, savablePath, isSignInPath, ownerOf, mayKeep, mayOpenAtOnce, putPartsInPlace, offlineCopy } = self.nexusOffline;
const SHELL = "nexus-shell-v4";
const STATIC = "nexus-static-v1";
const STATE = "nexus-state-v1";
const OFFLINE = "/offline.html";
const MAX_STATIC = 120;
let wipedAt = 0;

self.addEventListener("install", event => {
  event.waitUntil(caches.open(SHELL).then(cache => cache.addAll([OFFLINE, "/icons/ink/icon-192.png"])).then(() => self.skipWaiting()));
});

// A new worker takes over at once: it only changes how failures are answered, so an open page loses nothing.
self.addEventListener("activate", event => {
  const keep = [SHELL, STATIC, PAGES, STATE];
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => !keep.includes(key)).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

function wipePages() {
  wipedAt = Date.now();
  coming.clear();
  return caches.delete(PAGES);
}

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - max)).map(key => cache.delete(key)));
}

// Something was saved: what was seen before may no longer be true, so it is not shown at once any more. Written down, because a worker is
// stopped and started again many times a day.
let changedAt = null;
function changed() {
  changedAt = Date.now();
  coming.clear();
  return caches.open(STATE).then(state => state.put("/changed", new Response(String(changedAt))));
}
async function lastChange() {
  return changedAt ??= Number(await (await (await caches.open(STATE)).match("/changed"))?.text()) || 0;
}

const key = url => url.origin + url.pathname + url.search;

/** `asked` is when the page was asked for. */
async function savePage(url, html, asked) {
  const owner = ownerOf(html);
  if (!owner) return;
  const cache = await caches.open(PAGES), [other] = await cache.keys(), whose = other && (await cache.match(other))?.headers.get("x-nexus-owner");
  // Another person, or the same person in another role.
  if (other && whose !== owner) await caches.delete(PAGES);
  if (!mayKeep(url.pathname, owner)) return;
  // Signed out since: this page belongs to nobody here any more.
  if (wipedAt >= asked) return;
  await (await caches.open(PAGES)).put(key(url), new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "x-nexus-saved-at": String(asked), "x-nexus-owner": owner } }));
  // A sign-out while this copy was being written: drop it too.
  if (wipedAt >= asked) return wipePages();
  await trim(PAGES, MAX_PAGES);
}

/** The copy of this address, or null. Copies past their time are deleted on the way. */
async function savedPage(url) {
  if (!savablePath(url.pathname)) return null;
  const cache = await caches.open(PAGES), now = Date.now();
  for (const request of await cache.keys()) if (now - Number((await cache.match(request))?.headers.get("x-nexus-saved-at")) > KEEP_MS) await cache.delete(request);
  const copy = await cache.match(key(url));
  return copy ? { html: await copy.text(), at: Number(copy.headers.get("x-nexus-saved-at")) } : null;
}
async function copyForNow(url) {
  const copy = await savedPage(url);
  return copy && mayOpenAtOnce(putPartsInPlace(copy.html), copy.at, await lastChange(), Date.now()) ? copy : null;
}
/** A copy as a page. Only the copy's own script, its last, may run: the same rule as for the pages themselves (lib/page-headers.ts). */
function asPage(html) {
  const nonce = crypto.randomUUID(), at = html.lastIndexOf("<script>");
  return new Response(`${html.slice(0, at)}<script nonce="${nonce}">${html.slice(at + 8)}`, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "content-security-policy": `script-src 'nonce-${nonce}'; script-src-attr 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'` } });
}

/** The page from the network. `whole` settles when all of it has come and its copy is kept. */
async function fromNetwork(request, url) {
  const asked = Date.now(), response = await fetch(request);
  let whole = Promise.resolve();
  // Landing on sign-in (a sign-out, an expired session) wipes every copy.
  if (isSignInPath(new URL(response.url || url.href).pathname)) whole = wipePages();
  else if (response.status === 200 && !response.redirected && response.type === "basic" && savablePath(url.pathname)
    && (response.headers.get("content-type") || "").startsWith("text/html")) whole = response.clone().text().then(html => savePage(url, html, asked).catch(() => undefined));
  return { response, whole };
}

// Pages on their way behind a copy that is on the screen, by address. The copy asks for the answer (x-nexus-refresh) and then opens the page again,
// which is answered from here, so the page is fetched once. A worker that was stopped in between has forgotten it, and the page is asked for again.
const coming = new Map(); // { answer, told: when the copy was told to open it }

async function page(event, url) {
  const held = coming.get(key(url));
  coming.delete(key(url));
  // Only for the copy that was just told so: whoever left it and comes back later gets the page as it is then.
  if (held && Date.now() - held.told < 30_000) return held.answer;
  // A press on reload wants the page itself.
  const copy = event.request.cache === "default" ? await copyForNow(url).catch(() => null) : null;
  if (copy) {
    const answer = fromNetwork(event.request, url).then(async ({ response, whole }) => { await whole; return response.status >= 500 ? null : response; }).catch(() => null);
    coming.set(key(url), { answer });
    event.waitUntil(answer);
    return asPage(offlineCopy(copy.html, copy.at, undefined, true));
  }
  try {
    const { response, whole } = await fromNetwork(event.request, url);
    event.waitUntil(whole);
    return response;
  } catch {
    const last = await savedPage(url);
    return last ? asPage(offlineCopy(last.html, last.at)) : caches.match(OFFLINE);
  }
}

/** The copy on the screen asks: has the page come? 204: open it. */
async function refreshed(url) {
  const held = coming.get(key(url)), ok = !held || await held.answer;
  if (held && ok) held.told = Date.now();
  if (ok) return new Response(null, { status: 204 });
  coming.delete(key(url));
  return new Response(null, { status: 503 });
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
  const request = event.request, url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.method !== "GET") {
    // A form or a button that saves; not the app's own small calls.
    if (request.mode === "navigate" || request.headers.has("next-action")) event.waitUntil(changed());
    return;
  }
  if (request.mode === "navigate") {
    if (isSignInPath(url.pathname)) event.waitUntil(wipePages());
    event.respondWith(page(event, url));
    return;
  }
  if (request.headers.get("x-nexus-refresh")) { event.respondWith(refreshed(url)); return; }
  if (url.pathname.startsWith("/_next/static/") && /\.(css|woff2)$/.test(url.pathname)) event.respondWith(staticAsset(request));
});

// The app (app/experience/offline-copies.tsx) sends a snapshot of a page opened inside the app (no full page load), asks for the copy of a page
// that is being opened, and asks for a wipe at sign-out. The same rules decide.
self.addEventListener("message", event => {
  const data = event.data;
  if (data && data.type === "nexus-clear-pages") { event.waitUntil(wipePages()); return; }
  if (!data || typeof data.url !== "string") return;
  let url;
  try { url = new URL(data.url); } catch { return; }
  if (url.origin !== self.location.origin) return;
  if (data.type === "nexus-save-page" && typeof data.html === "string" && data.html.length <= 2_000_000) event.waitUntil(savePage(url, data.html, Date.now()));
  if (data.type === "nexus-copy") event.waitUntil(copyForNow(url).then(copy => copy && putPartsInPlace(copy.html), () => null).then(html => event.ports[0]?.postMessage(html)));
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
