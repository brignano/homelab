#!/usr/bin/env sh
#
# Look at the lab without touching it. Run on CT 100, from anywhere:
#
#   ./scripts/look.sh                      # this help
#   ./scripts/look.sh health               # health.sh: the whole lab, pass or fail
#   ./scripts/look.sh probes               # probe-status.sh: why a probe is down
#   ./scripts/look.sh repo                 # which commit the box runs, and what is behind
#   ./scripts/look.sh containers           # every container and its state
#   ./scripts/look.sh stack <stack>        # image, start time, health, config drift
#   ./scripts/look.sh logs <container> [n] # last n log lines (default 50, max 500)
#   ./scripts/look.sh job <job> [n]        # last n lines of a cron job's log
#   ./scripts/look.sh metric <text>        # textfile metrics whose line contains <text>
#   ./scripts/look.sh prom <query>         # one instant PromQL query, raw JSON
#
# Why this exists
# ---------------
# Diagnosing something on the box used to mean a run of one-off shell commands,
# and each new shape of command stopped at a permission prompt that Anthony had
# to answer. .claude/settings.json allows this one script instead, so what may
# run without asking is decided here, in review, and not at the prompt.
#
# That only holds while every line below is a read. The rules:
#   - No subcommand writes, restarts, pulls, fetches or deletes anything.
#     health.sh and probe-status.sh keep to that too (HL_NO_FETCH below; one
#     temporary file in /tmp).
#   - No subcommand runs a command, path or container option given by the
#     caller. Arguments are names (checked against name_ok), counts, search
#     text, or a PromQL query sent to Prometheus as data.
#   - No .env value is printed. Compose reads .env to compute a config hash;
#     only the hash is compared. Logs go through redact().
# Needs more than that? Run the command itself, and let it ask.
#
set -u

REPO=$(cd "$(dirname "$0")/.." && pwd)
PROM_URL="${PROMETHEUS_URL:-http://localhost:9090}"
TEXTFILE_DIR="${HL_TEXTFILE_DIR:-/var/lib/node_exporter/textfile}"
LOG_DIR="${HL_LOG_DIR:-/var/log}"

die() { echo "look: $*" >&2; exit 2; }
usage() { sed -n '3,14p' "$0" | sed 's/^# \{0,1\}//'; }

# A stack, container or job name, and nothing else: no slash, no leading dash
# (which docker would read as an option), no whitespace.
name_ok() {
  case "$1" in
    ''|-*|.*|*[!A-Za-z0-9_.-]*) return 1 ;;
  esac
}

# Line count: a plain number, capped so a log cannot flood the session.
count() {
  _n="${1:-50}"
  case "$_n" in ''|*[!0-9]*|??????*) die "line count must be a number: $_n" ;; esac
  [ "$_n" -le 500 ] || _n=500
  echo "$_n"
}

# Logs are the one output here that a service writes, so mask what looks like a
# credential. A safety net for the common shapes, not a guarantee.
redact() {
  sed -E \
    -e 's#(password[^:]{0,60}session: *)[^[:space:]]+#\1***#g' \
    -e 's#(gh[pousr]_|github_pat_|eyJ)[A-Za-z0-9_.-]{8,}#\1***#g' \
    -e 's#(/api/webhook/)[^[:space:]"]+#\1***#g' \
    -e 's#([Cc]ookie: *).*#\1***#g' \
    -e 's#(([A-Z0-9]+_)*KEY(_ID)?=)[^[:space:]]+#\1***#g' \
    -e 's#([Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd] +)(\x27[^\x27]*\x27)#\1***#g' \
    -e 's#(://[^/:@[:space:]]*):[^/@[:space:]]+@#\1:***@#g' \
    -e 's#(discord(app)?\.com/api/webhooks/)[^[:space:]"]+#\1***#g' \
    -e 's#(hc-ping\.com/)[^[:space:]"]+#\1***#g' \
    -e 's#([Bb]earer|[Bb]asic) +[A-Za-z0-9._~+/=-]{8,}#\1 ***#g' \
    -e 's#(([Aa][Pp][Ii][_-]?[Kk][Ee][Yy]|[Tt][Oo][Kk][Ee][Nn]|[Ss][Ee][Cc][Rr][Ee][Tt]|[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd]|[Pp][Aa][Ss][Ss][Ww][Dd])\\?"?[=:] *\\?"?)[^[:space:]"&,;]+#\1***#g'
}

look_repo() {
  git -C "$REPO" --no-pager log -1 --format='running  %h  %cd  %s' --date=iso
  # No fetch: that writes to the checkout. auto-deploy.sh fetches every five
  # minutes, so origin/main here is at most that old.
  _behind=$(git -C "$REPO" rev-list --count HEAD..origin/main 2>/dev/null || echo '?')
  echo "behind   $_behind commit(s), as of the last fetch"
  [ "$_behind" = 0 ] || git -C "$REPO" --no-pager log --oneline -10 HEAD..origin/main 2>/dev/null
  echo "local changes:"
  git -C "$REPO" --no-optional-locks status --short
}

look_stack() {
  name_ok "$1" || die "not a stack name: $1"
  _file="$REPO/docker/$1/docker-compose.yml"
  [ -f "$_file" ] || die "no docker/$1/docker-compose.yml"
  _want=$(docker compose -f "$_file" config --hash='*' 2>/dev/null) || _want=""
  [ -n "$_want" ] || echo "note: compose could not read this stack (missing .env?), so no config comparison"
  _ids=$(docker compose -f "$_file" ps -aq 2>/dev/null)
  [ -n "$_ids" ] || { echo "no containers for $1"; return 0; }
  for _id in $_ids; do
    # Named fields only. A bare `docker inspect` prints the environment, which
    # is where every secret on this box ends up.
    docker inspect --format '{{.Name}}
  state    {{.State.Status}}{{if .State.Health}} ({{.State.Health.Status}}){{end}}, restarts {{.RestartCount}}, exit {{.State.ExitCode}}
  started  {{.State.StartedAt}}
  created  {{.Created}}
  image    {{.Config.Image}}' "$_id"
    _svc=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}' "$_id")
    _have=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$_id")
    _new=$(printf '%s\n' "$_want" | awk -v s="$_svc" '$1 == s { print $2 }')
    if [ -z "$_new" ]; then echo "  config   unknown"
    elif [ "$_new" = "$_have" ]; then echo "  config   matches the compose file"
    else echo "  config   DIFFERS from the compose file: a deploy would recreate it"
    fi
  done
}

look_job() {
  # Only the jobs install-cron.sh declares: /var/log also holds logs that are
  # nobody's business here.
  _job="${1%.sh}"
  name_ok "$_job" || die "not a job name: $1"
  _jobs=$(sed -n 's/^\(JOBS="\)\{0,1\}[^|#]*|\([a-z0-9-]*\)\.sh|.*/\2/p' "$REPO/scripts/install-cron.sh")
  printf '%s\n' "$_jobs" | grep -qxF -- "$_job" \
    || die "unknown job: $_job. One of: $(printf '%s' "$_jobs" | tr '\n' ' ')"
  _n=$(count "${2:-}") || exit 2
  [ -r "$LOG_DIR/$_job.log" ] || die "no log yet at $LOG_DIR/$_job.log"
  tail -n "$_n" "$LOG_DIR/$_job.log" | redact
}

cmd="${1:-help}"
[ $# -eq 0 ] || shift
case "$cmd" in
  health)     HL_NO_FETCH=1 exec "$REPO/scripts/health.sh" ;;
  probes)     exec "$REPO/scripts/probe-status.sh" ;;
  repo)       look_repo ;;
  containers) docker ps -a --format 'table {{.Names}}\t{{.Status}}\t{{.Image}}' ;;
  stack)      look_stack "${1:-}" ;;
  logs)
    name_ok "${1:-}" || die "not a container name: ${1:-}"
    n=$(count "${2:-}") || exit 2
    docker logs --tail "$n" "$1" 2>&1 | redact
    ;;
  job)        look_job "${1:-}" "${2:-}" ;;
  metric)
    [ -n "${1:-}" ] || die "metric needs some text to look for"
    grep -hF -- "$1" "$TEXTFILE_DIR"/*.prom | grep -v '^#' || echo "no metric line contains: $1"
    ;;
  prom)
    [ -n "${1:-}" ] || die "prom needs a query"
    # --data-urlencode "query=..." sends the text as is: only a value starting
    # with @ straight after the name would be read as a file, and = prevents it.
    curl -fsS -m 10 -G "$PROM_URL/api/v1/query" --data-urlencode "query=$1"
    echo
    ;;
  help|-h|--help) usage ;;
  *)          usage >&2; die "unknown subcommand: $cmd" ;;
esac
