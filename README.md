# Ḥāshiya / Marginalia

A quiet markdown reader for an Obsidian vault. Part of a personal setup where the vault lives
on a VPS and this reader is the phone-facing client.

## What it does

- Reads markdown from a vault, plus local files you import on the device
- Highlighting that survives edits — anchors are W3C TextQuoteSelectors, not offsets
- Bookmarks, outline, reading progress, position restore, per-document typography
- **Reads EPUBs** — a book is flattened to markdown server-side so highlights, bookmarks,
  outline and progress work on it exactly as they do on a note, with the book's own table of
  contents kept as working heading links
- Offline: an IndexedDB document cache plus a service worker app shell

## Two ways to run it

**Full, private edition** — `node server.js` on the VPS (Tailscale-only, `:8787`). This is the
real app: the vault tree, note bodies, highlight sync and export all come from `/api/*`.

**Static edition** — everything in `public/` is a plain static site and can be hosted anywhere.
The static build is a reader for **local files and previously cached notes**; with no server
behind it the vault features are unavailable and it says so.

```bash
npm install
node scripts/build.js     # vendors markdown-it, stamps public/version.json
# then serve public/
```

`public/vendor/` and `public/version.json` are build output and are gitignored.

## GitHub Pages

Live at **https://irfanirw.github.io/marginalia/**

Published from the **`gh-pages` branch**, whose root holds the built site:

```bash
scripts/publish-pages.sh "What changed"
```

That builds `public/`, copies it onto `gh-pages` and force-pushes. Pages is set to
**Deploy from a branch → `gh-pages` → `/`**, so there is no CI involved.

**Why a branch rather than a GitHub Actions workflow:** pushing `.github/workflows/*`
requires the OAuth **`workflow`** scope, which a `gh auth login` device-flow token does not
have by default — a push carrying workflow files is rejected outright. Publishing from a
branch sidesteps it entirely. If you later want CI, widen the token with
`gh auth refresh --scopes workflow` and add the workflow back.

**Why not `/docs`:** that directory holds the iOS sideload screenshots.

The app is **subpath-portable**: every asset path is relative, the manifest's `start_url` is
`./#/library`, and `sw.js` derives its shell URLs from its own location. So it works at
`https://<user>.github.io/<repo>/` as well as at a domain root.

### ⚠️ What GitHub Pages cannot do

GitHub Pages **serves no custom response headers**, so `public/_headers` is inert there:
no Content-Security-Policy, no cache-control, no `X-Content-Type-Options`. The same build on
Cloudflare Pages does apply them (that's why the IFC Sentinel deploy is the stricter one).
If a strict CSP matters for this app, host it on Cloudflare Pages instead — the only cost is
losing header support.

## Server API

`/api/info` `/api/tree` `/api/file` `/api/search` `/api/state` `/api/highlights` `/api/export`
`/api/fs` `/api/root` — the last two let the vault root be browsed and changed at runtime.

## Credits

Built with [markdown-it](https://github.com/markdown-it/markdown-it) (vendored) and Google
Fonts (Newsreader, Manrope, JetBrains Mono).
