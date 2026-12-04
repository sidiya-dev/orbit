// ORBIT offline support.
// - App shell + bundled fonts/libraries: cached on install, so the app opens with no network.
// - Map tiles: every tile viewed online is kept, so the camp area still shows offline.
// - API and live socket always go to the network (they can't work offline anyway).
const SHELL_CACHE = 'orbit-shell-v66';
const TILE_CACHE = 'orbit-tiles-v2'; // v1 could hold blocked (403) tiles
const MAX_TILES = 600; // ~10 MB; enough for the camp sector at several zoom levels

const SHELL = [
  '/', '/index.html', '/style.css', '/app.js', '/robots.js', '/robots.css', '/manifest.webmanifest', '/icon.svg', '/topo.svg', '/qr.html',
  '/socket.io/socket.io.js',
  '/vendor/fonts.css', '/vendor/leaflet/leaflet.css', '/vendor/leaflet/leaflet.js', '/vendor/jsQR.js', '/vendor/qrcode.js',
  '/vendor/fonts/barlow-condensed-latin-500-normal.woff2',
  '/vendor/fonts/barlow-condensed-latin-600-normal.woff2',
  '/vendor/fonts/barlow-condensed-latin-700-normal.woff2',
  '/vendor/fonts/barlow-latin-400-normal.woff2',
  '/vendor/fonts/barlow-latin-500-normal.woff2',
  '/vendor/fonts/barlow-latin-600-normal.woff2',
  '/vendor/fonts/jetbrains-mono-latin-500-normal.woff2',
  '/vendor/fonts/jetbrains-mono-latin-700-normal.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  const keep = [SHELL_CACHE, TILE_CACHE];
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => !keep.includes(k)).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function trimTiles() {
  const cache = await caches.open(TILE_CACHE);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await cache.delete(keys[i]);
}

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);

  // Map tiles: cache first, then network (and remember it).
  if (url.hostname.endsWith('tile.openstreetmap.org')) {
    e.respondWith(caches.open(TILE_CACHE).then(async (cache) => {
      const hit = await cache.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) { await cache.put(e.request, res.clone()); trimTiles(); } // only real tiles, never a 403
      return res;
    }));
    return;
  }

  if (url.origin !== location.origin) return;
  const isSocketClient = url.pathname === '/socket.io/socket.io.js';
  if (url.pathname.startsWith('/casse/') || url.pathname.startsWith('/traversee/')) return; // partner-challenge pages live apart from the app
  if (url.pathname.startsWith('/api/') || (url.pathname.startsWith('/socket.io/') && !isSocketClient)) return;

  // Bundled vendor files never change: cache first.
  if (url.pathname.startsWith('/vendor/')) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
    return;
  }

  // App files: network first so updates show up, cache when offline.
  // 'no-cache' makes the browser check with the server, so a stale HTTP-cached app.js can't slip through.
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then((res) => {
        const copy = res.clone();
        caches.open(SHELL_CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('/index.html'))),
  );
});
