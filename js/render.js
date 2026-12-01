// Markdown → HTML. GFM via markdown-it (tables, strikethrough, autolinks) plus
// task lists, Obsidian [[wikilinks]] / ![[embeds]], callouts, YAML frontmatter.
// Reader chrome inside the article (code headers, task ticks) carries data-noanchor
// so it never becomes part of the anchoring text.

const EXPORT_SECTION = /<!-- marginalia:highlights -->[\s\S]*?<!-- \/marginalia:highlights -->\s*/g;
const IMAGE = /\.(png|jpe?g|gif|webp|svg|avif)$/i;

export function parseFrontmatter(src) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(src);
  if (!m) return { data: null, body: src };
  const data = {};
  let key = null;
  for (const line of m[1].split(/\r?\n/)) {
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && key) { (Array.isArray(data[key]) ? data[key] : (data[key] = [])).push(unquote(item[1])); continue; }
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    key = kv[1];
    const v = kv[2].trim();
    data[key] = /^\[.*\]$/.test(v) ? v.slice(1, -1).split(',').map(s => unquote(s.trim())).filter(Boolean) : unquote(v);
  }
  return { data, body: src.slice(m[0].length) };
}
const unquote = s => s.replace(/^(["'])(.*)\1$/, '$2');

const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// resolveLink(target) → vault path or null; rawUrl(path) → URL for images.
export function createRenderer({ resolveLink, rawUrl, docDir }) {
  const md = window.markdownit({ html: false, linkify: true, typographer: true, breaks: false });

  md.inline.ruler.before('link', 'wikilink', (state, silent) => {
    const s = state.src, p = state.pos;
    const embed = s.charCodeAt(p) === 0x21 && s.startsWith('[[', p + 1);
    const start = embed ? p + 1 : p;
    if (!s.startsWith('[[', start)) return false;
    const end = s.indexOf(']]', start + 2);
    if (end === -1) return false;
    const inner = s.slice(start + 2, end);
    if (!inner || inner.includes('\n')) return false;
    if (!silent) state.push('wikilink', '', 0).meta = { inner, embed };
    state.pos = end + 2;
    return true;
  });
  md.renderer.rules.wikilink = (tokens, i) => {
    const { inner, embed } = tokens[i].meta;
    const [target, alias] = inner.split('|');
    const [file, heading] = target.split('#');
    const path = resolveLink(file.trim());
    if (embed && IMAGE.test(file)) {
      return path ? `<img src="${esc(rawUrl(path))}" alt="${esc(alias || file)}" loading="lazy">` : `<span class="muted">${esc(file)}</span>`;
    }
    const label = esc(alias || (heading && !file ? heading : target.replace(/#/, ' › ')));
    return `<a class="wikilink${path ? '' : ' missing'}" data-path="${esc(path || '')}" data-heading="${esc(heading || '')}" href="#">${label}</a>`;
  };

  md.renderer.rules.fence = (tokens, i) => {
    const t = tokens[i];
    const lang = (t.info || '').trim().split(/\s+/)[0];
    return `<div class="code"><div class="code-head" data-noanchor><span class="dots"><i></i><i></i><i></i></span>` +
      `<span class="lang">${esc(lang || 'text')}</span><button class="copy" type="button"><svg><use href="#i-copy"/></svg>Copy</button></div>` +
      `<pre><code>${esc(t.content)}</code></pre></div>`;
  };
  md.renderer.rules.code_block = md.renderer.rules.fence;

  const defaultImage = md.renderer.rules.image;
  md.renderer.rules.image = (tokens, i, opts, env, self) => {
    const src = tokens[i].attrGet('src') || '';
    if (!/^(https?:|data:|\/)/.test(src)) {
      const rel = decodeURIComponent(src);
      const path = resolveLink(rel) || joinPath(docDir, rel);
      tokens[i].attrSet('src', rawUrl(path));
    }
    tokens[i].attrSet('loading', 'lazy');
    return defaultImage(tokens, i, opts, env, self);
  };

  return function render(src) {
    const { data, body } = parseFrontmatter(src.replace(EXPORT_SECTION, ''));
    const tpl = document.createElement('template');
    tpl.innerHTML = md.render(body);
    enhance(tpl.content);
    return { frontmatter: data, fragment: tpl.content };
  };
}

function enhance(root) {
  // Task lists: "[ ] " / "[x] " at the start of a list item.
  for (const li of root.querySelectorAll('li')) {
    const first = firstText(li);
    const m = first && /^\[([ xX])\]\s/.exec(first.data);
    if (!m) continue;
    first.data = first.data.slice(m[0].length);
    li.classList.add('task');
    if (m[1] !== ' ') li.classList.add('done');
    const tick = document.createElement('span');
    tick.className = 'tick';
    tick.dataset.noanchor = '';
    li.prepend(tick);
  }
  // Obsidian callouts: "> [!note] Title".
  for (const bq of root.querySelectorAll('blockquote')) {
    const p = bq.firstElementChild;
    const t = p && firstText(p);
    const m = t && /^\[!(\w+)\][+-]?\s*(.*)/.exec(t.data);
    if (!m) continue;
    bq.classList.add('callout', 'callout-' + m[1].toLowerCase());
    const title = document.createElement('div');
    title.className = 'callout-title';
    title.textContent = m[2] || m[1];
    t.data = t.data.slice(m[0].length).replace(/^\n/, ''); // keep the body after the marker line
    if (p.firstChild?.nodeName === 'BR') p.firstChild.remove();
    bq.prepend(title);
  }
  // Heading ids for the outline.
  const seen = {};
  for (const h of root.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    let id = slug(h.textContent) || 'section';
    if (seen[id]) id += '-' + ++seen[id]; else seen[id] = 1;
    h.id = id;
  }
}

function firstText(el) {
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = w.nextNode())) if (n.data.trim()) return n;
  return null;
}

export const slug = s => s.toLowerCase().trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');

function joinPath(dir, rel) {
  const parts = (dir ? dir.split('/') : []);
  for (const seg of rel.split('/')) {
    if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}
