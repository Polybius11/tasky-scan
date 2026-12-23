/* Tasky Scan website: the website version is turned off (user, Dec 23 2026). This service worker replaces the old one on
   phones that saved the website version: it takes over at once (no Update button wait), deletes the saved app files,
   removes itself and reloads open pages, so they show the notice page (index.html) from the site.
   Website-only file: the app's own sw.js is mobile/tasky-scan/sw.js. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("message", e => { if (e.data === "skip") self.skipWaiting(); });
self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith("tasky-scan-")) await caches.delete(k);
    await self.clients.claim();
    await self.registration.unregister();
    for (const c of await self.clients.matchAll({ type: "window" })) { try { await c.navigate(c.url); } catch (err) {} }
  })());
});
// nothing is kept any more: every request goes to the site
