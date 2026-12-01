// Marginalia service worker — app shell + fonts offline. Documents and highlight
// state are cached by the app itself in IndexedDB (see js/store.js).
//
// Shell URLs are derived from the worker's own location rather than hardcoded, so the app
// works unchanged whether it is served from a domain root (the VPS, Cloudflare Pages) or
// from a subpath — GitHub Pages project sites live at https://<user>.github.io/<repo>/,
// where any hardcoded "/js/app.js" would resolve to the domain root and 404.
const VERSION = 'marginalia-v1';
// This worker is registered as "<appdir>/sw.js", so its own href gives us the scope root.
const SCOPE = self.location.href.replace(/sw\.js.*$/, '');
const at = p => new URL(String(p).replace(/^\.?\//, ''), SCOPE).href;

const SHELL = [
  '', 'index.html', 'css/app.css', 'js/app.js', 'js/store.js', 'js/anchor.js',
  'js/render.js', 'js/text.js', 'vendor/markdown-it.min.js', 'manifest.webmanifest', 'icon.svg',
].map(at);

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // Never touch the vault API — the app manages that data (and its offline copies) itself.
  if (e.request.method !== 'GET' || url.pathname.includes('/api/')) return;
  const fonts = /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (url.origin !== location.origin && !fonts) return;
  const inScope = url.href.startsWith(SCOPE);
  // Stale-while-revalidate: instant from cache, refreshed in the background.
  e.respondWith(caches.open(VERSION).then(async cache => {
    const isShell = inScope && SHELL.includes(url.href);
    const key = inScope && !isShell && e.request.mode === 'navigate' ? at('index.html') : e.request;
    const hit = await cache.match(key);
    const fresh = fetch(e.request).then(res => { if (res.ok || res.type === 'opaque') cache.put(key, res.clone()); return res; }).catch(() => hit);
    return hit || fresh;
  }));
});
