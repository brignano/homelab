#!/usr/bin/env sh
#
# Nightly fleet map: one Driftwood scan over every build repo, published at
# https://$HOMELAB_DOMAIN/architecture/ (framed from /architecture/view/; /map redirects, homelab#461, #442, brignano/driftwood#194).
#
# Cron (scripts/install-cron.sh): 40 5 * * *
#
# What it does
# ------------
# 1. Shallow-clones or fast-forwards each repo in REPOS into $STATE/repos.
#    The read-only token (READ_GITHUB_TOKEN in docker/proxy/.env, Contents:
#    Read on these repos) goes in a git header, never in a URL or a remote, so
#    it is not written to .git/config or the process list's arguments.
# 2. Runs `driftwood scan $STATE/repos --site`, which writes the overview, a page
#    per repo and the whole map.
# 3. Publishes the result atomically: a new versioned folder, then the
#    `current` symlink moves. Caddy serves .../current, so a reader never sees a
#    half-written map. Two versions are kept.
#
# A failed run changes nothing: yesterday's map stays up, the job exits
# non-zero and says why on stderr (cron's log), and the metric below goes to 0.
# A repo that cannot be fetched is skipped and reported; the rest still draw.
#
# Reads and clones only. Never writes to GitHub, never touches the homelab
# working tree, never prints the token.
set -eu
REPO=$(cd "$(dirname "$0")/.." && pwd)
. "$REPO/scripts/metrics.sh"

STATE="${HL_FLEET_MAP_DIR:-/var/lib/homelab/fleet-map}"
OWNER="${HL_FLEET_OWNER:-brignano}"
GIT_BASE="${HL_FLEET_GIT_BASE:-https://github.com}"
REPOS="${HL_FLEET_REPOS:-homelab ai-tools design driftwood guidebook sites receipts brignano.io breakeven card}"
# Pinned on purpose, like the CI step: bump it when driftwood is published.
VERSION="${HL_DRIFTWOOD_VERSION:-0.20.0}"
ENV_FILE="${HL_PROXY_ENV:-$REPO/docker/proxy/.env}"

fail() {
  echo "fleet-map: $*" >&2
  metrics_open fleet_map
  metric_help homelab_fleet_map_success gauge "1 if the last fleet map run published a map"
  metric homelab_fleet_map_success 0
  metrics_close
  exit 1
}

token=${READ_GITHUB_TOKEN:-}
if [ -z "$token" ] && [ -r "$ENV_FILE" ]; then
  token=$(sed -n 's/^READ_GITHUB_TOKEN=//p' "$ENV_FILE" | tail -n1 | tr -d "\"'")
fi
[ -n "$token" ] || fail "READ_GITHUB_TOKEN is not set (docker/proxy/.env); nothing to clone with"

auth=$(printf 'x-access-token:%s' "$token" | base64 | tr -d '\n')
gitq() { git -c "http.extraheader=Authorization: Basic $auth" "$@"; }

mkdir -p "$STATE/repos" "$STATE/www"
skipped=""
ok=0
for r in $REPOS; do
  dir="$STATE/repos/$r"
  url="$GIT_BASE/$OWNER/$r.git"
  if [ -d "$dir/.git" ]; then
    if gitq -C "$dir" fetch --quiet --depth 1 origin HEAD 2>/dev/null \
       && git -C "$dir" reset --quiet --hard FETCH_HEAD; then ok=$((ok + 1)); else skipped="$skipped $r"; fi
  else
    rm -rf "$dir"
    if gitq clone --quiet --depth 1 "$url" "$dir" 2>/dev/null; then ok=$((ok + 1)); else rm -rf "$dir"; skipped="$skipped $r"; fi
  fi
done
[ "$ok" -gt 0 ] || fail "could not fetch any repo; does the token have Contents: Read on them?"
[ -z "$skipped" ] || echo "fleet-map: skipped (could not fetch):$skipped" >&2

# One scan, written as a small site (driftwood's --site): the overview at
# index.html, a page per repo with something to draw at <repo>/, and the whole
# map at explore.html. It brings its own menu and full-screen pictures, so this
# script adds no page or bar of its own.
# examples/ and test folders hold driftwood's fake demo systems and fixtures,
# not real architecture, so they stay out.
#
# The project groups and Visit links come from the file the public
# architecture page uses, in ai-tools, so the two can't disagree. Without it
# the scan still draws, ungrouped. `--public` is left out on purpose: this page
# is private, so the homelab is drawn in full here.
ver="v$(date +%Y%m%d%H%M%S)"
out="$STATE/www/$ver"
mkdir -p "$out"
rm -f "$STATE/repos/driftwood.config.yaml"
groups="$STATE/repos/ai-tools/fleet/architecture/driftwood.config.yaml"
[ ! -r "$groups" ] || cp "$groups" "$STATE/repos/driftwood.config.yaml"
# npx on the host if it is there (the tests), else Node in a throwaway
# container, where $STATE is /w.
if command -v npx >/dev/null 2>&1; then
  base="$STATE"
  run() { npx "$@"; }
else
  base=/w
  run() { docker run --rm -v "$STATE:/w" -w /w node:22-alpine npx "$@"; }
fi
set -- --yes "@brignano/driftwood@$VERSION" scan "$base/repos" --site \
  --group-by tag:audience --title "Architecture" \
  --headline "Everything I build, drawn from the code." \
  --intro "Redrawn every night from each project's own files." \
  --exclude examples/ --exclude test/ --exclude tests/ --exclude proposals/ --exclude node_modules/ \
  --out-dir "$base/www/$ver" --no-open
# Last night's map, so the page can say what changed since.
[ ! -s "$STATE/www/current/snapshot.json" ] || set -- "$@" --previous "$base/www/current/snapshot.json"
run "$@" >"$STATE/last-scan.txt" 2>&1 \
  || { cat "$STATE/last-scan.txt" >&2; rm -rf "$out"; fail "driftwood scan failed"; }
[ -s "$out/index.html" ] || { rm -rf "$out"; fail "scan wrote no index.html (found nothing to draw)"; }

# Atomic swap: a new symlink renamed over the old one.
ln -s "$ver" "$STATE/www/current.new"
mv -T "$STATE/www/current.new" "$STATE/www/current"
# Keep the two newest versions.
ls -1d "$STATE"/www/v* 2>/dev/null | sort | head -n -2 | while read -r old; do rm -rf "$old"; done

metrics_open fleet_map
metric_help homelab_fleet_map_success gauge "1 if the last fleet map run published a map"
metric homelab_fleet_map_success 1
metric_help homelab_fleet_map_repos gauge "Repos drawn in the last fleet map"
metric homelab_fleet_map_repos "$ok"
metric_help homelab_fleet_map_timestamp_seconds gauge "When the fleet map was last published"
metric homelab_fleet_map_timestamp_seconds "$(date +%s)"
metrics_close
echo "fleet-map: published $ver ($ok repos)"
