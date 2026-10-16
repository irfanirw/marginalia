// Marginalia service worker — app shell + fonts offline. Documents and highlight
// state are cached by the app itself in IndexedDB (see js/store.js).
const VERSION = 'marginalia-v1';
const SHELL = ['/', '/index.html', '/css/app.css', '/js/app.js', '/js/store.js', '/js/anchor.js', '/js/render.js', '/js/text.js',
  '/vendor/markdown-it.min.js', '/manifest.webmanifest', '/icon.svg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/')) return; // the app handles data
  const fonts = /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (url.origin !== location.origin && !fonts) return;
  // Stale-while-revalidate: instant from cache, refreshed in the background.
  e.respondWith(caches.open(VERSION).then(async cache => {
    const key = url.origin === location.origin && !SHELL.includes(url.pathname) && e.request.mode === 'navigate' ? '/index.html' : e.request;
    const hit = await cache.match(key);
    const fresh = fetch(e.request).then(res => { if (res.ok || res.type === 'opaque') cache.put(key, res.clone()); return res; }).catch(() => hit);
    return hit || fresh;
  }));
});
