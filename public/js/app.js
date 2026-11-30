// Marginalia — Phase 0 PWA. Library · Reading · Highlights · Settings (REQ-30).
import * as store from './store.js';
import { prefs, savePrefs } from './store.js';
import { describe, resolve, blockAt } from './anchor.js';
import { createRenderer, slug } from './render.js';
import { indexText, indexBlocks, rangeToOffsets, paint, unpaintAll } from './text.js';

// ---- helpers ----------------------------------------------------------------

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (name, cls = '') => `<svg class="${cls}"><use href="#i-${name}"/></svg>`;
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const throttle = (fn, ms) => { let last = 0, t; return (...a) => { const now = Date.now(); clearTimeout(t); if (now - last >= ms) { last = now; fn(...a); } else t = setTimeout(() => { last = Date.now(); fn(...a); }, ms - (now - last)); }; };
const kb = n => (n / 1024).toFixed(1) + ' KB';
const readMins = size => Math.max(1, Math.round(size / 6 / 230));
const words = s => (s.trim().match(/\S+/g) || []).length;
const fmtDate = iso => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
function relTime(t) {
  if (!t) return '';
  const d = new Date(t), now = new Date(), mins = Math.round((now - d) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min${mins === 1 ? '' : 's'} ago`;
  const day = 86400000, start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (+d >= start) return 'today';
  if (+d >= start - day) return 'yesterday';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const COLORS = ['yellow', 'green', 'blue', 'purple'];
const COLOR_NAME = { yellow: 'Yellow', green: 'Sage', blue: 'Sky', purple: 'Plum' };
const CATEGORIES = ['concept', 'principle', 'reference'];
const NOTE_MAX = 240;

const view = $('#view'), nav = $('#nav'), hud = $('#hud'), sheet = $('#sheet'), scrim = $('#scrim'), progress = $('#progress');

const app = {
  tree: null, info: null, byName: new Map(), byPath: new Map(),
  doc: null,              // { id, title, article, index, blocks, state }
  route: null,
  search: '',
  openFolders: new Set(JSON.parse(localStorage.getItem('marginalia.open') || '[]')),
  list: { scope: 'doc', tab: 'highlights', color: 'all', category: 'all', sort: prefs.listSort || 'newest' },
};

function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms);
}

// ---- theme --------------------------------------------------------------------

function applyPrefs() {
  const root = document.documentElement;
  if (prefs.theme === 'system') delete root.dataset.theme; else root.dataset.theme = prefs.theme;
  root.style.setProperty('--read-size', prefs.fontSize + 'px');
  root.style.setProperty('--read-lh', prefs.lineHeight);
  const bg = getComputedStyle(document.body).backgroundColor;
  $$('meta[name="theme-color"]').forEach(m => m.setAttribute('content', bg));
}

// ---- vault index -------------------------------------------------------------

function flatten(nodes) { return nodes.flatMap(n => (n.type === 'dir' ? flatten(n.children) : [n])); }

async function loadTree() {
  try {
    app.tree = await store.tree();
    app.byName.clear(); app.byPath.clear();
    for (const f of flatten(app.tree)) {
      app.byPath.set(f.path, f);
      const base = f.name.replace(/\.md$/i, '').toLowerCase();
      if (!app.byName.has(base)) app.byName.set(base, f.path);
    }
  } catch (e) { app.tree = null; app.treeError = e.message; }
}

// Obsidian-style link resolution: exact path, path + .md, or unique basename.
function resolveLink(target) {
  if (!target) return null;
  const t = target.replace(/^\//, '');
  if (app.byPath.has(t)) return t;
  if (app.byPath.has(t + '.md')) return t + '.md';
  if (/\.(png|jpe?g|gif|webp|svg|avif|pdf)$/i.test(t)) return findAttachment(t);
  return app.byName.get(t.replace(/\.md$/i, '').split('/').pop().toLowerCase()) || null;
}
function findAttachment(name) {
  // Attachments aren't in the .md tree; Obsidian's default folder is a good guess.
  return name.includes('/') ? name : `04 Resources/Attachments/${name}`;
}
const rawUrl = p => '/api/raw?path=' + encodeURIComponent(p) + (prefs.token ? '&token=' + encodeURIComponent(prefs.token) : '');

// ---- routing -------------------------------------------------------------------

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [pathPart, query = ''] = raw.split('?');
  const [name, ...rest] = pathPart.split('/');
  return { name: name || 'library', arg: rest.length ? decodeURIComponent(rest.join('/')) : '', params: new URLSearchParams(query) };
}
export const go = (name, arg = '', params = '') => { location.hash = `#/${name}${arg ? '/' + encodeURIComponent(arg) : ''}${params ? '?' + params : ''}`; };

let navSeq = 0; // bumps on every navigation so slow async renders can bail out
async function router() {
  navSeq++;
  hideHud(); closeSheet();
  const r = parseHash();
  app.route = r;
  document.body.classList.toggle('reading', r.name === 'read');
  $$('#tabs a').forEach(a => a.classList.toggle('active', a.dataset.tab === r.name));
  progress.hidden = r.name !== 'read';
  window.scrollTo(0, 0);
  if (r.name === 'read') {
    const id = r.arg || (await store.getLast())?.id;
    if (!id) return renderEmptyReader();
    return renderReader(id, r.params);
  }
  app.doc = null;
  if (r.name === 'highlights') return renderHighlights();
  if (r.name === 'settings') return renderSettings();
  return renderLibrary();
}

function setNav(html) { nav.innerHTML = `<div class="nav-inner">${html}</div>`; }
function brandNav(title, extra = '') {
  setNav(`<div class="brand"><span class="glyph">${icon('book')}</span><div class="brand-text"><small>Marginalia</small><b>${esc(title)}</b></div></div>
    ${extra}<button class="icon-btn" data-act="type" aria-label="Typography">${icon('type')}</button>
    <span class="status-dot ${store.net.online ? '' : 'off'}" title="${store.net.online ? 'Connected' : 'Offline'}">M</span>`);
}

// ---- library -------------------------------------------------------------------

async function renderLibrary() {
  brandNav('Library', `<button class="icon-btn" data-act="focus-search" aria-label="Search">${icon('search')}</button>`);
  view.innerHTML = `<p class="eyebrow">Archival vault</p><h1 class="page-title">Library</h1>
    <label class="search">${icon('search')}<input id="q" type="search" placeholder="Search notes, tags, or headers…" value="${esc(app.search)}" autocomplete="off" enterkeyhint="search"></label>
    <div class="segmented" role="tablist">
      <button data-source="vault" class="${prefs.source === 'vault' ? 'on' : ''}"><span class="live ${store.net.online ? '' : 'off'}"></span>${esc(app.info?.host === undefined ? 'Vault' : 'Hermes VPS')}</button>
      <button data-source="local" class="${prefs.source === 'local' ? 'on' : ''}">Local Files</button>
      <button data-source="icloud" class="${prefs.source === 'icloud' ? 'on' : ''}">iCloud</button>
    </div>
    <div id="resume"></div><div id="lib-body"></div><div id="stats"></div>`;
  $('#q').addEventListener('input', debounce(e => { app.search = e.target.value; renderLibraryBody(); }, 250));
  if (!app.tree) await loadTree();
  renderResume();
  renderLibraryBody();
  renderStats();
}

async function renderResume() {
  const last = await store.getLast();
  const el = $('#resume');
  if (!el || !last) return;
  const pct = Math.round((last.percent || 0) * 100);
  const dir = store.isLocal(last.id) ? 'Local file' : store.dirOf(last.id);
  el.innerHTML = `<div class="resume">
    <div class="resume-top"><span class="pill accent">${icon('book')}Resume</span><span>${esc(relTime(last.at))}</span><span class="grow"></span>
      <span class="resume-pct">${pct}%<span class="bar"><i style="width:${pct}%"></i></span></span></div>
    <div class="resume-path">${esc(dir)}${dir ? ' /' : ''}</div>
    <h2 class="resume-title">${esc(store.titleOf(last.id))}${store.isLocal(last.id) ? '' : (/(\.epub)$/i.test(last.id) ? '.epub' : '.md')}</h2>
    ${last.blockText ? `<div class="preview"><div class="preview-head">${icon('bookmark')}<span class="grow">${esc(last.blockId || '')}</span></div><p>“${esc(last.blockText)}”</p></div>` : ''}
    <div class="resume-foot">${icon('cloud')}<span>${store.isLocal(last.id) ? 'On device' : store.net.online ? 'Synced' : 'Cached'}</span>${last.size ? `<span>· ${kb(last.size)}</span>` : ''}<span class="grow"></span>
      <a class="btn primary" href="#/read/${encodeURIComponent(last.id)}">Continue ${icon('jump')}</a></div>
  </div>`;
}

async function renderLibraryBody() {
  const body = $('#lib-body');
  if (!body) return;
  const q = app.search.trim();
  if (prefs.source !== 'vault') return renderLocal(body, q);

  if (q.length >= 2) {
    body.innerHTML = `<div class="section-label">Results<span class="grow"></span></div><div class="tree" id="results"><p class="muted">Searching…</p></div>`;
    try {
      const hits = await store.search(q);
      if (app.search.trim() !== q) return;
      $('#results').innerHTML = hits.length ? hits.map(f => fileRow(f, f.snippet, 'card search-hit')).join('') : `<div class="empty"><b>No matches</b>Nothing in the vault mentions “${esc(q)}”.</div>`;
    } catch {
      $('#results').innerHTML = `<div class="empty"><b>Offline</b>Search needs the vault server.</div>`;
    }
    return;
  }
  if (!app.tree) {
    body.innerHTML = `<div class="empty"><b>Can’t reach the vault</b>${esc(app.treeError || '')}<br><br><button class="btn outline" data-act="retry">${icon('sync')}Retry</button></div>`;
    return;
  }
  const cached = new Set(await store.cachedDocIds());
  const last = await store.getLast();
  const roots = app.tree.filter(n => n.type === 'dir').length;
  body.innerHTML = `<div class="section-label">Vault directory<span class="pill">${roots} Roots</span><span class="grow"></span>
      <button class="icon-btn" data-act="refresh" aria-label="Refresh">${icon('sync')}</button></div>
    <div class="tree">${app.tree.map((n, i) => n.type === 'dir' ? folderNode(n, cached, last, i, true) : fileRow(n, null, 'card', cached)).join('')}</div>`;
}

function folderNode(n, cached, last, i, top) {
  const open = app.openFolders.has(n.path);
  const active = last && last.id.startsWith(n.path + '/');
  const anyCached = flatten(n.children).some(f => cached.has(f.path));
  return `<div class="folder ${top ? 'card' : ''} ${open ? 'open' : ''}" data-folder="${esc(n.path)}">
    <button class="row" data-act="toggle-folder"><span class="ico ${top ? 'c' + ((i % 3) + 1) : ''}">${icon('library')}</span>
      <span class="txt"><span class="name"><span>${esc(n.name)}</span></span><span class="meta"><span class="meta-txt">${n.count} file${n.count === 1 ? '' : 's'} · ${active ? 'Contains active reading' : 'Modified ' + relTime(n.mtime)}</span></span></span>
      ${active ? '<span class="dot-active"></span>' : anyCached ? `<svg style="color:var(--ok)"><use href="#i-check"/></svg>` : ''}
      ${icon('chev', 'chev')}</button>
    ${open ? `<div class="folder-body">${n.children.map((c, j) => c.type === 'dir' ? folderNode(c, cached, last, j, false) : fileRow(c, null, '', cached)).join('')}</div>` : ''}
  </div>`;
}

function fileRow(f, snippet, cls = '', cached = new Set()) {
  const id = f.id || f.path;
  const meta = snippet != null ? esc(snippet || f.path) : `${esc(relTime(f.created ?? f.mtime))} · ${readMins(f.size)} min read`;
  const badge = cached.has(id) ? `<span class="pill ok" title="Available offline" aria-label="Available offline">${icon('check')}<span class="pill-txt">Cached</span></span>` : '';
  // A book is flattened to markdown server-side, so it reads identically to a note; the only
  // thing the reader needs to know is which one it opened.
  const epubTag = f.kind === 'epub' ? '<span class="pill">EPUB</span>' : '';
  // The Cached badge lives on the META line, never beside the title — beside it, it
  // took ~85 of ~145pt and crushed titles to ~5 chars on a phone (Arbit…, Burd…).
  return `<a class="row ${cls}" href="#/read/${encodeURIComponent(id)}">
    <span class="ico">${icon('file')}</span>
    <span class="txt"><span class="name"><span>${esc(f.name.replace(/\.(md|epub)$/i, ''))}</span></span>
    <span class="meta"><span class="meta-txt">${meta}</span>${epubTag}${badge}</span></span>
    <span class="size">${kb(f.size)}</span>${icon('chev', 'chev')}</a>`;
}

async function renderLocal(body, q) {
  const files = (await store.localFiles()).filter(f => !q || f.name.toLowerCase().includes(q.toLowerCase()));
  const icloud = prefs.source === 'icloud';
  body.innerHTML = `<div class="section-label">${icloud ? 'iCloud Drive' : 'On this device'}<span class="pill">${files.length} file${files.length === 1 ? '' : 's'}</span></div>
    <div class="drop">${icon(icloud ? 'cloud' : 'file')}
      <p>${icloud ? 'Pick notes from iCloud Drive in the Files sheet. They’re copied here for offline reading; highlights still sync to the vault.' : 'Open markdown from the Files app — on-device, iCloud, or a provider like Secure ShellFish.'}</p>
      <button class="btn primary" data-act="pick">${icon('plus')}Open from Files</button></div>
    <div class="tree" style="margin-top:12px">${files.map(f => `<div class="card" style="display:flex;align-items:center">
      <div style="flex:1;min-width:0">${fileRow({ ...f, path: f.id }, null, '', new Set([f.id]))}</div>
      <button class="icon-btn" data-act="remove-local" data-id="${esc(f.id)}" aria-label="Remove">${icon('trash')}</button></div>`).join('')}</div>`;
}

async function renderStats() {
  app.info = await store.info();
  const el = $('#stats');
  if (!el) return;
  const i = app.info || { files: '—', bookmarks: '—', highlights: '—' };
  const ts = /^100\.|\.ts\.net$/.test(location.hostname);
  el.innerHTML = `<div class="stats"><div><b>${i.files}</b><span>Markdown Files</span></div><div><b>${i.bookmarks}</b><span>Bookmarks</span></div><div><b>${i.highlights}</b><span>Highlights</span></div></div>
    <p class="foot">${icon('lock')}${ts ? `Private via Tailscale · ${esc(i.host || location.hostname)}` : `Serving ${esc(i.vault || 'vault')} from ${esc(i.host || location.hostname)}`}</p>`;
  // Source label depends on info.
  const vb = $('[data-source="vault"]');
  if (vb && app.info) vb.lastChild.textContent = 'Hermes VPS';
}

// ---- reader ---------------------------------------------------------------------

function renderEmptyReader() {
  brandNav('Reading');
  progress.hidden = true;
  document.body.classList.remove('reading');
  view.innerHTML = `<div class="empty"><b>Nothing open yet</b>Pick a note from the Library to start reading.<br><br><a class="btn primary" href="#/library">${icon('library')}Open Library</a></div>`;
}

async function renderReader(id, params) {
  const seq = navSeq;
  const title = store.titleOf(id);
  setNav(`<button class="icon-btn" data-act="back" aria-label="Back">${icon('back')}</button>
    <div class="brand"><span class="glyph">${icon('file')}</span><div class="brand-text"><b>${esc(title)}</b></div></div>
    <button class="icon-btn" data-act="doc-reload" id="reload-btn" aria-label="Reload note" title="Reload from vault">${icon('sync')}</button>
    <button class="icon-btn" data-act="bookmark" id="bm-btn" aria-label="Bookmark">${icon('bookmark')}</button>
    <button class="icon-btn" data-act="doc-highlights" aria-label="Highlights">${icon('highlighter')}</button>
    <button class="icon-btn" data-act="type" aria-label="Typography">${icon('type')}</button>`);
  view.innerHTML = `<p class="muted" style="padding-top:20px">Opening…</p>`;

  if (!app.tree && !store.isLocal(id)) await loadTree();
  let file;
  try { file = await store.getDoc(id); }
  catch (e) { view.innerHTML = `<div class="empty"><b>Couldn’t open this note</b>${esc(e.message)}</div>`; return; }

  if (seq !== navSeq) return;
  const render = createRenderer({ resolveLink, rawUrl, docDir: store.dirOf(id) });
  const { frontmatter, fragment } = render(file.content);
  const docTitle = frontmatter?.title || fragment.querySelector('h1')?.textContent || title;
  $('.brand-text b', nav).textContent = docTitle;

  view.innerHTML = `<div class="reader-wrap">${frontmatterCard(frontmatter, file)}<div id="doc-banners"></div><article class="md" id="article"></article></div>`;
  const article = $('#article');
  article.append(fragment);

  const state = await store.loadState(id);
  if (seq !== navSeq) return;
  app.doc = { id, title: docTitle, article, state, size: file.size, index: null, blocks: [] };
  paintHighlights();
  wireImages(article);

  requestAnimationFrame(() => {
    if (seq !== navSeq || !app.doc) return;
    restorePosition(params);
    updateProgress();
  });
}

/**
 * Re-fetch the current note from the vault and re-render it in place, keeping the
 * reader's place. store.getDoc() is network-first, so this picks up edits made to
 * the .md on disk (another device, an editor, or a sync writing the file).
 */
async function reloadDoc() {
  const d = app.doc;
  if (!d) return;
  const id = d.id;
  const wasLocal = store.isLocal(id);
  // Capture where we were BEFORE the DOM is replaced: the anchor block and exactly
  // where it sat in the viewport, so the reader lands on the same pixel afterwards.
  const anchor = topBlock();
  const keep = {
    blockId: anchor?.id || null,
    offset: anchor ? anchor.el.getBoundingClientRect().top : 0,
    pct: scrollPercent(),
  };

  try {
    await renderReader(id, new URLSearchParams());
  } catch (e) {
    return toast(`Couldn’t reload: ${e.message}`);
  }
  const doc = app.doc;
  // Restore by anchoring the same block at the same viewport offset. Run twice: once
  // on the next frame, and again shortly after, since fonts/images can reflow late and
  // shift the measured position.
  const settle = () => {
    if (!app.doc || app.doc.id !== id) return;
    const el = keep.blockId ? doc.blocks.find(b => b.id === keep.blockId)?.el : null;
    if (el) window.scrollTo(0, Math.max(0, scrollY + el.getBoundingClientRect().top - keep.offset));
    else window.scrollTo(0, keep.pct * (document.documentElement.scrollHeight - innerHeight));
    updateProgress();
  };
  requestAnimationFrame(settle);
  setTimeout(settle, 160);

  if (wasLocal) toast('Local copy — open it from Files again to pick up edits');
  else if (doc?.offline) toast('Offline — showing the saved copy');
  else toast('Reloaded from vault');
}

function frontmatterCard(fm, file) {
  if (!fm || !Object.keys(fm).length) return '';
  const val = (k, v) => {
    if (Array.isArray(v)) return v.map(x => (k === 'tags' ? `<span class="tag">#${esc(String(x).replace(/^#/, ''))}</span>` : esc(x))).join(k === 'tags' ? '' : ', ');
    if (k === 'status') return `<span class="chip">${esc(v)}</span>`;
    return esc(v);
  };
  const where = file.offline ? 'Cached copy' : store.isLocal(app.route.arg) ? 'Local file' : 'Synced vault';
  return `<section class="frontmatter closed" id="fm"><button class="fm-head" data-act="fm">${icon('code')}<span class="grow">FRONTMATTER</span><span class="sync">${where}</span></button>
    <dl class="fm-body">${Object.entries(fm).map(([k, v]) => `<dt>${esc(k)}:</dt><dd>${val(k, v)}</dd>`).join('')}</dl></section>`;
}

function wireImages(article) {
  // Images change layout after load; keep the anchoring index valid (text is unaffected).
  $$('img', article).forEach(img => img.addEventListener('error', () => img.replaceWith(Object.assign(document.createElement('span'), { className: 'muted', textContent: `[missing image: ${img.alt || ''}]` }))));
}

// Resolve every highlight against the current text and paint it. Fuzzy hits self-heal.
function paintHighlights() {
  const d = app.doc;
  unpaintAll(d.article);
  const base = indexText(d.article);
  d.blocks = indexBlocks(d.article, base);
  d.text = base.text;
  let changed = false, orphans = 0, moved = 0, noteN = 0;
  const placed = [];
  for (const h of d.state.highlights) {
    const r = resolve(d.text, h.anchor, d.blocks);
    if (r.status === 'fuzzy') {
      h.anchor = { ...describe(d.text, r.start, r.end, d.blocks) };
      h.updated = new Date().toISOString();
      changed = true; moved++;
    } else if (r.status === 'exact' && h.anchor.position !== r.start) {
      h.anchor.position = r.start; // keep the fast-path hint fresh (saved with the next change)
    }
    const status = r.status === 'fuzzy' ? 'exact' : r.status;
    if (h.status !== status) { h.status = status; changed = true; }
    if (r.status === 'orphan') { orphans++; continue; }
    placed.push({ h, r });
  }
  placed.sort((a, b) => a.r.start - b.r.start);
  for (const { h, r } of placed) {
    const n = h.note ? ++noteN : 0;
    const marks = paint(d.article, r.start, r.end, () => {
      const m = document.createElement('mark');
      m.className = `hl ${h.color}${r.status === 'block' ? ' block' : ''}${h.note ? ' has-note' : ''}`;
      m.dataset.id = h.id;
      if (n) m.dataset.n = n;
      return m;
    });
    marks.at(-1)?.classList.add('end');
  }
  d.index = indexText(d.article);
  const blocked = d.state.highlights.filter(h => h.status === 'block').length;
  $('#doc-banners').innerHTML = orphans || blocked
    ? `<div class="banner warn"><span class="ok-ico warn">${icon('highlighter')}</span><span class="txt"><b>${orphans ? `${orphans} highlight${orphans === 1 ? '' : 's'} couldn’t be placed` : ''}${orphans && blocked ? ' · ' : ''}${blocked ? `${blocked} re-anchored to their block` : ''}</b><small>The note changed since you highlighted it — nothing was deleted.</small></span>
       <button class="btn ghost" data-act="doc-highlights">Review</button></div>` : '';
  if (moved) toast(`Re-anchored ${moved} highlight${moved === 1 ? '' : 's'} after edits`);
  if (changed) persist();
}

function persist() {
  if (!app.doc) return;
  const s = app.doc.state;
  return store.saveState(s).then(ok => { if (!ok) toast('Saved on device — will sync when online'); });
}

// ---- position, progress, bookmarks ------------------------------------------------

const navH = () => nav.getBoundingClientRect().height;
function topBlock() {
  const y = navH() + 8;
  return app.doc?.blocks.find(b => b.el.isConnected && b.el.getBoundingClientRect().bottom > y) || null;
}
function scrollPercent() {
  const max = document.documentElement.scrollHeight - innerHeight;
  return max > 0 ? Math.min(1, Math.max(0, scrollY / max)) : 1;
}
function scrollToEl(el, center = false) {
  const r = el.getBoundingClientRect();
  const y = center ? scrollY + r.top - innerHeight / 2 + r.height / 2 : scrollY + r.top - navH() - 14;
  window.scrollTo({ top: Math.max(0, y), behavior: 'instant' in document.documentElement.style ? 'instant' : 'auto' });
}

function findBlock(ref) {
  const blocks = app.doc.blocks;
  const t = (ref.blockText || '').slice(0, 40);
  return blocks.find(b => b.id === ref.blockId && (!t || b.el.textContent.trim().replace(/\s+/g, ' ').startsWith(t)))
    || (t && blocks.find(b => b.el.textContent.trim().replace(/\s+/g, ' ').startsWith(t)))
    || blocks.find(b => b.id === ref.blockId) || null;
}

function restorePosition(params) {
  const d = app.doc;
  const hid = params.get('h'), bid = params.get('b');
  if (hid) {
    const m = $(`mark[data-id="${CSS.escape(hid)}"]`, d.article);
    if (m) { scrollToEl(m, true); $$(`mark[data-id="${CSS.escape(hid)}"]`).forEach(x => x.classList.add('flash')); }
    else toast('That highlight is orphaned — the text was removed');
    if (params.get('edit') && d.state.highlights.find(h => h.id === hid)) openAnnotation(d.state.highlights.find(h => h.id === hid), d.state);
    return;
  }
  const ref = bid ? d.state.bookmarks.find(b => b.id === bid) : d.state.position;
  if (!ref) return;
  const block = findBlock(ref);
  if (block) scrollToEl(block.el);
  else if (ref.scrollPercent) window.scrollTo(0, ref.scrollPercent * (document.documentElement.scrollHeight - innerHeight));
}

const savePosition = debounce(() => {
  const d = app.doc;
  if (!d) return;
  const b = topBlock();
  const pos = { scrollPercent: scrollPercent(), blockId: b?.id || null, blockText: b ? b.el.textContent.trim().replace(/\s+/g, ' ').slice(0, 120) : '', headingPath: b?.headingPath || [], at: new Date().toISOString() };
  d.state.position = pos;
  store.setLast({ id: d.id, title: d.title, percent: pos.scrollPercent, blockId: pos.blockId, blockText: pos.blockText, size: d.size, at: pos.at });
  persist();
}, 1500);

function updateProgress() {
  if (!app.doc) return;
  const pct = scrollPercent();
  const pages = Math.max(1, Math.ceil(document.documentElement.scrollHeight / innerHeight));
  const page = Math.min(pages, Math.floor(scrollY / innerHeight) + 1);
  progress.innerHTML = `<button style="width:100%;text-align:left" data-act="outline" aria-label="Outline"><div class="row1">${icon('book')}<span class="grow">Page ${page} of ${pages}</span><span class="mono">${Math.round(pct * 100)}% read</span></div><div class="track"><i style="width:${pct * 100}%"></i></div></button>`;
  const btn = $('#bm-btn');
  if (btn) btn.classList.toggle('on', !!bookmarkInView());
}

function bookmarkInView() {
  const d = app.doc;
  if (!d?.state.bookmarks.length) return null;
  const top = navH(), bottom = innerHeight * 0.5;
  return d.state.bookmarks.find(bm => {
    const b = findBlock(bm);
    if (!b) return false;
    const r = b.el.getBoundingClientRect();
    return r.bottom > top && r.top < bottom;
  }) || null;
}

function openBookmarkSheet() {
  const d = app.doc;
  const existing = bookmarkInView();
  const b = topBlock();
  const text = b ? b.el.textContent.trim().replace(/\s+/g, ' ') : '';
  const suggestion = existing?.label || text.split(' ').slice(0, 7).join(' ');
  openSheet(`<h3>${existing ? 'Bookmark' : 'Add bookmark'}</h3>
    <p class="muted" style="margin:-6px 0 12px">${esc((existing?.headingPath || b?.headingPath || []).join(' › ') || 'Top of note')} · ${Math.round(scrollPercent() * 100)}%</p>
    <input class="input" id="bm-label" value="${esc(suggestion)}" placeholder="Label" maxlength="80">
    <div class="sheet-actions">${existing ? `<button class="btn danger" data-act="bm-delete">${icon('trash')}Remove</button>` : ''}<span class="grow"></span>
      <button class="btn ghost" data-act="close">Cancel</button><button class="btn primary" data-act="bm-save">${icon('bookmark')}Save</button></div>`);
  $('#bm-label').focus();
  sheet.onclick = e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'bm-save') {
      const label = $('#bm-label').value.trim() || suggestion;
      if (existing) existing.label = label;
      else d.state.bookmarks.push({
        id: store.uid('b'), docId: d.id, headingPath: b?.headingPath || [], blockId: b?.id || null,
        blockText: text.slice(0, 120), scrollPercent: scrollPercent(), label, created: new Date().toISOString(),
      });
      persist(); closeSheet(); updateProgress(); toast(existing ? 'Bookmark renamed' : 'Bookmarked');
    } else if (act === 'bm-delete') {
      d.state.bookmarks = d.state.bookmarks.filter(x => x !== existing);
      persist(); closeSheet(); updateProgress(); toast('Bookmark removed');
    }
  };
}

function openOutline() {
  const d = app.doc;
  const heads = d.blocks.filter(b => b.heading);
  const here = topBlock();
  const current = here && [...heads].reverse().find(h => h.start <= here.start);
  openSheet(`<h3>Outline</h3>
    ${d.state.bookmarks.length ? `<div class="field-label" style="margin-top:0">Bookmarks</div><div class="toc">${d.state.bookmarks.map(b => `<a href="#" data-bm="${esc(b.id)}">${icon('bookmark')} ${esc(b.label)}</a>`).join('')}</div><div class="field-label">Headings</div>` : ''}
    <div class="toc">${heads.length ? heads.map(h => `<a href="#" class="l${h.el.tagName[1]} ${h === current ? 'here' : ''}" data-head="${esc(h.el.id)}">${esc(h.el.textContent)}</a>`).join('') : '<p class="muted">No headings in this note.</p>'}</div>
    <div class="field-label">Jump to</div><input type="range" min="0" max="100" value="${Math.round(scrollPercent() * 100)}" id="scrub" style="width:100%;accent-color:var(--accent)">`);
  sheet.onclick = e => {
    const a = e.target.closest('a');
    if (!a) return;
    e.preventDefault();
    closeSheet();
    if (a.dataset.head) scrollToEl(document.getElementById(a.dataset.head));
    if (a.dataset.bm) { const bm = d.state.bookmarks.find(b => b.id === a.dataset.bm); const blk = bm && findBlock(bm); if (blk) scrollToEl(blk.el); else if (bm) window.scrollTo(0, bm.scrollPercent * (document.documentElement.scrollHeight - innerHeight)); }
  };
  $('#scrub').addEventListener('input', e => window.scrollTo(0, (e.target.value / 100) * (document.documentElement.scrollHeight - innerHeight)));
}

// ---- selection HUD + highlights -----------------------------------------------------

let pending = null;   // { start, end } of the current selection
let hudFor = null;    // highlight being edited via the HUD

function onSelection() {
  const d = app.doc;
  if (!d || app.route?.name !== 'read' || !sheet.hidden) return;
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed) { if (!hudFor) hideHud(); return; }
  const range = sel.getRangeAt(0);
  if (!d.article.contains(range.commonAncestorContainer)) return;
  const { start, end } = rangeToOffsets(d.index, range);
  if (end - start < 2) return;
  pending = { start, end };
  hudFor = null;
  showHud(range.getBoundingClientRect(), `
    ${COLORS.map(c => `<button class="sw" data-color="${c}" aria-label="${COLOR_NAME[c]}"><i class="sw-${c}"></i></button>`).join('')}
    <span class="sep"></span>
    <button class="act primary" data-act="hl-note">${icon('note')}Note</button>
    <button class="act" data-act="hl-quote" aria-label="Copy as quote">${icon('quote')}Quote</button>`);
}

let hudScrollY = 0;
function showHud(rect, html) {
  hudScrollY = scrollY;
  hud.innerHTML = html;
  hud.hidden = false;
  const w = hud.offsetWidth, hh = hud.offsetHeight;
  // Below the selection by default — iOS draws its own callout above it.
  let top = rect.bottom + 14;
  if (top + hh > innerHeight - 90) top = rect.top - hh - 14;
  if (top < navH()) top = Math.min(innerHeight - hh - 90, rect.bottom + 14);
  const left = Math.min(Math.max(10, rect.left + rect.width / 2 - w / 2), innerWidth - w - 10);
  hud.style.top = top + scrollY + 'px';
  hud.style.left = left + scrollX + 'px';
}
function hideHud() { hud.hidden = true; hud.innerHTML = ''; hudFor = null; }

function createHighlight(color, withNote) {
  const d = app.doc;
  if (!pending) return;
  const { start, end } = pending;
  const anchor = describe(d.text, start, end, d.blocks);
  const block = blockAt(d.blocks, start);
  const h = {
    id: store.uid('h'), docId: d.id, anchor, color, category: null, note: '',
    created: new Date().toISOString(), updated: null, status: 'exact',
    section: block?.headingPath.at(-1) || null,
  };
  d.state.highlights.push(h);
  savePrefs({ lastColor: color });
  getSelection().removeAllRanges();
  pending = null;
  hideHud();
  paintHighlights();
  persist();
  if (withNote) openAnnotation(h, d.state, true);
  else toast(`${COLOR_NAME[color]} highlight saved`);
}

function editHud(h, rect) {
  hudFor = h;
  showHud(rect, `
    ${COLORS.map(c => `<button class="sw ${h.color === c ? 'on' : ''}" data-color="${c}" aria-label="${COLOR_NAME[c]}"><i class="sw-${c}"></i></button>`).join('')}
    <span class="sep"></span>
    <button class="act primary" data-act="hl-note">${icon('note')}${h.note ? 'Edit' : 'Note'}</button>
    <button class="act" data-act="hl-copy" aria-label="Copy">${icon('copy')}</button>
    <button class="act" data-act="hl-delete" aria-label="Delete">${icon('trash')}</button>`);
}

hud.addEventListener('pointerdown', e => e.preventDefault()); // keep the selection alive
hud.addEventListener('click', e => {
  const sw = e.target.closest('[data-color]');
  const act = e.target.closest('[data-act]')?.dataset.act;
  const d = app.doc;
  if (hudFor) {
    const h = hudFor;
    if (sw) { h.color = sw.dataset.color; h.updated = new Date().toISOString(); savePrefs({ lastColor: h.color }); hideHud(); paintHighlights(); persist(); }
    else if (act === 'hl-note') { hideHud(); openAnnotation(h, d.state); }
    else if (act === 'hl-copy') { copy(quoteMarkdown(h.anchor.exact, d)); hideHud(); }
    else if (act === 'hl-delete') { removeHighlight(d.state, h); hideHud(); paintHighlights(); toast('Highlight deleted'); }
    return;
  }
  if (sw) createHighlight(sw.dataset.color, false);
  else if (act === 'hl-note') createHighlight(prefs.lastColor || 'yellow', true);
  else if (act === 'hl-quote' && pending) { copy(quoteMarkdown(d.text.slice(pending.start, pending.end), d)); hideHud(); }
});

function removeHighlight(state, h) {
  state.highlights = state.highlights.filter(x => x.id !== h.id);
  store.saveState(state);
}

const quoteMarkdown = (text, d) => `> "${text.trim().split(/\n+/).join('\n> ')}"\n\n— [[${d ? d.id.replace(/^local:/, '').replace(/\.md$/i, '') : ''}]]`;
// Inside the iOS app the page isn't a secure context, so the clipboard goes through the native shell.
const nativeBridge = window.ReactNativeWebView;
const postNative = msg => nativeBridge?.postMessage(JSON.stringify(msg));

/**
 * Legacy copy — works in INSECURE contexts (plain http://), where the async
 * Clipboard API is undefined. Deprecated but universally supported, and the
 * only option when the page isn't served over https (e.g. a Tailscale IP).
 */
function legacyCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  // Must be rendered (not display:none) for iOS to honour the selection.
  ta.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0;font-size:16px';
  document.body.appendChild(ta);
  const sel = document.getSelection();
  const prev = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
  ta.select();
  try { ta.setSelectionRange(0, ta.value.length); } catch { /* iOS */ }
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  document.body.removeChild(ta);
  if (prev && sel) { sel.removeAllRanges(); sel.addRange(prev); }
  return ok;
}

async function copy(text, done = 'Copied as markdown quote') {
  // 1) native shell (iOS wrapper) — always the best path there
  if (nativeBridge) { postNative({ type: 'copy', text }); toast(done); return; }
  // 2) async Clipboard API — secure contexts only (https / localhost)
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      toast(done);
      return;
    }
  } catch { /* fall through to the legacy path */ }
  // 3) legacy execCommand — survives plain http
  if (legacyCopy(text)) { toast(done); return; }
  // 4) last resort — leave it selected so a manual copy works
  toast('Clipboard blocked by the browser — text selected, press ⌘/Ctrl + C');
}

// Annotation sheet (screen 03): colour, category, markdown note with [[ ]] / # / B / quote.
function openAnnotation(h, state, isNew = false) {
  const draft = { color: h.color, category: h.category, note: h.note || '' };
  const draw = () => `<div class="grab"></div>
    <div class="sheet-head"><span class="dot" style="background:var(--spine-${draft.color})"></span><span class="t">${COLOR_NAME[draft.color]} Annotation</span>
      <span class="count">· ${words(h.anchor.exact)} words</span><span class="grow"></span>
      <span class="pill ${store.net.online ? 'accent' : ''}">${icon('sync')}${store.net.online ? 'Live Vault Sync' : 'Offline'}</span></div>
    <div class="quote-card">“${esc(h.anchor.exact)}”</div>
    <div class="field-label">Colour</div>
    <div class="swatches">${COLORS.map(c => `<button class="sw-${c} ${draft.color === c ? 'on' : ''}" data-color="${c}" aria-label="${COLOR_NAME[c]}"></button>`).join('')}</div>
    <div class="field-label">Category</div>
    <div class="chips">${CATEGORIES.map(c => `<button class="chip-btn ${draft.category === c ? 'on' : ''}" data-cat="${c}">${c.toUpperCase()}</button>`).join('')}</div>
    <div class="field-label"><span>Vault annotation</span><span>Markdown supported</span></div>
    <div class="editor"><textarea id="note" maxlength="${NOTE_MAX}" placeholder="Why this matters… link with [[Note name]]">${esc(draft.note)}</textarea>
      <div class="tools"><button data-ins="wikilink" aria-label="Wikilink">[[ ]]</button><button data-ins="tag" aria-label="Tag">#</button><button data-ins="bold" aria-label="Bold">B</button><button data-ins="quote" aria-label="Insert quote">❝</button>
      <span class="grow"></span><span class="count" id="note-count">${draft.note.length} / ${NOTE_MAX} chars</span></div></div>
    <div class="sheet-actions">${!isNew ? `<button class="btn danger" data-act="hl-del">${icon('trash')}</button>` : ''}<span class="grow"></span>
      <button class="btn ghost" data-act="close">Dismiss</button><button class="btn primary" data-act="hl-save">${icon('export')}Save to Vault</button></div>`;
  openSheet(draw());
  const ta = () => $('#note');
  const syncNote = () => { draft.note = ta().value; $('#note-count').textContent = `${draft.note.length} / ${NOTE_MAX} chars`; };
  sheet.oninput = e => { if (e.target.id === 'note') syncNote(); };
  sheet.onclick = e => {
    const c = e.target.closest('[data-color]'), cat = e.target.closest('[data-cat]'), ins = e.target.closest('[data-ins]');
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (c || cat) {
      syncNote();
      if (c) draft.color = c.dataset.color;
      if (cat) draft.category = draft.category === cat.dataset.cat ? null : cat.dataset.cat;
      sheet.innerHTML = draw();
      return;
    }
    if (ins) {
      const t = ta(), [a, b] = [t.selectionStart, t.selectionEnd], sel = t.value.slice(a, b);
      const snippets = {
        wikilink: ['[[' + sel, ']]'], tag: ['#' + sel, ''], bold: ['**' + sel, '**'],
        quote: [(a && t.value[a - 1] !== '\n' ? '\n' : '') + '> ' + h.anchor.exact.trim().replace(/\n+/g, '\n> ') + '\n', ''],
      }[ins.dataset.ins];
      t.setRangeText(snippets[0] + snippets[1], a, b, 'end');
      t.selectionStart = t.selectionEnd = a + snippets[0].length;
      if (t.value.length > NOTE_MAX) t.value = t.value.slice(0, NOTE_MAX);
      t.focus(); syncNote();
      return;
    }
    if (act === 'hl-save') {
      syncNote();
      Object.assign(h, { color: draft.color, category: draft.category, note: draft.note.trim(), updated: isNew ? null : new Date().toISOString() });
      closeSheet();
      store.saveState(state).then(ok => toast(ok ? 'Saved to vault' : 'Saved on device — will sync'));
      afterStateChange(state);
    } else if (act === 'hl-del') {
      removeHighlight(state, h);
      closeSheet(); toast('Highlight deleted');
      afterStateChange(state);
    }
  };
  if (!isNew) return;
  setTimeout(() => ta()?.focus(), 250);
}

function afterStateChange(state) {
  if (app.doc && app.doc.state === state) paintHighlights();
  if (app.route?.name === 'highlights') renderHighlights(true);
}

// ---- sheets -------------------------------------------------------------------------

function openSheet(html) {
  hideHud();
  sheet.innerHTML = html.includes('class="grab"') ? html : `<div class="grab"></div>${html}`;
  sheet.hidden = false; scrim.hidden = false;
  sheet.oninput = null; sheet.onclick = null; sheet.onchange = null;
}
function closeSheet() { sheet.hidden = true; scrim.hidden = true; sheet.innerHTML = ''; }
scrim.addEventListener('click', closeSheet);
sheet.addEventListener('click', e => { if (e.target.closest('[data-act="close"]')) closeSheet(); }, true);

function typographyControls() {
  return `<div class="set-row"><div class="segmented" id="theme-seg">${['system', 'light', 'dark', 'sepia'].map(t => `<button data-theme-opt="${t}" class="${prefs.theme === t ? 'on' : ''}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div></div>
    <div class="set-row set-col"><div class="lbl"><span>Font size</span><span class="val" id="fs-val">${prefs.fontSize}px</span></div><input type="range" id="fs" min="15" max="26" step="1" value="${prefs.fontSize}"></div>
    <div class="set-row set-col"><div class="lbl"><span>Line height</span><span class="val" id="lh-val">${prefs.lineHeight.toFixed(2)}</span></div><input type="range" id="lh" min="1.3" max="2.1" step="0.05" value="${prefs.lineHeight}"></div>`;
}
function wireTypography(root) {
  root.addEventListener('click', e => {
    const t = e.target.closest('[data-theme-opt]');
    if (!t) return;
    savePrefs({ theme: t.dataset.themeOpt }); applyPrefs();
    $$('[data-theme-opt]', root).forEach(b => b.classList.toggle('on', b === t));
  });
  root.addEventListener('input', e => {
    if (e.target.id === 'fs') { savePrefs({ fontSize: +e.target.value }); $('#fs-val', root).textContent = prefs.fontSize + 'px'; }
    if (e.target.id === 'lh') { savePrefs({ lineHeight: +e.target.value }); $('#lh-val', root).textContent = prefs.lineHeight.toFixed(2); }
    applyPrefs();
    if (app.doc) updateProgress();
  });
}
function openTypography() {
  openSheet(`<h3>Reading</h3><div class="card group" style="margin:0">${typographyControls()}</div>`);
  wireTypography(sheet);
}

// ---- highlights list (screen 04) -------------------------------------------------------

async function renderHighlights(keepScroll) {
  const L = app.list;
  const last = await store.getLast();
  const docId = app.listDoc || last?.id || null;
  if (!docId) L.scope = 'all';
  brandNav('Highlights');
  const y = scrollY;

  let states;
  if (L.scope === 'doc') states = [await store.loadState(docId)];
  else states = await store.allStates();
  // When the open reader has this doc, use its live state (with resolve status).
  states = states.map(s => (app.doc?.id === s.doc ? app.doc.state : s));
  app.listStates = states;

  const allH = states.flatMap(s => s.highlights.map(h => ({ ...h, docId: s.doc })));
  const allB = states.flatMap(s => s.bookmarks.map(b => ({ ...b, docId: s.doc })));
  const filtered = sortHighlights(allH.filter(h => (L.color === 'all' || h.color === L.color) && (L.category === 'all' || (L.category === 'none' ? !h.category : h.category === L.category))));
  const docState = L.scope === 'doc' ? states[0] : null;
  const pending = docState?.dirty;

  view.innerHTML = `
    <div class="hl-head">${docId ? `${icon('file')}<b>${esc(L.scope === 'doc' ? store.titleOf(docId) : 'All notes')}</b><span>·</span>` : ''}<span>${allH.length + allB.length} items collected</span></div>
    ${docId ? `<div class="segmented"><button data-scope="doc" class="${L.scope === 'doc' ? 'on' : ''}">This note</button><button data-scope="all" class="${L.scope === 'all' ? 'on' : ''}">All notes</button></div>` : ''}
    <div class="segmented" style="margin-top:0">
      <button data-tab="highlights" class="${L.tab === 'highlights' ? 'on' : ''}">${icon('quote')}Highlights (${allH.length})</button>
      <button data-tab="bookmarks" class="${L.tab === 'bookmarks' ? 'on' : ''}">${icon('bookmark')}Bookmarks (${allB.length})</button></div>
    ${L.tab === 'highlights' ? `<div class="filters">
      <label><span class="dot"></span>${L.color === 'all' ? 'All colours' : COLOR_NAME[L.color]} ▾<select data-filter="color"><option value="all">All colours</option>${COLORS.map(c => `<option value="${c}" ${L.color === c ? 'selected' : ''}>${COLOR_NAME[c]}</option>`).join('')}</select></label>
      <label>${L.category === 'all' ? 'All categories' : L.category === 'none' ? 'Uncategorised' : L.category[0].toUpperCase() + L.category.slice(1)} ▾<select data-filter="category"><option value="all">All categories</option>${CATEGORIES.map(c => `<option value="${c}" ${L.category === c ? 'selected' : ''}>${c[0].toUpperCase() + c.slice(1)}</option>`).join('')}<option value="none" ${L.category === 'none' ? 'selected' : ''}>Uncategorised</option></select></label>
      <label>${icon('sort')}${{ position: 'By position', newest: 'Newest', oldest: 'Oldest', color: 'By colour' }[L.sort]}<select data-filter="sort">${[['position', 'By position'], ['newest', 'Newest'], ['oldest', 'Oldest'], ['color', 'By colour']].map(([v, t]) => `<option value="${v}" ${L.sort === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    </div>` : ''}
    ${docState ? `<div class="banner"><span class="ok-ico ${pending ? 'warn' : ''}">${icon(pending ? 'sync' : 'check')}</span><span class="txt"><b>${pending ? 'Waiting to sync' : 'Synced to vault sidecar'}</b><small>_highlights/${esc(docId.startsWith('local:') ? '_local/' + docId.slice(6) : docId).replace(/\.md$/i, '')}.json${docState.modified ? ' · ' + esc(relTime(docState.modified)) : ''}</small></span>
      <button class="icon-btn" data-act="flush" aria-label="Sync now">${icon('sync')}</button></div>` : ''}
    <div class="hl-list" id="hl-list"></div>`;

  const list = $('#hl-list');
  if (L.tab === 'highlights') {
    if (!filtered.length) list.innerHTML = `<div class="empty"><b>No highlights yet</b>Select text while reading and tap a colour.</div>`;
    else if (L.scope === 'all') {
      const groups = new Map();
      for (const h of filtered) (groups.get(h.docId) || groups.set(h.docId, []).get(h.docId)).push(h);
      list.innerHTML = [...groups].map(([doc, hs]) => `<div class="group-head">${icon('file')}<span class="grow">${esc(store.titleOf(doc))}</span><span class="pill">${hs.length}</span>
          <button class="icon-btn" data-act="export" data-doc="${esc(doc)}" aria-label="Export">${icon('export')}</button></div>${hs.map(hlCard).join('')}`).join('');
    } else list.innerHTML = filtered.map(hlCard).join('');

    if (L.scope === 'doc' && allB.length) {
      list.insertAdjacentHTML('beforeend', `<div class="section-label" style="margin-bottom:0">Direct reading bookmark<span class="grow"></span><button class="jump" style="color:var(--accent-ink);font-weight:600;text-transform:none;letter-spacing:0" data-tab="bookmarks">View all</button></div>${bmRow(allB.at(-1))}`);
    }
    if (L.scope === 'doc' && allH.length) {
      const target = prefs.exportMode === 'append' && !store.isLocal(docId) ? 'the end of this note' : 'a highlights note in <code>_highlights/</code>';
      list.insertAdjacentHTML('beforeend', `<div style="margin-top:10px"><button class="btn primary block" data-act="export" data-doc="${esc(docId)}">${icon('export')}Export to Vault Markdown</button>
        <p class="export-cap">Writes blockquotes with <code>*Added YYYY-MM-DD*</code> to ${target}</p></div>`);
    }
  } else {
    list.innerHTML = allB.length ? (L.scope === 'all'
      ? allB.map(b => bmRow(b, true)).join('')
      : [...allB].sort((a, b) => a.scrollPercent - b.scrollPercent).map(b => bmRow(b)).join(''))
      : `<div class="empty"><b>No bookmarks</b>Tap the bookmark icon while reading to save your place.</div>`;
  }
  if (keepScroll) window.scrollTo(0, y);
}

function sortHighlights(hs) {
  const by = {
    position: (a, b) => a.docId.localeCompare(b.docId) || (a.anchor.position ?? 1e12) - (b.anchor.position ?? 1e12),
    newest: (a, b) => b.created.localeCompare(a.created),
    oldest: (a, b) => a.created.localeCompare(b.created),
    color: (a, b) => COLORS.indexOf(a.color) - COLORS.indexOf(b.color) || (a.anchor.position ?? 0) - (b.anchor.position ?? 0),
  }[app.list.sort];
  return [...hs].sort(by);
}

function hlCard(h) {
  const status = h.status === 'orphan' ? '<span class="badge status">Orphaned</span>' : h.status === 'block' ? '<span class="badge status">Re-anchored</span>' : '';
  return `<article class="card hl-card ${h.color}" data-hid="${esc(h.id)}" data-doc="${esc(h.docId)}">
    <button class="icon-btn more" data-act="hl-menu" aria-label="More">${icon('more')}</button>
    <div class="top">${h.category ? `<span class="badge">${esc(h.category)}</span>` : ''}${status}</div>
    <blockquote>“${esc(h.anchor.exact)}”</blockquote>
    ${h.note ? `<div class="your-note"><small>${icon('note')}Your note</small><p>${esc(h.note)}</p></div>` : ''}
    <div class="foot-row"><span class="grow">${esc(h.section ? h.section : 'Top')} · ${esc(fmtDate(h.created))}</span>
      ${h.status === 'orphan' ? '' : `<a class="jump" href="#/read/${encodeURIComponent(h.docId)}?h=${encodeURIComponent(h.id)}">Jump to text ${icon('jump')}</a>`}</div>
  </article>`;
}

function bmRow(b, showDoc) {
  return `<div class="card bm-row" data-bid="${esc(b.id)}" data-doc="${esc(b.docId)}">
    <span class="ico">${icon('bookmark')}</span>
    <a class="txt" href="#/read/${encodeURIComponent(b.docId)}?b=${encodeURIComponent(b.id)}"><b>${esc(b.label)}</b>
      <small>${showDoc ? esc(store.titleOf(b.docId)) + ' · ' : ''}${b.headingPath?.length ? `<span class="mono">${'#'.repeat(Math.min(6, b.headingPath.length))} ${esc(b.headingPath.at(-1))}</span> · ` : ''}${Math.round((b.scrollPercent || 0) * 100)}% scroll position</small></a>
    <button class="icon-btn" data-act="bm-menu" aria-label="More">${icon('more')}</button></div>`;
}

function listStateFor(docId) { return app.listStates?.find(s => s.doc === docId); }

function highlightMenu(card) {
  const state = listStateFor(card.dataset.doc);
  const h = state?.highlights.find(x => x.id === card.dataset.hid);
  if (!h) return;
  openSheet(`<div class="menu">
    <button data-m="edit">${icon('note')}Edit note, colour & category</button>
    ${h.status === 'orphan' ? '' : `<button data-m="jump">${icon('jump')}Jump to text</button>`}
    <button data-m="copy">${icon('copy')}Copy as markdown</button>
    <button data-m="delete" class="danger">${icon('trash')}Delete highlight</button></div>`);
  sheet.onclick = e => {
    const m = e.target.closest('[data-m]')?.dataset.m;
    if (!m) return;
    if (m === 'edit') openAnnotation(h, state);
    if (m === 'jump') go('read', card.dataset.doc, 'h=' + encodeURIComponent(h.id));
    if (m === 'copy') { copy(quoteMarkdown(h.anchor.exact, { id: card.dataset.doc })); closeSheet(); }
    if (m === 'delete') { removeHighlight(state, h); closeSheet(); toast('Highlight deleted'); afterStateChange(state); }
  };
}

function bookmarkMenu(row) {
  const state = listStateFor(row.dataset.doc);
  const b = state?.bookmarks.find(x => x.id === row.dataset.bid);
  if (!b) return;
  openSheet(`<h3>Bookmark</h3><input class="input" id="bm-label" value="${esc(b.label)}" maxlength="80">
    <div class="sheet-actions"><button class="btn danger" data-act="del">${icon('trash')}Delete</button><span class="grow"></span>
      <button class="btn ghost" data-act="close">Cancel</button><button class="btn primary" data-act="save">Rename</button></div>`);
  sheet.onclick = e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'save') b.label = $('#bm-label').value.trim() || b.label;
    else if (act === 'del') state.bookmarks = state.bookmarks.filter(x => x !== b);
    else return;
    store.saveState(state); closeSheet(); afterStateChange(state);
  };
}

async function exportDoc(docId) {
  await store.flushDirty();
  try {
    const r = await store.exportDoc(docId, store.titleOf(docId));
    toast(`Exported ${r.count} highlight${r.count === 1 ? '' : 's'} → ${r.target}`, 3500);
  } catch (e) {
    toast(e.offline ? 'Export needs the vault server — try again online' : 'Export failed: ' + e.message, 3500);
  }
}

// ---- settings (D14) -------------------------------------------------------------------

async function renderSettings() {
  brandNav('Settings');
  const cached = await store.cachedDocIds();
  const pendingN = await store.pendingCount();
  const i = app.info || await store.info();
  view.innerHTML = `<h1 class="page-title" style="margin-top:14px">Settings</h1>
    <div class="group-title">Appearance</div>
    <div class="card group" id="typo">${typographyControls()}
      <div class="preview-text">The tactile substrate must recede. <mark>The tool you use to inspect your own memory must leave zero residue.</mark></div></div>

    <div class="group-title">Highlights export</div>
    <div class="card group">
      <div class="set-row"><div class="segmented" id="export-seg">
        <button data-export="sidecar" class="${prefs.exportMode === 'sidecar' ? 'on' : ''}">Highlights note</button>
        <button data-export="append" class="${prefs.exportMode === 'append' ? 'on' : ''}">Append to note</button></div></div>
      <div class="set-row"><div class="grow"><small style="margin:0">${prefs.exportMode === 'sidecar'
        ? 'Writes <span class="mono">_highlights/&lt;note&gt;.md</span> next to the JSON sidecar. Your notes stay untouched.'
        : 'Maintains a “Highlights” section at the end of the source note, replaced on each export. The reader hides it.'}</small></div></div>
    </div>

    <div class="group-title">Vault connection</div>
    <div class="card group">
      <div class="set-row"><div class="grow">Server<small>${esc(location.origin)}${i ? ` · ${esc(i.vault)} on ${esc(i.host)}` : ''}</small></div><span class="pill ${store.net.online ? 'ok' : ''}">${store.net.online ? 'Connected' : 'Offline'}</span></div>
      ${nativeBridge ? `<div class="set-row" style="border-top:0;padding-top:0"><input class="input" id="server" type="url" value="${esc(location.origin)}" placeholder="http://100.x.y.z:8787" autocomplete="off" autocapitalize="off"></div>` : ''}
      <div class="set-row"><div class="grow">Vault folder<small class="mono">${esc(i?.vaultPath || 'unknown')}</small></div><button class="btn outline" data-act="pick-root">Change</button></div>
      <div class="set-row"><div class="grow">Access token<small>Only needed if the server was started with TOKEN=…</small></div></div>
      <div class="set-row" style="border-top:0;padding-top:0"><input class="input" id="token" type="password" value="${esc(prefs.token)}" placeholder="Optional" autocomplete="off"></div>
      <div class="set-row"><div class="grow">Unsynced changes<small>${pendingN ? `${pendingN} note${pendingN === 1 ? '' : 's'} waiting` : 'Everything is on the server'}</small></div><button class="btn outline" data-act="flush">${icon('sync')}Sync now</button></div>
    </div>

    <div class="group-title">Offline</div>
    <div class="card group">
      <div class="set-row"><div class="grow">Cached notes<small>${cached.length} note${cached.length === 1 ? '' : 's'} available offline</small></div><button class="btn outline" data-act="clear-cache">Clear</button></div>
    </div>

    <div class="group-title">About</div>
    <div class="card group"><div class="set-row"><div class="grow">Marginalia · Phase 0 (PWA)<small>Anchors use W3C TextQuoteSelector + fuzzy fallback. Add to Home Screen from Safari’s share menu for a full-screen app.</small></div></div></div>`;
  wireTypography($('#typo'));
}

// ---- vault root picker (Settings → Vault folder) ---------------------------------------

// Browse the VPS and pick a new root. The server lists directories only, never file bodies,
// and every request goes through the same token auth as the rest of /api.
async function openRootPicker(dir) {
  let d;
  try { d = await store.listFs(dir); }
  catch (e) { return toast(e.message || 'Could not read that folder'); }

  const row = (label, target, act, ico) =>
    `<button class="fs-row" data-fs="${act}" data-path="${esc(target)}"><svg><use href="#i-${ico}"/></svg><span class="grow">${esc(label)}</span>${act === 'up' ? '' : '<svg class="chev"><use href="#i-chev"/></svg>'}</button>`;

  openSheet(`<h3>Vault folder</h3>
    <div class="fs-path mono">${esc(d.path)}${d.isVault ? ' · <b>current</b>' : ''}</div>
    <div class="fs-list">
      ${d.parent ? row('..', d.parent, 'up', 'back') : ''}
      ${d.dirs.map(x => row(x.name, x.path, 'cd', 'library')).join('')}
      ${d.dirs.length ? '' : '<div class="fs-empty">No sub-folders here</div>'}
    </div>
    ${d.truncated ? '<div class="fs-note">Showing the first 300 folders.</div>' : ''}
    <div class="sheet-actions fs-actions">
      <button class="btn outline" data-fs="go" data-path="${esc(d.home)}">Home</button>
      <button class="btn outline" data-fs="go" data-path="/">/</button>
      <span class="grow"></span>
      ${d.isVault
        ? '<button class="btn outline" disabled>Current folder</button>'
        : `<button class="btn primary" data-fs="use" data-path="${esc(d.path)}">Use this folder</button>`}
    </div>`);

  sheet.onclick = e => {
    const b = e.target.closest('[data-fs]');
    if (!b) return;
    const { fs, path: p } = b.dataset;
    if (fs === 'use') return applyRoot(p);
    return openRootPicker(p);
  };
}

async function applyRoot(p) {
  try {
    const r = await store.setRoot(p);
    closeSheet();
    // Document ids are vault-relative, so the same name means a different note under a new
    // root — drop the cached bodies rather than risk serving the old root's content.
    await store.clearDocCache();
    app.info = null;
    app.openFolders = new Set();
    await loadTree();
    if (app.route?.name === 'settings') renderSettings();
    toast(`Vault folder → ${r.name}`);
  } catch (e) { toast(e.message || 'Could not change the folder'); }
}

// ---- global events ---------------------------------------------------------------------

document.addEventListener('click', async e => {
  const t = e.target;
  // In-article interactions.
  if (app.doc && app.doc.article.contains(t)) {
    const copyBtn = t.closest('.code-head .copy');
    if (copyBtn) { copy(copyBtn.closest('.code').querySelector('code').textContent, 'Code copied'); return; }
    const wl = t.closest('a.wikilink');
    if (wl) {
      e.preventDefault();
      if (wl.dataset.path) go('read', wl.dataset.path);
      else if (wl.dataset.heading) document.getElementById(slug(wl.dataset.heading))?.scrollIntoView();
      else toast('That note isn’t in the vault');
      return;
    }
    const mark = t.closest('mark.hl');
    if (mark && getSelection().isCollapsed) {
      const h = app.doc.state.highlights.find(x => x.id === mark.dataset.id);
      if (h) editHud(h, mark.getBoundingClientRect());
      return;
    }
    if (!hud.hidden && getSelection().isCollapsed) hideHud();
  }

  const el = t.closest('[data-act],[data-source],[data-scope],[data-tab]:not(a),[data-export]');
  if (!el || sheet.contains(el) && !el.dataset.themeOpt) return;
  if (el.dataset.source) { savePrefs({ source: el.dataset.source }); $$('[data-source]').forEach(b => b.classList.toggle('on', b === el)); return renderLibraryBody(); }
  if (el.dataset.scope) { app.list.scope = el.dataset.scope; return renderHighlights(); }
  if (el.dataset.tab) { app.list.tab = el.dataset.tab; return renderHighlights(); }
  if (el.dataset.export) { savePrefs({ exportMode: el.dataset.export }); return renderSettings(); }

  switch (el.dataset.act) {
    case 'type': return openTypography();
    case 'focus-search': return $('#q')?.focus();
    case 'back': return history.length > 1 ? history.back() : go('library');
    case 'doc-reload': return reloadDoc();
    case 'bookmark': return openBookmarkSheet();
    case 'outline': return openOutline();
    case 'doc-highlights': app.listDoc = app.doc?.id; app.list.scope = 'doc'; return go('highlights');
    case 'fm': return $('#fm').classList.toggle('closed');
    case 'toggle-folder': {
      const f = el.closest('[data-folder]').dataset.folder;
      app.openFolders.has(f) ? app.openFolders.delete(f) : app.openFolders.add(f);
      localStorage.setItem('marginalia.open', JSON.stringify([...app.openFolders]));
      return renderLibraryBody();
    }
    case 'refresh': case 'retry': await loadTree(); renderLibraryBody(); renderStats(); return toast('Vault refreshed');
    case 'pick': return $('#filepick').click();
    case 'pick-root': return openRootPicker();
    case 'remove-local': await store.removeLocal(el.dataset.id); return renderLibraryBody();
    case 'hl-menu': return highlightMenu(el.closest('.hl-card'));
    case 'bm-menu': return bookmarkMenu(el.closest('.bm-row'));
    case 'export': return exportDoc(el.dataset.doc);
    case 'flush': { const n = await store.flushDirty(); toast(n ? `Synced ${n} note${n === 1 ? '' : 's'}` : store.net.online ? 'Already in sync' : 'Still offline'); return app.route.name === 'settings' ? renderSettings() : renderHighlights(true); }
    case 'clear-cache': await store.clearDocCache(); toast('Offline cache cleared'); return renderSettings();
  }
});

document.addEventListener('change', e => {
  const f = e.target.dataset?.filter;
  if (f) {
    app.list[f] = e.target.value;
    if (f === 'sort') savePrefs({ listSort: e.target.value });   // remember the choice
    renderHighlights(true);
  }
  if (e.target.id === 'server') postNative({ type: 'setServer', url: e.target.value.trim() });
  if (e.target.id === 'token') { savePrefs({ token: e.target.value.trim() }); toast('Token saved'); loadTree(); }
});

$('#filepick').addEventListener('change', async e => {
  const ids = await store.importFiles(e.target.files);
  e.target.value = '';
  if (ids.length === 1) go('read', ids[0]);
  else { renderLibraryBody(); toast(`Imported ${ids.length} files`); }
});

document.addEventListener('selectionchange', debounce(onSelection, 180));
window.addEventListener('scroll', throttle(() => {
  nav.classList.toggle('scrolled', scrollY > 4);
  if (app.route?.name === 'read' && app.doc) { updateProgress(); savePosition(); }
  if (!hud.hidden && hudFor && Math.abs(scrollY - hudScrollY) > 60) hideHud();
}, 120), { passive: true });
window.addEventListener('resize', debounce(() => app.doc && updateProgress(), 200));
window.addEventListener('keydown', e => { if (e.key === 'Escape') { closeSheet(); hideHud(); } });
window.addEventListener('online', async () => { const n = await store.flushDirty(); toast(n ? `Back online — synced ${n}` : 'Back online'); });
window.addEventListener('offline', () => toast('Offline — reading from cache'));
window.addEventListener('hashchange', router);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyPrefs);

if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('/sw.js').catch(() => {});

applyPrefs();
router();
store.flushDirty();
