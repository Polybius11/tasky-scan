/* Tasky Scan service worker: keeps every file of the app on the phone so it works with no signal.
   Cache first, nothing is ever fetched from anywhere but this site. app/assemble.py rewrites VERSION when any file changes,
   so a phone picks up a new version the next time it opens the app with a connection. */
const VERSION = "0b0d913c69b0";
const CACHE = "tasky-scan-" + VERSION;
const FILES = [
  "./", "index.html", "manifest.webmanifest", "scanjob.js", "riser.js",
  "lib/pdf.min.js", "lib/pdf.worker.min.js", "lib/jspdf.min.js", "lib/zxing.min.js",
  "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png", "icons/apple-touch-icon.png", "icons/favicon-32.png"
];
self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("tasky-scan-") && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(req, { ignoreSearch: true }) || (req.mode === "navigate" ? await c.match("index.html") : null);
    if (hit) return hit;
    try { const r = await fetch(req); if (r && r.ok && r.type === "basic") c.put(req, r.clone()); return r; }
    catch (err) { return new Response("Offline and not saved on this phone yet.", { status: 503, headers: { "Content-Type": "text/plain" } }); }
  })());
});
