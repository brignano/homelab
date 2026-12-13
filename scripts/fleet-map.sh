#!/usr/bin/env sh
#
# Nightly fleet map: one Driftwood scan over every build repo, published at
# https://work.$HOMELAB_DOMAIN/map/ (homelab#442, brignano/driftwood#194).
#
# Cron (scripts/install-cron.sh): 40 5 * * *
#
# What it does
# ------------
# 1. Shallow-clones or fast-forwards each repo in REPOS into $STATE/repos.
#    The read-only token (READ_GITHUB_TOKEN in docker/proxy/.env, Contents:
#    Read on these repos) goes in a git header, never in a URL or a remote, so
#    it is not written to .git/config or the process list's arguments.
# 2. Runs `driftwood scan $STATE/repos`, which draws all of them as one picture.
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
VERSION="${HL_DRIFTWOOD_VERSION:-0.13.0}"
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

# Node on the host if there is one, otherwise a throwaway container.
ver="v$(date +%Y%m%d%H%M%S)"
out="$STATE/www/$ver"
if command -v npx >/dev/null 2>&1; then
  npx --yes "@brignano/driftwood@$VERSION" scan "$STATE/repos" --out-dir "$out" --engine mermaid --no-open \
    --exclude 'test/' --exclude 'tests/' --exclude 'node_modules/' >"$STATE/last-scan.txt" 2>&1 \
    || { cat "$STATE/last-scan.txt" >&2; rm -rf "$out"; fail "driftwood scan failed"; }
else
  docker run --rm -v "$STATE:/w" -w /w node:22-alpine \
    npx --yes "@brignano/driftwood@$VERSION" scan repos --out-dir "www/$ver" --engine mermaid --no-open \
    --exclude 'test/' --exclude 'tests/' --exclude 'node_modules/' >"$STATE/last-scan.txt" 2>&1 \
    || { cat "$STATE/last-scan.txt" >&2; rm -rf "$out"; fail "driftwood scan failed (docker)"; }
fi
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
