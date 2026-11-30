// EPUB → Markdown, so the reader can treat a book exactly like a note.
//
// The whole point: Marginalia's features are all keyed off ONE text document — W3C
// TextQuoteSelector anchors, highlight painting, bookmarks, the outline, progress and
// position all index the same string. So instead of teaching every one of those about
// spine documents, we flatten the book into a single markdown string and hand it to the
// existing pipeline untouched. Highlights then survive a re-read for the same reasons they
// do for notes.
//
// Zero dependencies on purpose — server.js has always been dependency-free apart from
// markdown-it on the client. Unzipping uses node:zlib's inflateRaw; the OPF and XHTML are
// read with narrow regexes rather than an XML parser, which is enough for real EPUBs.

import { inflateRawSync, constants as zlibConstants } from 'node:zlib';

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

// ── zip ────────────────────────────────────────────────────────────────────────────────

function readCentralDirectory(buf) {
  // The end-of-central-directory record sits in the last 22 bytes + up to 64 KB comment.
  let eocd = -1;
  const floor = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= floor; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip archive (no end-of-central-directory record)');

  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = new Map();

  for (let n = 0; n < count; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== SIG_CEN) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    entries.set(name, { method, compSize, localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readZipEntry(buf, entries, name) {
  const e = entries.get(name);
  if (!e) return null;
  const lo = e.localOff;
  if (lo + 30 > buf.length || buf.readUInt32LE(lo) !== SIG_LOC) {
    throw new Error(`corrupt local header for ${name}`);
  }
  const nameLen = buf.readUInt16LE(lo + 26);
  const extraLen = buf.readUInt16LE(lo + 28);
  const start = lo + 30 + nameLen + extraLen;
  // compSize can be 0 when the archive used a data descriptor; fall back to the remainder.
  const end = e.compSize ? start + e.compSize : buf.length;
  const data = buf.subarray(start, end);
  if (e.method === 0) return data;
  if (e.method === 8) {
    // Z_SYNC_FLUSH tolerates trailing bytes when compSize was unknown.
    return inflateRawSync(data, { finishFlush: zlibConstants.Z_SYNC_FLUSH });
  }
  throw new Error(`unsupported zip compression method ${e.method} for ${name}`);
}

// ── opf ────────────────────────────────────────────────────────────────────────────────

const attr = (tag, name) => {
  const m = new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return m ? (m[2] !== undefined ? m[2] : m[3]) : null;
};

function parsePackage(opfXml) {
  const title = decode((/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i.exec(opfXml) || [])[1] || '');
  const creator = decode((/<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/i.exec(opfXml) || [])[1] || '');
  const language = decode((/<dc:language[^>]*>([\s\S]*?)<\/dc:language>/i.exec(opfXml) || [])[1] || '');

  // manifest: id → href
  const manifest = new Map();
  for (const tag of opfXml.match(/<item\b[^>]*>/gi) || []) {
    const id = attr(tag, 'id');
    const href = attr(tag, 'href');
    if (id && href) manifest.set(id, { href, type: attr(tag, 'media-type') || '' });
  }
  // spine order
  const spine = [];
  for (const tag of opfXml.match(/<itemref\b[^>]*>/gi) || []) {
    const idref = attr(tag, 'idref');
    if (idref && manifest.has(idref)) spine.push(manifest.get(idref).href);
  }
  return { title, creator, language, manifest, spine };
}

// ── xhtml → markdown ──────────────────────────────────────────────────────────────────

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—',
  ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  copy: '©', reg: '®', trade: '™', deg: '°', middot: '·', bull: '•', dagger: '†',
  eacute: 'é', egrave: 'è', ecirc: 'ê', agrave: 'à', ccedil: 'ç', ouml: 'ö', uuml: 'ü',
  auml: 'ä', szlig: 'ß', oslash: 'ø', aring: 'å', aelig: 'æ',
};

function decode(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}
const safeChar = code => (code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '');

export function xhtmlToMarkdown(html, opts = {}) {
  let s = html;
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<\?xml[\s\S]*?\?>/gi, '');

  // inline emphasis
  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**');
  s = s.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*');
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, '`$1`');
  s = s.replace(/<sup\b[^>]*>([\s\S]*?)<\/sup>/gi, '^$1');
  s = s.replace(/<sub\b[^>]*>([\s\S]*?)<\/sub>/gi, '_$1');

  // headings
  for (let n = 1; n <= 6; n++) {
    s = s.replace(new RegExp(`<h${n}\\b[^>]*>([\\s\\S]*?)<\\/h${n}>`, 'gi'),
      (_, inner) => `\n\n${'#'.repeat(n)} ${inner.replace(/\s+/g, ' ').trim()}\n\n`);
  }

  // lists — mark each <li>, drop the wrappers
  s = s.replace(/<li\b[^>]*>/gi, '\n- ');
  s = s.replace(/<\/(ul|ol|dl)>/gi, '\n\n');
  s = s.replace(/<(ul|ol|dl)\b[^>]*>/gi, '\n\n');

  // block quotes
  s = s.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi,
    (_, inner) => '\n\n' + inner.trim().split('\n').map(l => `> ${l.trim()}`).join('\n') + '\n\n');

  // images and rules
  s = s.replace(/<img\b[^>]*>/gi, tag => {
    const alt = attr(tag, 'alt') || attr(tag, 'title') || '';
    return alt ? `\n\n*[image: ${alt}]*\n\n` : '\n\n*[image]*\n\n';
  });
  s = s.replace(/<hr\b[^>]*\/?>/gi, '\n\n---\n\n');

  // paragraph-ish block boundaries
  s = s.replace(/<(p|div|section|article|tr|figcaption)\b[^>]*>/gi, '\n\n');
  s = s.replace(/<\/(p|div|section|article|tr|figcaption)>/gi, '\n\n');
  s = s.replace(/<br\b[^>]*\/?>/gi, '\n');
  s = s.replace(/<t[dh]\b[^>]*>/gi, ' | ');

  // Section numbers styled by CSS. Some EPUBs emit `<span class="num">I</span>mercy` and let
  // `.num::after { content: ". " }` supply the separator, so the text itself has no "." or
  // space. Without this the outline reads "Imercy". Only fires on number-ish class names and
  // only when the span is NOT already followed by punctuation or whitespace.
  s = s.replace(
    /<span\b[^>]*class\s*=\s*["'][^"']*\b(?:num|number|sectnum|secnum|sec-num|chapter-number|ch-num)\b[^"']*["'][^>]*>([\s\S]*?)<\/span>(?![\s.,:;!?)\]])/gi,
    (_, inner) => `${inner.trim()}. `,
  );

  // links: keep the text by default. With opts.hrefToLink, an internal link is rewritten to a
  // same-note heading link ([[#Heading]]) so an EPUB's table of contents keeps working after
  // conversion instead of collapsing into a dead list.
  // Self-closing anchors (`<a id="p12"/>`) have no `</a>`, so a paired regex would run on to
  // the NEXT real `</a>` and swallow every word in between — strip them first.
  s = s.replace(/<a\b[^>]*\/>/gi, '');
  s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (m, attrs, inner) => {
    if (!opts.hrefToLink) return inner;
    const h = /\bhref\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attrs);
    const label = h ? opts.hrefToLink(h[2] !== undefined ? h[2] : h[3]) : null;
    if (!label) return inner;
    const text = decode(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    return text && text !== label ? `[[#${label}|${text}]]` : `[[#${label}]]`;
  });
  s = s.replace(/<\/?a\b[^>]*>/gi, '');
  // Any other self-closing element left over carries no text.
  s = s.replace(/<(?!\/)[a-z][\w:-]*\b[^>]*\/>/gi, '');

  // strip whatever tags remain
  s = s.replace(/<[^>]+>/g, '');

  s = decode(s);
  return s
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\s+|\s+$/g, '');
}

// ── public api ────────────────────────────────────────────────────────────────────────

const yamlScalar = v => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s+/g, ' ').trim()}"`;

/**
 * Flatten an EPUB into one markdown document.
 * @param {Buffer} buf the .epub bytes
 * @param {string} [fallbackTitle] used when the package has no dc:title
 * @returns {{markdown: string, title: string, author: string, language: string,
 *            chapters: number, bytes: number}}
 */
export function epubToMarkdown(buf, fallbackTitle = 'Untitled') {
  const entries = readCentralDirectory(buf);

  // 1. container.xml → the OPF path
  const container = readZipEntry(buf, entries, 'META-INF/container.xml');
  if (!container) throw new Error('not an EPUB (META-INF/container.xml missing)');
  const opfPath = attr(/<rootfile\b[^>]*>/i.exec(container.toString('utf8'))?.[0] || '', 'full-path');
  if (!opfPath) throw new Error('EPUB has no rootfile in container.xml');

  // 2. the package document
  const opfBuf = readZipEntry(buf, entries, opfPath);
  if (!opfBuf) throw new Error(`EPUB package not found at ${opfPath}`);
  const pkg = parsePackage(opfBuf.toString('utf8'));
  const baseDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';

  // 3. walk the spine — twice. The first pass establishes which heading each document ends up
  // with; the second rewrites internal links to point at those headings, so the book's own
  // table of contents survives conversion as working same-note links.
  const docs = [];
  for (const href of pkg.spine) {
    const name = decodeURIComponent(baseDir + href).replace(/^\.\//, '');
    const raw = readZipEntry(buf, entries, name);
    if (!raw) continue;
    const html = raw.toString('utf8');
    const body = xhtmlToMarkdown(html);
    if (!body) continue;
    // Keep the chapter's own heading if it has one; otherwise give it a label so the outline,
    // progress bar and TOC links still have something to point at.
    const hasHeading = /^#{1,6} \S/m.test(body);
    const own = hasHeading ? (/^#{1,6} (.+)$/m.exec(body) || [])[1] : null;
    docs.push({ path: name, html, hasHeading, label: (own || `Chapter ${docs.length + 1}`).trim() });
  }
  if (!docs.length) throw new Error('EPUB has no readable chapters');

  // A link may name its target with a path, a bare filename, percent-escapes, or a #fragment.
  const norm = v => decodeURIComponent(String(v || '')).replace(/^\.\//, '').replace(/^\//, '').toLowerCase();
  const labelFor = new Map();
  for (const d of docs) {
    const key = norm(d.path);
    labelFor.set(key, d.label);
    labelFor.set(key.split('/').pop(), d.label);
  }
  const resolve = href => {
    if (!href) return null;
    const clean = href.split('#')[0];
    if (!clean) return null;                       // same-document fragment
    const full = norm(baseDir + clean);
    return labelFor.get(full) || labelFor.get(full.split('/').pop()) || null;
  };

  const parts = docs.map(d => {
    const body = xhtmlToMarkdown(d.html, { hrefToLink: resolve });
    return d.hasHeading ? body : `# ${d.label}\n\n${body}`;
  }).map(body => body
    // EPUB markup wraps every list entry in its own block, so consecutive items arrive
    // separated by a blank line and markdown renders them as a loose (double-spaced) list.
    // Tighten only where a blank line sits between two list items.
    .replace(/(^- .*)\n\n(?=- )/gm, '$1\n'));

  const title = pkg.title || fallbackTitle;
  const front = ['---', `title: ${yamlScalar(title)}`];
  if (pkg.creator) front.push(`author: ${yamlScalar(pkg.creator)}`);
  if (pkg.language) front.push(`language: ${yamlScalar(pkg.language)}`);
  front.push('format: epub', '---');

  const markdown = `${front.join('\n')}\n\n${parts.join('\n\n---\n\n')}\n`;
  return {
    markdown,
    title,
    author: pkg.creator || '',
    language: pkg.language || '',
    chapters: parts.length,
    bytes: Buffer.byteLength(markdown),
  };
}

/** Cheap detection so callers can branch before paying for extraction. */
export const looksLikeEpub = name => /\.epub$/i.test(name || '');