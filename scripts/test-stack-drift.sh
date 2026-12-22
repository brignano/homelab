#!/usr/bin/env sh
#
# How repo-sync.sh dates an undeployed change, against throwaway repos and a
# fake `docker`. Run by CI and by hand:
#
#   ./scripts/test-stack-drift.sh
#
# What it pins down: the wait is counted from the merge, not from the container's
# start or the commit inside the branch, and an edit to one service in a compose
# file does not count against another.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT INT TERM

# Fake `docker compose ... config --hash <svc>`: the hash is the service's own
# line in the file read from stdin. A file containing BROKEN does not parse.
mkdir -p "$WORK/bin" "$WORK/repo/docker/proxy"
cat > "$WORK/bin/docker" <<'EOS'
#!/bin/sh
for svc in "$@"; do :; done
in=$(cat)
case "$in" in *BROKEN*) exit 1 ;; esac
printf '%s\n' "$in" | sed -n "s/^$svc=/$svc /p"
EOS
chmod +x "$WORK/bin/docker"
PATH="$WORK/bin:$PATH"; export PATH

cd "$WORK/repo"
git init -q -b main .
git config user.email t@t; git config user.name t; git config commit.gpgsign false
F=docker/proxy/docker-compose.yml
at() { GIT_AUTHOR_DATE="@$1 +0000"; GIT_COMMITTER_DATE="@$1 +0000"; export GIT_AUTHOR_DATE GIT_COMMITTER_DATE; }
T=1700000000
put() { # <offset> <caddy> <adguard>
  at $((T + $1)); printf 'caddy=%s\nadguard=%s\n' "$2" "$3" > "$F"; git add .; git commit -qm "$1"
}

# shellcheck source=scripts/deploy-common.sh
. "$HERE/deploy-common.sh"

fail=0
is() { # <name> <offset or empty> <got>
  _w=${2:+$((T + $2))}
  if [ "$_w" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1: want '$_w', got '$3'"; fail=1; fi
}

put 0 c1 a1
START=$((T + 100))     # both containers created here, on c1/a1
is "nothing landed since the start" "" "$(waiting_since "$START" "$F")"
is "service: nothing landed since the start" "" "$(service_waiting_since "$START" "$F" adguard a1)"

put 1000 c2 a1
is "another service's edit does not count" "" "$(service_waiting_since "$START" "$F" adguard a1)"
is "nor when the label never matches Compose's hash" "" "$(service_waiting_since "$START" "$F" adguard odd)"
is "the edited service's does" 1000 "$(service_waiting_since "$START" "$F" caddy c1)"

# Written on a branch before the container started, merged long after.
git checkout -q -b bump HEAD~1; at $((T + 50))
echo doc > docker/proxy/Dockerfile; git add .; git commit -qm branch
git checkout -q main; at $((T + 2000)); git merge -q --no-ff -m merge bump
is "a branch counts from its merge" 2000 "$(waiting_since "$START" docker/proxy/Dockerfile)"

put 3000 c2 a2
put 4000 c3 a2
is "service: waits since its own change, not the newest" 3000 "$(service_waiting_since "$START" "$F" adguard a1)"
is "service: the oldest undeployed change wins" 1000 "$(service_waiting_since "$START" "$F" caddy c1)"
is "paths: the oldest change wins" 1000 "$(waiting_since "$START" "$F")"
is "a caddy edit after the bump does not hide or restart adguard's wait" 3000 "$(service_waiting_since "$START" "$F" adguard odd)"
is "a container on the current version is not waiting" "" "$(service_waiting_since "$START" "$F" adguard a2)"

at $((T + 5000)); echo BROKEN >> "$F"; git add .; git commit -qm broken
is "a version Compose cannot read counts as different" 5000 "$(service_waiting_since "$START" "$F" adguard a2)"

# --- repo-sync.sh end to end: a stack waiting on another stack's network -----------
# Two stacks with the same undeployed change. `parked` joins gateway_edge.
cat > "$WORK/bin/docker" <<'EOS'
#!/bin/sh
case "$*" in
  *"config --services"*) echo svc ;;
  *"config --hash"*) echo "svc new" ;;
  "compose -f docker/parked/"*" config") printf 'networks:\n  edge:\n    name: gateway_edge\n    external: true\n' ;;
  compose*) ;;
  "network inspect"*) [ -f "$FAKE/edge-exists" ] ;;
  ps*working_dir=*status=running*) echo "id-$(echo "$*" | sed 's/.*working_dir=\([^ ]*\).*/\1/; s|.*/||')" ;;
  *config-hash*) echo old ;;
  *compose.service*) echo svc ;;
  *RepoDigests*) echo 1 ;;
  "inspect"*StartedAt*|"inspect"*Created*) date -u -d "@$FAKE_START" +%Y-%m-%dT%H:%M:%SZ ;;
  "inspect"*Image*) echo img ;;
esac
EOS
FAKE=$WORK; export FAKE
now=$(date +%s); FAKE_START=$((now - 900000)); export FAKE_START
git init -q -b main "$WORK/seed"; cd "$WORK/seed"
git config user.email t@t; git config user.name t; git config commit.gpgsign false
mkdir -p docker/parked docker/proxy "$WORK/prom"
echo a > docker/parked/docker-compose.yml; echo a > docker/proxy/docker-compose.yml
at $((now - 800000)); git add .; git commit -qm change
git clone -q "$WORK/seed" "$WORK/box"
sync() {
  HL_REPO="$WORK/box" HL_TEXTFILE_DIR="$WORK/prom" HL_DEPLOY_LOCK="$WORK/lock" HL_AUTOHEAL=no HL_AUTOPULL=no \
    HL_PRUNE=no HL_DIGEST_LOG="" HL_STANDING_FILE="$WORK/standing" sh "$HERE/repo-sync.sh" > "$WORK/report" 2>&1 || true
}
has() { # <name> <file> <pattern>
  if grep -q -- "$3" "$2" 2>/dev/null; then echo "ok    $1"; else echo "FAIL  $1"; cat "$2" "$WORK/report"; fail=1; fi
}
M=$WORK/prom/repo_sync.prom
sync
has "a stack missing a network says what it waits on" "$M" 'drift_seconds{stack="parked",basis="start",waiting_on="gateway"} 800'
has "the log says what it waits for" "$WORK/report" 'parked .*waits for docker/gateway'
has "an ordinary stack has no such label" "$M" 'drift_seconds{stack="proxy",basis="start"} 800'
touch "$WORK/edge-exists"; sync
has "the label goes once the network exists" "$M" 'drift_seconds{stack="parked",basis="start"} 800'

exit $fail
