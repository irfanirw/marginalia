// Build step for static hosting (Cloudflare Pages) — the Marginalia equivalent of IFC
// Sentinel's scripts/build.js.
//
//   1. vendor markdown-it, which server.js normally streams out of node_modules
//   2. stamp public/version.json so a live deploy can be verified from outside
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'vendor');
const SRC = path.join(ROOT, 'node_modules', 'markdown-it', 'dist', 'markdown-it.min.js');

if (!fs.existsSync(SRC)) {
  console.error(`markdown-it not installed at ${SRC} — run npm install first`);
  process.exit(1);
}
fs.mkdirSync(OUT, { recursive: true });
fs.copyFileSync(SRC, path.join(OUT, 'markdown-it.min.js'));
console.log('vendored markdown-it.min.js → public/vendor');

let commit = (process.env.CF_PAGES_COMMIT_SHA || process.env.GITHUB_SHA || '').slice(0, 7);
if (!commit) {
  try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT }).toString().trim().slice(0, 7); }
  catch { /* not a repo — leave unknown */ }
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
fs.writeFileSync(path.join(ROOT, 'public', 'version.json'), JSON.stringify({
  app: 'marginalia',
  version: pkg.version,
  commit: commit || 'unknown',
  built: new Date().toISOString(),
}, null, 2) + '\n');
console.log(`stamped public/version.json → ${commit || 'unknown'}`);
// The publishable site is public/. scripts/publish-pages.sh copies it onto the gh-pages
// branch, which GitHub Pages serves from that branch's root. Deliberately NOT docs/ — that
// directory holds the iOS sideload screenshots.
