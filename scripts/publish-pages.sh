#!/usr/bin/env bash
# Publish the built site to the gh-pages branch, which GitHub Pages serves from that branch's
# root.
#
#   scripts/publish-pages.sh "What changed"
#
# Why a branch and not a GitHub Actions workflow:
#   * pushing .github/workflows/* requires the OAuth `workflow` scope, which the local gh
#     token does not have (and widening it needs a fresh interactive device-flow login);
#   * publishing from a branch needs no CI at all, so there is nothing to break.
# Why not /docs: that directory holds the iOS sideload screenshots, not the web build.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
BRANCH="${BRANCH:-gh-pages}"
MSG="${1:-Publish site}"
REMOTE="${GH_REMOTE:-$(git remote get-url origin)}"

echo "building…"
node scripts/build.js

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
cp -r public/. "$STAGE/"

# _headers is Cloudflare-only — GitHub Pages serves no custom response headers, so shipping
# it there would only suggest a protection that is not in force.
rm -f "$STAGE/_headers"
# Branch publishing runs Jekyll unless this file exists, and Jekyll drops paths starting "_".
: > "$STAGE/.nojekyll"

cd "$STAGE"
git init -q
git add -A
git -c user.email=pages@marginalia.local -c user.name="Marginalia Pages" commit -q -m "$MSG"
echo "files: $(git ls-files | wc -l)"
git push -f "$REMOTE" "HEAD:$BRANCH"
echo "pushed $(git rev-parse --short HEAD) → $BRANCH"
