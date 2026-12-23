/* Tasky Scan service worker: keeps every file of the app on the phone so it works with no signal.
   Cache first, nothing is ever fetched from anywhere but this site. app/assemble.py rewrites VERSION when any file changes,
   so a phone picks up a new version the next time it opens the app with a connection. */
const VERSION = "5c29a3403145";
const CACHE = "tasky-scan-" + VERSION;
const FILES = [
  "./", "index.html", "privacy.html", "support.html", "manifest.webmanifest", "scanjob.js", "scanlive.js", "hubsync.js", "riser.js", "LICENSE.txt", "eclypse-link.html", "punchxl.js", "xl.js", "svdbmake.js", "logo.js", "nla.js", "diagview.js",
  "lib/pdf.min.js", "lib/pdf.worker.min.js", "lib/jspdf.min.js", "lib/zxing.min.js", "lib/jszip.min.js",
  "icons/tasky-192.png", "icons/tasky-512.png", "icons/tasky-maskable-512.png", "icons/tasky-180.png", "icons/tasky-32.png", "icons/eclypse-wifi.png",
  "guides/Tasky Scan - How to use.pdf", "guides/Tasky Scan - Como usar.pdf", "demo/demo-job.json", "demo/demo-eclypse.xml"
];
// A new version waits until the user presses "Update" on the Jobs screen (it posts "skip"), so nothing changes in the middle of
// a scan. The first time, the app running may be an older one with no Update button: then it takes over at once (as before).
self.addEventListener("install", e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE); await c.addAll(FILES.map(f => new Request(f, { cache: "reload" })));
    let hasButton = false;
    for (const k of await caches.keys()) { if (k === CACHE || !k.startsWith("tasky-scan-")) continue; const r = await (await caches.open(k)).match("index.html"); if (r && (await r.text()).includes('id="updBar"')) hasButton = true; }
    if (!hasButton) await self.skipWaiting();
  })());
});
self.addEventListener("message", e => { if (e.data === "skip") self.skipWaiting(); else if (e.data === "version" && e.source) e.source.postMessage({ taskyScanVersion: VERSION }); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("tasky-scan-") && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    // a page it doesn't keep opens from the site, not as the app (Dec 23 2026: the privacy policy link showed the app);
    // only the app's own address falls back to the app when offline
    const path = new URL(req.url).pathname, appPath = /\/$|\/index\.html$/.test(path);
    const hit = await c.match(req, { ignoreSearch: true }) || (req.mode === "navigate" && appPath ? await c.match("index.html") : null);
    if (hit) return hit;
    try { const r = await fetch(req); if (r && r.ok && r.type === "basic") c.put(req, r.clone()); return r; }
    catch (err) { return new Response("Offline and not saved on this phone yet.", { status: 503, headers: { "Content-Type": "text/plain" } }); }
  })());
});
