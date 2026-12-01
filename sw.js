// Minimaler Service Worker: macht die App installierbar und hält die App-Dateien
// für schlechtes Netz unterwegs vor. Spieldaten kommen immer live aus Firebase.
const CACHE = "fahndung-v20";
const FILES = ["./", "index.html", "style.css", "app.js", "config.js", "icon.svg", "manifest.webmanifest", "felder/index.json", "felder/mueden-hohne.kml", "felder/wesendorf.kml",
  "leaflet.js", "leaflet.css", "firebase-app.js", "firebase-firestore.js"];
self.addEventListener("install", e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  // Netz zuerst (am Browser-Cache vorbei, damit Updates sofort ankommen), Cache nur als Rückfall ohne Netz
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request)));
});
