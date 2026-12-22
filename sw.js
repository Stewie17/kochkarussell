/*
 * Service Worker: speichert alle App-Dateien im Cache, damit die App offline startet.
 * Nach Änderungen an App-Dateien CACHE_VERSION erhöhen, damit Geräte die neue Version laden.
 */
const CACHE_VERSION = 'v11';
const CACHE_NAME = 'essensplaner-' + CACHE_VERSION;

// Die App fragt hierüber die aktive Version ab (Anzeige unter „Sichern“).
self.addEventListener('message', (event) => {
  if (event.data === 'getVersion' && event.ports && event.ports[0]) {
    event.ports[0].postMessage(CACHE_VERSION);
  }
});

// Firebase-Bibliothek (feste Version, ändert sich nie) → nach dem ersten Laden auch offline verfügbar.
const SDK_CACHE = 'kochkarussell-firebase-sdk';
const SDK_PREFIX = 'https://www.gstatic.com/firebasejs/';

const APP_FILES = [
  './',
  './index.html',
  './styles.css',
  './fonts/alegreya-sans-400.woff2',
  './fonts/alegreya-sans-700.woff2',
  './fonts/alegreya-sans-800.woff2',
  './app.js',
  './db.js',
  './planner.js',
  './sync-core.js',
  './sync-ui.js',
  './sync-firebase.js',
  './firebase-config.js',
  './manifest.webmanifest',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_FILES.map(url => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(k => k.startsWith('essensplaner-') && k !== CACHE_NAME)
        .map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Cache zuerst, dann Netzwerk. Seitenaufrufe fallen offline auf index.html zurück.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method === 'GET' && req.url.startsWith(SDK_PREFIX)) {
    event.respondWith(
      caches.open(SDK_CACHE).then(cache => cache.match(req).then(cached => cached || fetch(req).then(res => {
        if (res.ok) cache.put(req, res.clone());
        return res;
      })))
    );
    return;
  }
  // Alles andere von fremden Servern (Anmeldung, Datenbank) geht direkt ans Netz.
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html').then(cached => cached || fetch(req))
    );
    return;
  }

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then(cached => {
      if (cached) return cached;
      return fetch(req).then(res => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(req, copy));
        }
        return res;
      });
    })
  );
});
