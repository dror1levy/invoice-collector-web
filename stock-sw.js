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

// A notification from the server (cloud/stock/reminders.js; owner, 2026-12-26), also with the app
// closed: {title, body, image, tag, again, open, week, id, at}; [again]: in place of the one with its tag, and heard again. A tap opens the app on what it speaks of:
// the week's shifts, or a suggestion (id) at the note written on it (at).
self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data?.json() ?? {}; } catch { /* no text in it */ }
  e.waitUntil(self.registration.showNotification(m.title || 'P&G', { body: m.body ?? '', image: m.image, tag: m.tag, renotify: !!(m.again && m.tag), lang: 'he', dir: 'rtl',
    // The notifications' logo, the snail with a bell (owner, 2026-12-28); the badge is Android's one-color icon on the status bar.
    icon: 'notice-icon-192.png', badge: 'notice-badge-96.png', data: { open: m.open, week: m.week, id: m.id, at: m.at } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const { open, ...to } = e.notification.data ?? {};
  e.waitUntil((async () => {
    const page = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find((c) => new URL(c.url).pathname.endsWith('/stock.html'));
    if (!page) return self.clients.openWindow(open ? `stock.html#${new URLSearchParams({ open, ...Object.fromEntries(Object.entries(to).filter(([, v]) => v != null)) })}` : 'stock.html');
    await page.focus();
    if (open) page.postMessage({ open, ...to });
  })());
});
