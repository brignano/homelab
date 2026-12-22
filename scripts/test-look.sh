#!/usr/bin/env sh
#
# look.sh against a fake `docker` and `curl`. It runs on CT 100 without a
# permission prompt, so what is tested is mostly what it must refuse: options
# and paths passed as names, logs that are not a cron job's, and credentials in
# output. Run by CI and by hand: ./scripts/test-look.sh
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT INT TERM
mkdir -p "$WORK/bin" "$WORK/log" "$WORK/metrics"

fail=0
ok() { echo "ok    $1"; }
bad() { echo "FAIL  $1"; fail=1; }

# Both fakes record their arguments, one call per line.
cat > "$WORK/bin/docker" <<'FAKE'
#!/bin/sh
echo "docker $*" >> "$FAKE_WORK/calls"
case "$*" in
  *"config --hash"*) echo "grafana $FAKE_HASH" ;;
  *"ps -aq"*) echo abc123 ;;
  *compose.service*) echo grafana ;;
  *config-hash*) echo hash-running ;;
  logs*) cat "$FAKE_WORK/service.log" ;;
esac
FAKE
cat > "$WORK/bin/curl" <<'FAKE'
#!/bin/sh
echo "curl $*" >> "$FAKE_WORK/calls"
FAKE
chmod +x "$WORK/bin/docker" "$WORK/bin/curl"

cat > "$WORK/service.log" <<'LOG'
plain line
postgres://homelab:hunter2secret@db:5432/x
Authorization: Bearer hunter2secret
{"api_key":"hunter2secret","ok":true}
GET /feed?apikey=hunter2secret&x=1
https://discord.com/api/webhooks/1/hunter2secret
https://hc-ping.com/hunter2secret
A temporary password is provided for this session: hunter2secret
Authorization: token ghp_hunter2secret
WIREGUARD_PRIVATE_KEY=hunter2secret
POST /api/webhook/hunter2secret
ALTER ROLE x PASSWORD 'hunter2secret'
{\"token\":\"hunter2secret\"}
Cookie: SID=hunter2secret
LOG
cp "$WORK/service.log" "$WORK/log/heartbeat.log"
echo "private" > "$WORK/log/life-budget-set.log"
printf '# HELP demo_x x\ndemo_x{job="a"} 1\n' > "$WORK/metrics/a.prom"

look() {
  : > "$WORK/calls"
  PATH="$WORK/bin:$PATH" FAKE_WORK="$WORK" FAKE_HASH="${HASH:-hash-running}" \
    HL_LOG_DIR="$WORK/log" HL_TEXTFILE_DIR="$WORK/metrics" "$HERE/look.sh" "$@" > "$WORK/out" 2>&1
}
says() { if grep -qF -- "$2" "$WORK/out"; then ok "$1"; else bad "$1"; cat "$WORK/out"; fi; }
hides() { if grep -qF -- "$2" "$WORK/out"; then bad "$1"; else ok "$1"; fi; }
# Refused before docker or curl was ever called.
refuses() {
  _n=$1; shift
  if look "$@"; then bad "$_n (exit 0)"
  elif [ -s "$WORK/calls" ]; then bad "$_n (ran: $(cat "$WORK/calls"))"
  else ok "$_n"; fi
}

look; says "no arguments prints the help" "look.sh stack"
refuses "unknown subcommand" restart grafana
refuses "logs: an option is not a name" logs --details
refuses "logs: no name" logs
refuses "logs: a command is not a name" logs 'a;reboot'
refuses "logs: a count must be a number" logs grafana --follow
refuses "stack: a path is not a name" stack ../../etc
refuses "stack: unknown stack" stack nope
refuses "job: a path is not a name" job ../../etc/passwd
refuses "job: a log that is not a cron job's" job life-budget-set
refuses "prom: no query" prom
refuses "metric: no text" metric

look logs grafana 9000
if grep -q -- '--tail 500 grafana' "$WORK/calls"; then ok "logs: count is capped"; else bad "logs: count is capped"; fi
says "logs: ordinary lines survive" "plain line"
hides "logs: credentials are masked" hunter2secret
look job heartbeat; says "job: reads a cron job's log" "plain line"
hides "job: credentials are masked" hunter2secret
look job heartbeat.sh 1; hides "job: accepts .sh and a count" "plain line"

HASH=hash-running look stack monitoring; says "stack: config matches" "matches the compose file"
if grep 'docker inspect' "$WORK/calls" | grep -qv -- --format; then
  bad "stack: never a bare inspect"; else ok "stack: never a bare inspect"; fi
HASH=hash-new look stack monitoring; says "stack: config drift is named" "DIFFERS"

look metric demo_x; says "metric: finds a series" 'demo_x{job="a"} 1'
hides "metric: skips comments" HELP
look prom '@/etc/passwd'
if grep -qF -- '--data-urlencode query=@/etc/passwd' "$WORK/calls"; then ok "prom: the query is data, not a file"; else bad "prom: the query is data"; fi

# health.sh fetches unless told not to; look.sh must tell it.
if grep -q 'HL_NO_FETCH=1 exec .*health.sh' "$HERE/look.sh" && grep -q 'HL_NO_FETCH:-' "$HERE/health.sh"; then
  ok "health: does not fetch"; else bad "health: does not fetch"; fi

# Nothing in the script may change the box. A blunt check, on purpose: a new
# subcommand that trips it needs a look, not a wider pattern.
if sed -e 's/#.*//' -e '/^ *echo /d' "$HERE/look.sh" | grep -nE \
  'docker (exec|run|rm|restart|start|stop|kill|pull|system|volume|network)|compose [^|]*(up|down|restart|pull|build|exec|run)( |$)|git [^|]*(pull|fetch|reset|checkout|clean)( |$)|(^|[ ;|])(rm|mv|cp|tee|kill|systemctl|eval|source) |-X +(POST|PUT|DELETE)'; then
  bad "look.sh only reads"
else
  ok "look.sh only reads"
fi

exit "$fail"
