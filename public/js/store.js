// Data layer: vault API client, IndexedDB cache (offline docs + local files),
// and per-document state (highlights, bookmarks, position) with offline write-back.

const DB = 'marginalia', STORE = 'kv';
let dbp;
function db() {
  return (dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
}
// Cache misses must never break reading: if IndexedDB is unavailable (some embedded
// WebViews, private mode) every call resolves to undefined instead of throwing.
async function tx(mode, fn) {
  try {
    const d = await db();
    return await new Promise((res, rej) => {
      const t = d.transaction(STORE, mode);
      const out = fn(t.objectStore(STORE));
      t.oncomplete = () => res(out?.result);
      t.onerror = () => rej(t.error);
    });
  } catch {
    return undefined;
  }
}
export const kv = {
  get: k => tx('readonly', s => s.get(k)),
  set: (k, v) => tx('readwrite', s => s.put(v, k)),
  del: k => tx('readwrite', s => s.delete(k)),
  keys: async () => (await tx('readonly', s => s.getAllKeys())) || [],
};

// ---- prefs (small, synchronous) -------------------------------------------

const PREFS_KEY = 'marginalia.prefs';
const DEFAULT_PREFS = { theme: 'system', fontSize: 19, lineHeight: 1.65, source: 'vault', exportMode: 'sidecar', lastColor: 'yellow', listSort: 'newest', token: '' };
export const prefs = { ...DEFAULT_PREFS, ...safeJSON(localStorage.getItem(PREFS_KEY)) };
export function savePrefs(patch) {
  Object.assign(prefs, patch);
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* private mode */ }
}
function safeJSON(s) { try { return JSON.parse(s) || {}; } catch { return {}; } }

// ---- api ------------------------------------------------------------------

export const net = { online: navigator.onLine, lastError: null };

async function api(path, opts = {}) {
  const headers = { ...(opts.body ? { 'content-type': 'application/json' } : {}) };
  if (prefs.token) headers.authorization = `Bearer ${prefs.token}`;
  let res;
  try {
    res = await fetch(path, { ...opts, headers, cache: 'no-store' });
  } catch (e) {
    net.online = false; net.lastError = 'offline';
    throw Object.assign(new Error('offline'), { offline: true });
  }
  net.online = true;
  // A static host (Cloudflare Pages) answers unknown paths with index.html and status 200, so
  // res.ok is true and res.json() would die with `Unexpected token '<'`. Check the content
  // type and say something a human can act on instead.
  if (!(res.headers.get('content-type') || '').includes('json')) {
    const msg = 'No vault server at this address — this is the public build';
    net.online = false; net.lastError = msg;
    throw Object.assign(new Error(msg), { status: res.status, noServer: true });
  }
  if (!res.ok) {
    const msg = (await res.json().catch(() => ({}))).error || res.statusText;
    net.lastError = msg;
    throw Object.assign(new Error(msg), { status: res.status });
  }
  net.lastError = null;
  return res.json();
}

export const isLocal = id => id.startsWith('local:');
export const titleOf = id => id.replace(/^local:/, '').replace(/^.*\//, '').replace(/\.(md|markdown|txt|epub)$/i, '');
export const dirOf = id => (isLocal(id) ? '' : id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '');

export async function info() {
  try { const i = await api('/api/info'); kv.set('cache:info', i); return i; }
  catch { return (await kv.get('cache:info')) || null; }
}

export async function tree() {
  try { const t = await api('/api/tree'); kv.set('cache:tree', t); return t; }
  catch (e) { const t = await kv.get('cache:tree'); if (t) return t; throw e; }
}

export const search = q => api('/api/search?q=' + encodeURIComponent(q));

// Vault root folder — browse the VPS and switch the root (Settings → Vault folder).
export const listFs = p => api('/api/fs' + (p ? '?path=' + encodeURIComponent(p) : ''));
export const setRoot = p => api('/api/root', { method: 'POST', body: JSON.stringify({ path: p }) });

// Documents: network first, cached copy when offline (NFR-2). Local files live only in IDB.
export async function getDoc(id) {
  if (isLocal(id)) {
    const f = await kv.get('local:' + id.slice(6));
    if (!f) throw new Error('Local file not found');
    return { ...f, cached: true };
  }
  try {
    const f = await api('/api/file?path=' + encodeURIComponent(id));
    kv.set('doc:' + id, { content: f.content, mtime: f.mtime, size: f.size, fetched: Date.now() });
    return { ...f, fresh: true };
  } catch (e) {
    const c = await kv.get('doc:' + id);
    if (c) return { ...c, path: id, offline: true };
    throw e;
  }
}
export async function cachedDocIds() {
  return (await kv.keys()).filter(k => k.startsWith('doc:')).map(k => k.slice(4));
}
export async function clearDocCache() {
  for (const id of await cachedDocIds()) await kv.del('doc:' + id);
}

// ---- local files (iOS Files / iCloud via the picker) -----------------------

export async function importFiles(fileList) {
  const ids = [];
  for (const f of fileList) {
    const content = await f.text();
    await kv.set('local:' + f.name, { content, mtime: f.lastModified, size: f.size, name: f.name });
    ids.push('local:' + f.name);
  }
  return ids;
}
export async function localFiles() {
  const keys = (await kv.keys()).filter(k => k.startsWith('local:'));
  const out = [];
  for (const k of keys) { const f = await kv.get(k); out.push({ id: k, name: f.name, size: f.size, mtime: f.mtime }); }
  return out.sort((a, b) => b.mtime - a.mtime);
}
export const removeLocal = id => kv.del('local:' + id.slice(6));

// ---- per-document state ----------------------------------------------------
// Local copy is written first (instant, offline-safe), then pushed to the sidecar.
// `dirty` marks states not yet on the server; flushed on reconnect.

export const emptyState = id => ({ doc: id, highlights: [], bookmarks: [], position: null, modified: null });

export async function loadState(id) {
  const local = await kv.get('state:' + id);
  try {
    const remote = await api('/api/state?doc=' + encodeURIComponent(id));
    // Prefer whichever was modified last; unsynced local edits win.
    if (local && (local.dirty || (local.modified || '') > (remote.modified || ''))) return local;
    const s = { ...emptyState(id), ...remote, dirty: false };
    kv.set('state:' + id, s);
    return s;
  } catch {
    return local || emptyState(id);
  }
}

export const sync = { last: null, pending: 0, sidecar: null };

export async function saveState(state) {
  state.modified = new Date().toISOString();
  state.dirty = true;
  await kv.set('state:' + state.doc, state);
  return pushState(state);
}

async function pushState(state) {
  try {
    const { dirty, ...body } = state;
    const r = await api('/api/state?doc=' + encodeURIComponent(state.doc), { method: 'PUT', body: JSON.stringify(body) });
    state.dirty = false;
    await kv.set('state:' + state.doc, state);
    sync.last = new Date(); sync.sidecar = r.sidecar;
    return true;
  } catch {
    return false;
  }
}

export async function flushDirty() {
  let n = 0;
  for (const k of (await kv.keys()).filter(k => k.startsWith('state:'))) {
    const s = await kv.get(k);
    if (s?.dirty && await pushState(s)) n++;
  }
  sync.pending = (await pendingCount());
  return n;
}
export async function pendingCount() {
  let n = 0;
  for (const k of (await kv.keys()).filter(k => k.startsWith('state:'))) if ((await kv.get(k))?.dirty) n++;
  return n;
}

// All highlights/bookmarks across docs (REQ-15): server sidecars merged with local states.
export async function allStates() {
  const byDoc = new Map();
  try { for (const s of await api('/api/highlights')) byDoc.set(s.doc, s); } catch { /* offline */ }
  for (const k of (await kv.keys()).filter(k => k.startsWith('state:'))) {
    const s = await kv.get(k);
    const r = byDoc.get(s.doc);
    if (!r || s.dirty || (s.modified || '') > (r.modified || '')) byDoc.set(s.doc, s);
  }
  return [...byDoc.values()].filter(s => s.highlights?.length || s.bookmarks?.length);
}

export const exportDoc = (id, title) =>
  api('/api/export?doc=' + encodeURIComponent(id), {
    method: 'POST',
    body: JSON.stringify({ mode: prefs.exportMode, title, tzOffset: new Date().getTimezoneOffset() }),
  });

// Reading history (resume card).
export async function setLast(entry) { await kv.set('meta:last', entry); }
export const getLast = () => kv.get('meta:last');

export const uid = p => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
