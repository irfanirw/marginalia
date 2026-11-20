#!/usr/bin/env bash
# Deploy Marginalia to Cloudflare Pages (direct upload — no GitHub needed).
#
#   scripts/deploy.sh "What changed"
#
# Commits outstanding work, runs the local build (vendors markdown-it into public/vendor and
# stamps public/version.json with the commit), then uploads.
#
# One-time: ~/.cloudflare/credentials (chmod 600) with
#   CLOUDFLARE_API_TOKEN=...   # Account · Cloudflare Pages: Edit + Account Settings: Read
#   CLOUDFLARE_ACCOUNT_ID=...
set -euo pipefail
cd "$(dirname "$0")/.."                 # → repo root
PROJECT="${PROJECT:-marginalia}"
BRANCH="${BRANCH:-main}"
DIST="public"
# Cloudflare assigns <project>-<suffix>.pages.dev when the bare name is taken globally
# (marginalia.pages.dev belongs to someone else — a Romanian page).
DOMAIN="${DOMAIN:-marginalia-byp.pages.dev}"
MSG="${1:-Update Marginalia}"

if [ -f "$HOME/.cloudflare/credentials" ]; then
  set -a; . "$HOME/.cloudflare/credentials"; set +a
fi
: "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN in ~/.cloudflare/credentials}"
: "${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID in ~/.cloudflare/credentials}"

# 1. Commit outstanding work so version.json can't point at the wrong revision.
if [ -n "$(git status --porcelain)" ]; then
  git add -A
  # Safety net: never commit generated or oversized artefacts.
  if git diff --cached --name-only | grep -qE '^node_modules/|^public/vendor/|^public/version\.json$|\.log$'; then
    echo "refusing to commit — generated paths staged:" >&2
    git diff --cached --name-only | grep -E '^node_modules/|^public/vendor/|^public/version\.json$|\.log$' >&2
    exit 1
  fi
  git -c user.email=deploy@marginalia.local -c user.name="Marginalia Deploy" \
      commit -q -m "$MSG"
  echo "committed $(git rev-parse --short HEAD)"
fi

# 2. Build: vendor markdown-it + stamp the commit.
node scripts/build.js

# 3. Create the project on first run; a no-op (error swallowed) if it already exists.
wrangler pages project create "$PROJECT" --production-branch "$BRANCH" >/dev/null 2>&1 || true

# 4. Upload.
wrangler pages deploy "$DIST" \
  --project-name "$PROJECT" \
  --branch "$BRANCH" \
  --commit-hash "$(git rev-parse HEAD)" \
  --commit-message "$MSG" \
  --commit-dirty=true

echo
echo "live commit: $(git rev-parse --short HEAD)"
echo "verify:      curl -s https://$DOMAIN/version.json"
