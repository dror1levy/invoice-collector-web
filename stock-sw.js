// The employees' app (stock.html, installed on the phone): its pages always come from the network,
// so a change on the site shows at once; the last copy is kept only to open when there is no signal.
// The cloud function's answers are not touched (another origin).
const CACHE = 'stock-app-1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim())));

self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return;
  // Asked of the site each time (owner, 2026-12-20): the site lets a browser keep a page 10 minutes,
  // and a plain fetch took that kept copy, so a change didn't show. A page not changed costs a 304.
  e.respondWith(fetch(r, { cache: 'no-cache' }).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(r, copy)); }
    return res;
  }).catch(() => caches.match(r, { ignoreSearch: r.mode === 'navigate' }).then((hit) => hit ?? Response.error())));
});
