#!/usr/bin/env node
// Convert an EPUB into an Obsidian note, keeping the book's table of contents as working
// links.
//
//   node scripts/epub-to-note.mjs <book.epub> [out.md]
//
// The TOC problem: an EPUB's contents page is a list of <a href="chapter.xhtml"> entries.
// Flattened naively that becomes a dead bullet list. lib/epub.js resolves each href to the
// heading the target document ends up with and emits [[#Heading]] instead — an Obsidian
// same-note heading link, which survives the conversion and still jumps to the chapter.
//
// Every link it produces is then checked against the headings actually in the note, so a
// conversion that produced dead links fails loudly instead of looking fine.
import fs from 'node:fs';
import path from 'node:path';
import { epubToMarkdown } from '../lib/epub.js';

const [src, outArg] = process.argv.slice(2);
if (!src) {
  console.error('usage: node scripts/epub-to-note.mjs <book.epub> [out.md]');
  process.exit(2);
}

const buf = fs.readFileSync(src);
const fallback = path.basename(src, path.extname(src));
const book = epubToMarkdown(buf, fallback);

// Record where the text came from, so the note explains itself later.
let md = book.markdown.replace(/^(---\n[\s\S]*?)(\n---\n)/, (_, head, tail) =>
  `${head}\nsource: "${path.basename(src)}"${tail}`);

// ── link integrity ────────────────────────────────────────────────────────────────────
const headings = new Set(
  md.split('\n')
    .filter(l => /^#{1,6} /.test(l))
    .map(l => l.replace(/^#{1,6}\s+/, '').trim()),
);
const links = [...md.matchAll(/\[\[#([^\]|]+)(?:\|[^\]]*)?\]\]/g)].map(m => m[1].trim());
const broken = [...new Set(links.filter(t => !headings.has(t)))];
const uniqueTargets = new Set(links);

// ── write ─────────────────────────────────────────────────────────────────────────────
const out = outArg || path.join(path.dirname(src), `${fallback}.md`);
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
fs.writeFileSync(out, md);

console.log(`source   : ${path.basename(src)}  (${buf.length.toLocaleString()} bytes)`);
console.log(`title    : ${book.title}`);
console.log(`author   : ${book.author || '—'}`);
console.log(`chapters : ${book.chapters}`);
console.log(`headings : ${headings.size}`);
console.log(`note     : ${out}  (${md.length.toLocaleString()} chars)`);
console.log(`toc links: ${links.length} across ${uniqueTargets.size} targets`);
if (broken.length) {
  console.log(`BROKEN   : ${broken.length} link target(s) have no matching heading:`);
  for (const b of broken.slice(0, 10)) console.log(`   ✗ [[#${b}]]`);
  process.exitCode = 1;
} else {
  console.log('links    : all resolve to a heading in the note ✓');
}