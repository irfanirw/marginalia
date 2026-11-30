// Marginalia — Phase 0 server. Serves the PWA and a tiny vault API.
// Zero dependencies (node:http). Meant to listen on the Tailscale interface only.
//
//   VAULT=~/ObsidianVault HOST=100.x.y.z PORT=8787 TOKEN=secret node server.js

import http from 'node:http';
import fs from 'node:fs/promises';
import { createReadStream, readFileSync, writeFileSync, statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { exportMarkdown, mergeExportIntoNote, setTimezoneOffset } from './lib/export.js';
import { epubToMarkdown, looksLikeEpub } from './lib/epub.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 8787);
const TOKEN = process.env.TOKEN || '';
const SIDECAR_DIR = '_highlights';
const SKIP = new Set(['.git', '.obsidian', '.trash', 'node_modules', SIDECAR_DIR]);

// ---- vault root -------------------------------------------------------------
// The root is changeable at runtime from the app (Settings → Vault folder). A folder chosen
// in the app is remembered in ~/.marginalia.json and WINS over $VAULT on the next start —
// otherwise the app's own choice would silently revert on restart. $VAULT is only the
// fallback used before any folder has been chosen.
const CONFIG_FILE = path.join(os.homedir(), '.marginalia.json');
const DEFAULT_VAULT = path.resolve((process.env.VAULT || '~/ObsidianVault').replace(/^~/, os.homedir()));

const readConfig = () => { try { return JSON.parse(readFileSync(CONFIG_FILE, 'utf8')); } catch { return {}; } };
const isDir = p => { try { return statSync(p).isDirectory(); } catch { return false; } };

let VAULT = (() => {
  const saved = readConfig().vault;
  if (typeof saved === 'string' && saved.startsWith('/') && isDir(saved)) return path.resolve(saved);
  return DEFAULT_VAULT;
})();

function setVault(p) {
  VAULT = path.resolve(p);
  const cfg = readConfig();
  cfg.vault = VAULT;
  writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2) + '\n');
  console.log(`Marginalia vault root → ${VAULT}`);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.md': 'text/markdown; charset=utf-8', '.pdf': 'application/pdf',
};

// ---- paths ------------------------------------------------------------------

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

// Resolve a vault-relative path, refusing anything outside the vault or in hidden dirs.
function vaultPath(rel) {
  if (typeof rel !== 'string' || !rel) throw new HttpError(400, 'path required');
  const abs = path.resolve(VAULT, rel);
  if (abs !== VAULT && !abs.startsWith(VAULT + path.sep)) throw new HttpError(403, 'outside vault');
  if (path.relative(VAULT, abs).split(path.sep).some(p => p.startsWith('.'))) throw new HttpError(403, 'hidden path');
  return abs;
}

// Absolute-path guard for the folder browser. The browser deliberately reaches OUTSIDE the
// vault — that is how you pick a new root — so it lists directory names only and never file
// bodies. Requests are already gated by the same TOKEN auth as every other /api route.
function absPath(p) {
  if (typeof p !== 'string' || !p.startsWith('/')) throw new HttpError(400, 'absolute path required');
  return path.resolve(p);
}

const FS_LIST_LIMIT = 300;

// List the sub-directories of an absolute path, for the root-folder picker.
async function listDirs(abs) {
  let entries;
  try { entries = await fs.readdir(abs, { withFileTypes: true }); }
  catch (e) {
    if (e.code === 'EACCES' || e.code === 'EPERM') throw new HttpError(403, 'folder not readable');
    throw new HttpError(404, 'no such folder');
  }
  const dirs = [];
  for (const e of entries) {
    if (dirs.length >= FS_LIST_LIMIT) break;
    // Hide the same noise the vault itself ignores, so `.git` / `.obsidian` can't be picked
    // as a root by accident. Other dot-folders stay listed — you may well want `~/.config`.
    if (e.name.startsWith('.') || SKIP.has(e.name)) continue;
    let dir = e.isDirectory();
    if (!dir && e.isSymbolicLink()) {
      try { dir = (await fs.stat(path.join(abs, e.name))).isDirectory(); } catch { dir = false; }
    }
    if (dir) dirs.push({ name: e.name, path: path.join(abs, e.name) });
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const parent = path.dirname(abs);
  return {
    path: abs,
    parent: parent === abs ? null : parent,
    home: os.homedir(),
    isRoot: abs === '/',
    isVault: abs === VAULT,
    vault: VAULT,
    truncated: dirs.length >= FS_LIST_LIMIT,
    dirs,
  };
}

// docId is a vault path ("04 Resources/Book Habits.md") or "local:<file name>".
function sidecarRel(docId, ext) {
  const base = docId.startsWith('local:')
    ? path.join('_local', path.basename(docId.slice(6)))
    : docId;
  return path.join(SIDECAR_DIR, base.replace(/\.md$/i, '') + ext);
}

async function writeAtomic(abs, data) {
  await fs.mkdir(path.dirname(abs), { recursive: true });
  const tmp = abs + '.tmp-' + process.pid;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, abs);
}

// ---- vault ------------------------------------------------------------------

async function tree(dirAbs = VAULT) {
  const entries = await fs.readdir(dirAbs, { withFileTypes: true });
  const out = [];
  for (const e of entries) {
    if (e.name.startsWith('.') || SKIP.has(e.name)) continue;
    const abs = path.join(dirAbs, e.name);
    const rel = path.relative(VAULT, abs);
    if (e.isDirectory()) {
      const children = await tree(abs);
      const count = countFiles(children);
      if (!count) continue;
      const mtime = Math.max(...flatten(children).map(f => f.mtime));
      out.push({ type: 'dir', name: e.name, path: rel, count, mtime, children });
    } else if (/\.md$/i.test(e.name) || looksLikeEpub(e.name)) {
      const st = await fs.stat(abs);
      // "Created" is the file's birth time where the filesystem records one. ext4 usually
      // does, but some mounts and sync tools report 0 — fall back to mtime so the ordering
      // never collapses to 1970.
      const created = st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs;
      out.push({ type: 'file', name: e.name, path: rel, size: st.size, mtime: st.mtimeMs, created,
                 kind: looksLikeEpub(e.name) ? 'epub' : 'note' });
    }
  }
  // Folders stay alphabetical and first; notes are listed newest-first by when they were
  // created, so the most recent thinking sits at the top of every folder.
  return out.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    if (a.type === 'file') return (b.created ?? b.mtime) - (a.created ?? a.mtime);
    return a.name.localeCompare(b.name, undefined, { numeric: true });
  });
}
const flatten = nodes => nodes.flatMap(n => (n.type === 'dir' ? flatten(n.children) : [n]));
const countFiles = nodes => flatten(nodes).length;

async function readSidecar(docId) {
  try { return JSON.parse(await fs.readFile(vaultPath(sidecarRel(docId, '.json')), 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return { doc: docId, highlights: [], bookmarks: [], position: null }; throw e; }
}

async function allSidecars(dirAbs = path.join(VAULT, SIDECAR_DIR)) {
  let entries;
  try { entries = await fs.readdir(dirAbs, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    const abs = path.join(dirAbs, e.name);
    if (e.isDirectory()) out.push(...await allSidecars(abs));
    else if (e.name.endsWith('.json')) {
      try { out.push(JSON.parse(await fs.readFile(abs, 'utf8'))); } catch { /* skip corrupt */ }
    }
  }
  return out;
}

async function search(q) {
  const needle = q.toLowerCase();
  const results = [];
  for (const f of flatten(await tree())) {
    // Books are searched on their extracted text, not their (binary) bytes.
    let text;
    try {
      text = f.kind === 'epub'
        ? epubToMarkdown(await fs.readFile(path.join(VAULT, f.path)), f.name).markdown
        : await fs.readFile(path.join(VAULT, f.path), 'utf8');
    } catch { continue; }
    const lower = text.toLowerCase();
    const inName = f.name.toLowerCase().includes(needle);
    const at = lower.indexOf(needle);
    if (!inName && at === -1) continue;
    const line = at === -1 ? '' : text.slice(text.lastIndexOf('\n', at) + 1, (text.indexOf('\n', at) + 1 || text.length + 1) - 1);
    results.push({ ...f, snippet: line.trim().slice(0, 160), hits: at === -1 ? 0 : lower.split(needle).length - 1, inName });
    if (results.length >= 50) break;
  }
  return results.sort((a, b) => (b.inName - a.inName) || (b.hits - a.hits));
}

// ---- http -------------------------------------------------------------------

async function body(req, limit = 2e6) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new HttpError(413, 'too large'); chunks.push(c); }
  const raw = Buffer.concat(chunks).toString('utf8');
  try { return raw ? JSON.parse(raw) : {}; } catch { throw new HttpError(400, 'bad json'); }
}

function send(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

function authorized(req, url) {
  if (!TOKEN) return true;
  const h = req.headers.authorization || '';
  return h === `Bearer ${TOKEN}` || url.searchParams.get('token') === TOKEN;
}

const routes = {
  'GET /api/info': async () => {
    const files = flatten(await tree());
    const cars = await allSidecars();
    return {
      vault: path.basename(VAULT), vaultPath: VAULT, host: os.hostname(), files: files.length,
      highlights: cars.reduce((n, c) => n + (c.highlights?.length || 0), 0),
      bookmarks: cars.reduce((n, c) => n + (c.bookmarks?.length || 0), 0),
    };
  },
  // Folder browser + root switch. Directories only; see absPath().
  'GET /api/fs': async (url) => listDirs(absPath(url.searchParams.get('path') || VAULT)),
  'POST /api/root': async (url, req) => {
    const { path: p } = await body(req);
    const abs = absPath(p);
    if (!isDir(abs)) throw new HttpError(400, 'not a folder');
    setVault(abs);
    return { ok: true, vault: VAULT, name: path.basename(VAULT) };
  },
  'GET /api/tree': async () => tree(),
  'GET /api/file': async (url) => {
    const rel = url.searchParams.get('path');
    const abs = vaultPath(rel);
    const st = await fs.stat(abs);
    if (looksLikeEpub(rel)) {
      // Flatten the book into one markdown document, so anchors, highlights, bookmarks, the
      // outline, progress and position all keep working on it exactly as they do on a note.
      const book = epubToMarkdown(await fs.readFile(abs), path.basename(rel).replace(/\.epub$/i, ''));
      return {
        path: rel, content: book.markdown, mtime: st.mtimeMs, size: st.size, kind: 'epub',
        title: book.title, author: book.author, chapters: book.chapters,
      };
    }
    const content = await fs.readFile(abs, 'utf8');
    return { path: rel, content, mtime: st.mtimeMs, size: st.size, kind: 'note' };
  },
  'GET /api/search': async (url) => search(url.searchParams.get('q') || ''),
  'GET /api/state': async (url) => readSidecar(url.searchParams.get('doc')),
  'PUT /api/state': async (url, req) => {
    const doc = url.searchParams.get('doc');
    const state = await body(req);
    if (!Array.isArray(state.highlights) || !Array.isArray(state.bookmarks)) throw new HttpError(400, 'bad state');
    const out = { ...state, doc, version: 1, saved: new Date().toISOString() };
    const rel = sidecarRel(doc, '.json');
    await writeAtomic(vaultPath(rel), JSON.stringify(out, null, 2) + '\n');
    return { ok: true, sidecar: rel, saved: out.saved };
  },
  'GET /api/highlights': async () => allSidecars(),
  'POST /api/export': async (url, req) => {
    const doc = url.searchParams.get('doc');
    const { mode = 'sidecar', title, tzOffset } = await body(req);
    setTimezoneOffset(tzOffset);
    const state = await readSidecar(doc);
    if (mode === 'append' && !doc.startsWith('local:')) {
      const abs = vaultPath(doc);
      const note = await fs.readFile(abs, 'utf8');
      await writeAtomic(abs, mergeExportIntoNote(note, state.highlights));
      return { ok: true, target: doc, count: state.highlights.length };
    }
    const rel = sidecarRel(doc, '.md');
    await writeAtomic(vaultPath(rel), exportMarkdown(doc, title, state.highlights));
    return { ok: true, target: rel, count: state.highlights.length };
  },
};

async function serveStatic(res, file) {
  const abs = path.resolve(PUBLIC, '.' + file);
  if (!abs.startsWith(PUBLIC)) throw new HttpError(403, 'nope');
  let st;
  try { st = await fs.stat(abs); } catch { return false; }
  if (!st.isFile()) return false;
  res.writeHead(200, { 'content-type': MIME[path.extname(abs)] || 'application/octet-stream', 'cache-control': 'no-cache' });
  createReadStream(abs).pipe(res);
  return true;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) {
      if (!authorized(req, url)) return send(res, 401, { error: 'unauthorized' });
      if (url.pathname === '/api/raw') {
        const abs = vaultPath(url.searchParams.get('path'));
        await fs.access(abs);
        res.writeHead(200, { 'content-type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream', 'cache-control': 'max-age=3600' });
        return createReadStream(abs).pipe(res);
      }
      const handler = routes[`${req.method} ${url.pathname}`];
      if (!handler) return send(res, 404, { error: 'not found' });
      return send(res, 200, await handler(url, req));
    }
    if (url.pathname === '/vendor/markdown-it.min.js') {
      res.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'max-age=86400' });
      return createReadStream(path.join(ROOT, 'node_modules/markdown-it/dist/markdown-it.min.js')).pipe(res);
    }
    if (await serveStatic(res, url.pathname === '/' ? '/index.html' : url.pathname)) return;
    // SPA fallback
    if (!(await serveStatic(res, '/index.html'))) send(res, 404, { error: 'not found' });
  } catch (e) {
    const status = e.status || (e.code === 'ENOENT' ? 404 : 500);
    if (status === 500) console.error(e);
    if (!res.headersSent) send(res, status, { error: e.message });
  }
});

server.listen(PORT, HOST, () => console.log(`Marginalia on http://${HOST}:${PORT}  vault=${VAULT}${TOKEN ? '  (token auth)' : ''}`));
