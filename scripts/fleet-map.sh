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
VERSION="${HL_DRIFTWOOD_VERSION:-0.15.0}"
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

# One scan over everything (/all/), then one per repo (/<repo>/), so each repo
# gets its own readable diagram and the combined one shows how they connect.
# Default engine on purpose: the Mermaid engine writes Mermaid *source*, which
# the viewer shows as text instead of a drawing (the first version of this job
# did exactly that). Auto draws real SVG with the bundled Graphviz (WASM), no
# system dependency. examples/ and test folders hold driftwood's fake demo
# systems and fixtures, not real architecture, so they stay out.
ver="v$(date +%Y%m%d%H%M%S)"
out="$STATE/www/$ver"
mkdir -p "$out"
EXCL="--exclude examples/ --exclude test/ --exclude tests/ --exclude proposals/ --exclude node_modules/"
# The combined picture opens on one box per repo; each box links to that repo's own page.
LINKS="--repo-links ../{repo}/"
if command -v npx >/dev/null 2>&1; then
  scan() { npx --yes "@brignano/driftwood@$VERSION" scan "$1" --out-dir "$2" --no-open $EXCL $LINKS; }
else
  scan() { docker run --rm -v "$STATE:/w" -w /w node:22-alpine npx --yes "@brignano/driftwood@$VERSION" scan "$1" --out-dir "$2" --no-open $EXCL $LINKS; }
fi
if [ -x "$(command -v npx)" ]; then all_in="$STATE/repos"; all_out="$out/all"; else all_in=repos; all_out="www/$ver/all"; fi
scan "$all_in" "$all_out" >"$STATE/last-scan.txt" 2>&1 \
  || { cat "$STATE/last-scan.txt" >&2; rm -rf "$out"; fail "driftwood scan failed"; }
[ -s "$out/all/index.html" ] || { rm -rf "$out"; fail "scan wrote no index.html (found nothing to draw)"; }

cards=""
for r in $REPOS; do
  [ -d "$STATE/repos/$r" ] || continue
  if [ -x "$(command -v npx)" ]; then rin="$STATE/repos/$r"; rout="$out/$r"; else rin="repos/$r"; rout="www/$ver/$r"; fi
  line=$(scan "$rin" "$rout" 2>/dev/null | sed -n 's/^merged: //p' | tail -n1 || true)
  if [ -s "$out/$r/index.html" ]; then
    cards="$cards<a class=\"card\" href=\"./$r/\"><b>$r</b><span>${line:-drawn}</span></a>"
  else
    cards="$cards<div class=\"card none\"><b>$r</b><span>nothing to draw yet</span></div>"
  fi
done
cat > "$out/index.html" <<HTML
<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<title>Fleet map</title><link rel="stylesheet" href="/assets/design-tokens.css">
<style>body{margin:0;background:var(--surface-page,Canvas);color:var(--ink,CanvasText);font-family:Geist,system-ui,sans-serif}
.wrap{max-width:56rem;margin:0 auto;padding:2rem 1rem}h1{margin:0 0 .25rem}p{color:var(--ink-soft,GrayText);margin:.25rem 0 1.5rem}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(14rem,1fr));gap:.75rem}
.card{display:flex;flex-direction:column;gap:.25rem;padding:1rem;border:1px solid var(--line,#8884);border-radius:.75rem;text-decoration:none;color:inherit}
a.card:hover{background:var(--surface-hover,#8881)}.card span{font-size:.85rem;color:var(--ink-soft,GrayText)}.none{opacity:.6}
.all{border-color:var(--action,#2563eb)}</style></head><body><div class="wrap">
<h1>Fleet map</h1><p>Drawn by Driftwood from each repo's files, redrawn every night (last: $(date -u +%Y-%m-%d\ %H:%M) UTC).</p>
<div class="grid"><a class="card all" href="./all/"><b>How it fits together</b><span>every repo in one box each, and what uses what</span></a>$cards</div></div></body></html>
HTML

# A bar at the top of every diagram page: back to the cards, and straight to
# any other repo or the combined view, so you can go from "everything" down to
# one repo and across without the back button. Added after the scan because the
# viewer is driftwood's page, not ours.
nav="<nav aria-label=\"Fleet map\" style=\"display:flex;flex-wrap:wrap;gap:.25rem 1rem;align-items:center;padding:.5rem 1rem;font:500 .85rem Geist,system-ui,sans-serif;border-bottom:1px solid var(--line,#8884);background:var(--surface-page,Canvas);color:var(--ink-soft,GrayText)\"><a href=\"/map/\" style=\"color:inherit\"><b>Fleet map</b></a><a href=\"/map/all/\" style=\"color:inherit\">All repos</a>"
for r in $REPOS; do
  [ -s "$out/$r/index.html" ] && nav="$nav<a href=\"/map/$r/\" style=\"color:inherit\">$r</a>"
done
nav="$nav</nav>"
for page in "$out"/*/index.html; do
  awk -v nav="$nav" '!done && /<body[^>]*>/ { sub(/<body[^>]*>/, "&" nav); done=1 } { print }' "$page" > "$page.tmp" && mv "$page.tmp" "$page"
done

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
