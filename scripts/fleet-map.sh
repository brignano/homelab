#!/usr/bin/env bash
#
# Nightly fleet map (brignano/driftwood#194). Shallow-clones every repo in the
# Build project into one scratch folder, runs ONE `driftwood scan` over the
# folder, and writes the interactive viewer to docker/work/site/map/. Caddy
# already serves that folder, so the map is at work.<domain>/map/ (LAN and
# tailnet only) with no proxy change. Run from cron on CT 100:
#
#   30 5 * * * /root/homelab/scripts/fleet-map.sh >> /var/log/fleet-map.log 2>&1
#
# Reads only: clones with the read-only READ_GITHUB_TOKEN from
# docker/proxy/.env (the one Work and Ideas share), no new secrets. If that
# token cannot read a private repo's contents, that repo is skipped and listed
# in the page's summary instead of failing the run. Needs git and Node 20+.
set -euo pipefail
cd "$(dirname "$0")/.."

REPOS="${FLEET_MAP_REPOS:-homelab ai-tools design driftwood guidebook sites receipts brignano.io breakeven card}"
OWNER="${FLEET_MAP_OWNER:-brignano}"
VERSION="${FLEET_MAP_DRIFTWOOD:-latest}"
OUT="${FLEET_MAP_OUT:-docker/work/site/map}"

token="${READ_GITHUB_TOKEN:-}"
if [ -z "$token" ] && [ -f docker/proxy/.env ]; then
  token=$(sed -n 's/^READ_GITHUB_TOKEN=//p' docker/proxy/.env | head -1 | tr -d '"'"'")
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/repos"
skipped=""

for r in $REPOS; do
  url="https://github.com/$OWNER/$r.git"
  # The token goes in a header for this one command, never into the URL, the
  # clone's config or the log.
  if [ -n "$token" ]; then
    auth=$(printf 'x-access-token:%s' "$token" | base64 -w0)
    set -- -c "http.extraHeader=Authorization: Basic $auth"
  else
    set --
  fi
  if ! git "$@" clone -q --depth 1 "$url" "$work/repos/$r" 2>/dev/null; then
    skipped="$skipped $r"
  fi
done

npx --yes "@brignano/driftwood@$VERSION" scan "$work/repos" --out-dir "$work/scan" --no-open >/dev/null

rm -rf "$OUT"
mkdir -p "$OUT"
cp -r "$work/scan/." "$OUT/"
{
  echo
  echo "Drawn $(date -u +'%Y-%m-%d %H:%M UTC') from: $(ls "$work/repos" | tr '\n' ' ')"
  [ -n "$skipped" ] && echo "Skipped (could not clone with the read token):$skipped"
} >> "$OUT/summary.md"
echo "wrote $OUT/ (skipped:${skipped:- none})"
