# shellcheck shell=sh
#
# What repo-sync.sh and auto-deploy.sh both need to agree on. Sourced, not run.
#
# Two scripts restart stacks unattended: repo-sync nightly, auto-deploy after a
# merge. If each kept its own idea of "the stack came back", one of them would
# eventually call a deploy healthy that the other calls broken. So the
# definition lives here, once. The same goes for the lock: there is one, and
# everything that deploys takes it (see /deploy step 1 for the manual side).
#
# Callers set REPO before calling job_only. VERIFY_TRIES and VERIFY_DELAY can be
# set before sourcing; the defaults are repo-sync's.

VERIFY_TRIES="${VERIFY_TRIES:-${HL_VERIFY_TRIES:-3}}"
VERIFY_DELAY="${VERIFY_DELAY:-${HL_VERIFY_DELAY:-10}}"

# One lock for every deploy: auto-deploy.sh, repo-sync.sh, and /deploy by hand.
# Without it, a merge landing at 04:00 means two `git pull`s and two
# `docker compose up -d` racing on the same tree and the same stacks.
DEPLOY_LOCK="${HL_DEPLOY_LOCK:-/run/lock/homelab-deploy.lock}"

# Containers compose is currently running for this stack directory.
running_ids() {
  docker ps --filter "label=com.docker.compose.project.working_dir=$1" \
            --filter "status=running" --format '{{.ID}}' 2>/dev/null || true
}

# Did the stack come back? Three questions, because each can fail alone: are at
# least as many containers running as before, is anything stuck in a restart
# loop (which `status=running` would otherwise happily count), and does any
# container's own healthcheck say it is unhealthy. The last only applies to
# services with a `healthcheck:`; "starting" is not a failure, since a slow boot
# is not a broken one.
verify_stack() {
  _abs=$1; _want=$2; _try=0
  while [ "$_try" -lt "$VERIFY_TRIES" ]; do
    sleep "$VERIFY_DELAY"
    _try=$((_try + 1))
    _now=$(running_ids "$_abs" | wc -l | tr -d ' ')
    _bad=$(docker ps --filter "label=com.docker.compose.project.working_dir=$_abs" \
                     --filter "status=restarting" --format '{{.ID}}' 2>/dev/null | wc -l | tr -d ' ')
    _sick=$(docker ps --filter "label=com.docker.compose.project.working_dir=$_abs" \
                      --filter "health=unhealthy" --format '{{.Names}}' 2>/dev/null | tr '\n' ' ')
    if [ "$_now" -ge "$_want" ] && [ "$_bad" -eq 0 ] && [ -z "$_sick" ]; then
      return 0
    fi
  done
  if [ -n "$_sick" ]; then
    echo "$_now/$_want running, $_bad restarting, unhealthy: ${_sick% }"
  else
    echo "$_now/$_want running, $_bad restarting"
  fi
  return 1
}

# job_only <compose>: every service carries a profile, so `up -d` starts
# nothing and cron runs it with `docker compose run` (docker/photos/). Its
# one-off container can be up when this runs, which must not read as a stack to
# pull, heal or call stale. Asked of Compose rather than listed here, and only
# an answer that parsed counts: a compose file that cannot be read is not one.
job_only() {
  _jo=$(cd "$REPO" && docker compose -f "$1" config --services 2>/dev/null) || return 1
  [ -z "$_jo" ]
}

in_list() {
  for _w in $2; do [ "$_w" = "$1" ] && return 0; done
  return 1
}

# Which Discord webhook a report goes to, by its embed colour. Red and amber
# (something broke, something wants a person) go to #alerts through
# DISCORD_ALERT_WEBHOOK. Green (it worked, nothing to do) goes to #deploys
# through DISCORD_REPORT_WEBHOOK, so #alerts stays quiet unless it matters.
# With no report webhook set, green falls back to #alerts as before. Reads only
# the two keys it needs from ENV_FILE, never sources it. Prints the URL, or
# nothing when neither is set.
discord_webhook() { # <embed colour>
  if [ "${1:-}" = 7323541 ]; then   # --success #6fbf95
    _dw=$(sed -n 's/^DISCORD_REPORT_WEBHOOK=//p' "$ENV_FILE" 2>/dev/null | tail -n1 | tr -d '"'"'"' \r' || true)
    if [ -n "$_dw" ]; then printf '%s' "$_dw"; return 0; fi
  fi
  sed -n 's/^DISCORD_ALERT_WEBHOOK=//p' "$ENV_FILE" 2>/dev/null | tail -n1 | tr -d '"'"'"' \r' || true
}

# Escape for JSON by hand rather than depending on jq or python being installed:
# backslashes first, then quotes, then fold newlines into \n.
json_escape() {
  printf '%s' "${1:-}" \
    | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' \
    | awk 'NR > 1 { printf "\\n" } { printf "%s", $0 }'
}
json_escape_line() {
  printf '%s' "${1:-}" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

# standing_key <report sections>: what a report says is waiting, without the ages
# that change every night ("caddy (image, 3d)" and "(image, 4d)" are the same
# thing waiting).
standing_key() {
  printf '%s\n' "$1" | sed -e 's/([^)]*)//g' -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' \
    | grep -v '^$' | sort | cksum | cut -d' ' -f1
}

# standing_unchanged <file> <key> <now>: was exactly this reported in the last
# week? 6.5 days, so a weekly reminder lands on the same nightly run.
standing_unchanged() {
  [ -f "$1" ] || return 1
  read -r _sk _st < "$1" || return 1
  case "$_st" in ''|*[!0-9]*) return 1 ;; esac
  [ "$_sk" = "$2" ] && [ $(($3 - _st)) -lt 561600 ]
}

standing_save() { # <file> <key> <now>
  mkdir -p "$(dirname "$1")" 2>/dev/null || true
  printf '%s %s\n' "$2" "$3" > "$1" 2>/dev/null || true
}
# Nothing waits any more, so the next thing that does is news.
standing_clear() { # <file>
  rm -f "$1" 2>/dev/null || true
}

# missing_networks <stack>: external networks the stack joins that do not exist
# on this box. Compose will not create an external network, so `up -d` would
# fail on it every time; it belongs to another stack that has to come up first
# (docker/tunnel joins gateway_edge, which docker/gateway creates). That is a
# person's call, not a failure: auto-deploy never starts a stopped stack. Read
# from Compose's own resolved config, so names set by interpolation count. A
# config that cannot be read says nothing here; `up -d` will say it instead.
missing_networks() {
  _cfg=$(docker compose -f "docker/$1/docker-compose.yml" config </dev/null 2>/dev/null) || return 0
  for _n in $(printf '%s\n' "$_cfg" | awk '
      /^[^ #]/      { if (in_net && ext && name != "") print name
                      in_net = ($0 ~ /^networks:/); name = ""; ext = 0; next }
      !in_net       { next }
      /^  [^ ]/     { if (ext && name != "") print name
                      name = $1; sub(/:$/, "", name); ext = 0; next }
      /^    name: / { name = $2; next }
      /^    external: true/ { ext = 1 }
      END           { if (in_net && ext && name != "") print name }'); do
    docker network inspect "$_n" >/dev/null 2>&1 || printf '%s ' "$_n"
  done
}

# waiting_since <epoch> <pathspec...>: when the oldest change to these paths that
# landed on main after <epoch> landed. Empty if nothing did. That is how long a
# container from <epoch> has been waiting for a deploy.
#
# --first-parent because it is the merge that puts a change on main. The commit
# inside the branch can be days older, even older than the container.
waiting_since() {
  _ws=$1; shift
  git log --first-parent --format=%ct -- "$@" 2>/dev/null \
    | awk -v s="$_ws" '$1 > s { o = $1 } END { if (o != "") print o }' || true
}

# service_hash_at <commit> <compose> <service>: Compose's config hash for one
# service as main had it at that commit. Empty if Compose cannot read it.
service_hash_at() {
  git show "$1:$2" 2>/dev/null \
    | docker compose --project-directory "$(dirname "$2")" -f - config --hash "$3" 2>/dev/null \
    | awk -v s="$3" '$1 == s { print $2 }' || true
}

# service_waiting_since <epoch> <compose> <service> <hash>: the same question for
# one service in a compose file, where <epoch> is when its container was CREATED
# (not started: a reboot restarts it on its old settings) and <hash> is the
# config-hash label it was created with. Walks main's versions of the file from the newest
# back and stops at the first that still matches the container, so an edit to
# another service in the file does not start this one's clock.
#
# "Matches" is the label, or the hash of the version main had when the container
# was created. The label alone is not enough: caddy's never equals what `config
# --hash` prints for an unchanged file (seen on CT 100, 2026-12-22), so every
# adguard edit would count against it. A version Compose cannot read counts as
# different: better to report a change than to miss one.
service_waiting_since() {
  _since=""
  _base=$(git log --first-parent --format=%ct:%H -- "$2" 2>/dev/null \
    | awk -F: -v s="$1" '$1 <= s { print $2; exit }' || true)
  if [ -n "$_base" ]; then _base=$(service_hash_at "$_base" "$2" "$3"); fi
  for _line in $(git log --first-parent --format=%ct:%H -- "$2" 2>/dev/null || true); do
    _t=${_line%%:*}
    [ "$_t" -gt "$1" ] || break
    _h=$(service_hash_at "${_line#*:}" "$2" "$3")
    if [ -n "$_h" ]; then
      if [ "$_h" = "$4" ] || [ "$_h" = "$_base" ]; then break; fi
    fi
    _since=$_t
  done
  printf '%s' "$_since"
}
