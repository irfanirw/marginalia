# Marginalia — Phase 0 (PWA)

A markdown reader for the Obsidian vault that lets you **highlight**, **annotate** and **bookmark** as you read. It writes those marks back into the vault as plain markdown.

This is **Phase 0** of the [[PRD — iOS Markdown Reader]] (`~/ObsidianVault/02 Projects/`). It's a web app served from the VPS over Tailscale, usable on iPhone today. Its job is to prove out the hard part, anchoring, before the native SwiftUI build. The UI follows [[UI Design Reference — iOS Markdown Reader]] (Google Stitch export).

## Run

```bash
npm install                      # markdown-it only
VAULT=~/ObsidianVault HOST=100.120.4.71 PORT=8787 npm start
```

Then on the iPhone (on the tailnet), open `http://100.120.4.71:8787`. Use Safari's Share menu → **Add to Home Screen** to get a full-screen app.

| Env | Default | |
|---|---|---|
| `VAULT` | `~/ObsidianVault` | vault root |
| `HOST` | `127.0.0.1` | bind address. Use the Tailscale IP, never `0.0.0.0` |
| `PORT` | `8787` | |
| `TOKEN` | — | optional bearer token. Enter it in Settings → Access token |

**HTTPS / offline shell.** Service workers need a secure context. To get the offline app shell, front the server with `tailscale serve --bg 8787`, which gives you `https://<host>.<tailnet>.ts.net`. Without HTTPS, everything except the offline shell still works, and documents and state are still cached in IndexedDB.

## What's built (PRD mapping)

| Area | Requirements |
|---|---|
| Library: source picker (Hermes VPS · Local Files · iCloud), resume card, vault tree with Cached badges, search, stats strip | REQ-1–3, 21–23 |
| Reader: GFM (tables, task lists, code blocks with Copy, strikethrough), `[[wikilinks]]`, `![[embeds]]`, callouts, frontmatter card, progress pill, outline/scrubber | REQ-4, 24, 25 |
| Themes: System / Light ("Editorial Native") / Dark ("Night Reading") / Sepia; font size and line height | REQ-5 (D14, D15) |
| Highlights: selection HUD (4 colours, D13), note sheet with category, `[[ ]]` `#` **B** ❝ toolbar, 240-char counter; tap a highlight to recolour, copy or delete | REQ-10–12, 20, 26, 27 |
| Robust anchoring: TextQuoteSelector → fuzzy (Sellers edit-distance search) → block fallback → orphan flag; fuzzy hits self-heal | REQ-13, NFR-3 |
| Bookmarks: block-anchored, labelled, rename/delete, jump | REQ-7–9 |
| Resume: scroll position plus top block, saved per doc | REQ-6 |
| Highlights list: this note / all notes, colour/category/sort filters, sync banner, Jump to text | REQ-14–16, 29 |
| Export: `> "quote"` + `*Added YYYY-MM-DD*` (the [[Book Highlights]] convention), to `_highlights/<note>.md` or appended to the note | REQ-17 |
| Sidecar: `_highlights/<note>.json` (local files: `_highlights/_local/`) | REQ-18 |
| Offline: docs and state cached in IndexedDB; edits queue and sync on reconnect | NFR-2 |

Not built yet: server-side git commit (REQ-19, v1.1), graph anchors (REQ-28), Mermaid/math.

## Layout

```
server.js            zero-dependency HTTP server + vault API
lib/export.js        markdown export (Book Highlights convention)
public/js/anchor.js  anchoring engine (isomorphic, unit-tested)
public/js/text.js    DOM ⇄ text offsets, block ids, painting marks
public/js/render.js  markdown-it + wikilinks/tasks/callouts/frontmatter
public/js/store.js   API client, IndexedDB cache, offline write-back
public/js/app.js     views: Library · Reading · Highlights · Settings
test/                unit tests (node --test) + e2e (playwright-core)
```

### API

`GET /api/info` · `GET /api/tree` · `GET /api/file?path=` · `GET /api/raw?path=` · `GET /api/search?q=` · `GET|PUT /api/state?doc=` · `GET /api/highlights` · `POST /api/export?doc=` (body `{mode: "sidecar"|"append"}`).

All paths are confined to the vault. Hidden directories (`.git`, `.obsidian`) are refused.

## Tests

```bash
npm test                                         # anchoring + export unit tests
CHROME=… PLAYWRIGHT_CORE=… node test/e2e.mjs DIR # 25 browser checks incl. AC-2…AC-5
```

The e2e test expects a vault copy at `DIR/vault` containing `test/fixtures/Book Habits.md` under `04 Resources/`, served on `:8790`. It never touches the real vault.

Screenshots from the e2e run are in `docs/screenshots/`.

## iPhone app (`mobile/`)

An Expo (React Native, SDK 58) shell that runs the same reader inside a WKWebView. `scripts/build-embed.mjs` inlines the PWA into `mobile/web/page.ts`. The WebView loads it with `baseUrl` set to the vault server, so `/api/` calls and IndexedDB work exactly as in the browser. The native side provides the clipboard (the page isn't a secure context) and a saved server address, changeable in Settings → Vault connection. No Xcode needed.

After any change in `public/`, regenerate the page:

```bash
npm run build:mobile
```

**Try it now in Expo Go (free):**

```bash
cd mobile && REACT_NATIVE_PACKAGER_HOSTNAME=100.120.4.71 npx expo start --lan
```

Then open `exp://100.120.4.71:8081` in Expo Go on the phone (Tailscale on).

**Install on iPhone for free (no Xcode, no paid Apple account):**

1. **Build.** Push this repo to a *private* GitHub repo. Then go to Actions → **iOS unsigned IPA** → *Run workflow* (or push a tag `ios-v1`). A free GitHub Mac builds the app in about 15–25 minutes. Download the `Marginalia-unsigned-ipa` artifact and unzip it to get `Marginalia-unsigned.ipa`.
2. **Sign and install** on your Mac (or a Windows PC) with your normal Apple ID:
   - **Sideloadly** (sideloadly.io): connect the iPhone by USB, drop in the `.ipa`, enter your Apple ID, then *Start*.
   - or **AltStore** (altstore.io): install AltServer, install AltStore on the phone, then open the `.ipa` from AltStore → My Apps → **+**.
3. **On the iPhone:**
   - Settings → General → VPN & Device Management → trust your Apple ID.
   - Settings → Privacy & Security → **Developer Mode** → on (the phone restarts).
4. **Keep Tailscale connected.** The app talks to `http://100.120.4.71:8787`; you can change this in Settings → Vault connection.

Free-account limits:
- The app **expires after 7 days**. Re-sign it with Sideloadly; your highlights live in the vault, so nothing is lost. With AltServer running on the Mac, AltStore refreshes it automatically over the same Wi-Fi.
- At most 3 sideloaded apps at a time.
- Rebuild (step 1) only when the code changes. Re-signing the same `.ipa` is enough to renew.

**Install a standalone app (EAS cloud build, needs the $99/yr Apple Developer Program):**

```bash
cd mobile
npx eas-cli@latest login
npx eas-cli@latest device:create                      # open the link on the iPhone to register it
npx eas-cli@latest build -p ios --profile preview     # ad hoc build; install from the link/QR
```

On the iPhone, turn on Settings → Privacy & Security → Developer Mode when iOS asks. `production` + `eas submit` goes to TestFlight instead.
