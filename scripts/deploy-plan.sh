#!/usr/bin/env sh
#
# What this pull actually needs, worked out rather than remembered.
#
# Why this exists
# ---------------
# `/deploy` gets the treatment right by reasoning about each changed path: a
# stack whose source is baked into an image needs `--build`, Grafana's
# provisioning needs a restart, the dashboard's icons need a *recreate*, proxy
# needs a human. That reasoning is correct and it is also the fourth
# hand-maintained list of something the repo already knows — the same shape
# check-dashboard.sh, check-probes.sh and check-observability.sh exist to guard.
# Done by hand at the end of a deploy it is done tired, and the failure mode is
# silent: the container keeps serving the old config and everything reports
# healthy.
#
# So derive it. Two modes, because there are two ways to ask the question:
#
#   ./scripts/deploy-plan.sh              what is RUNNING vs what is on disk
#   ./scripts/deploy-plan.sh <rev>        what changed between <rev> and HEAD
#   ./scripts/deploy-plan.sh --machine <rev>   the same plan, one action a line
#
# --machine is what auto-deploy.sh reads. It is the same rules in plan_for, not
# a second copy of them, so the plan a person reads and the plan the box acts on
# cannot drift apart. One line per action, space-separated:
#
#   up <stack>                 docker compose up -d
#   build <stack>              docker compose up -d --build
#   restart <stack> <service>  config read only at startup
#   recreate <stack>           up -d --force-recreate (a new FILENAME must appear)
#   cron                       ./scripts/install-cron.sh
#   manual proxy               needs a person — /deploy "Safety"
#   manual host                scripts/host changed (more than comments) — the
#                              Proxmox host's own copy
#   deletion <file> <id>       provisioning drops an id nothing deletes
#
# Range mode only: an unattended deploy should act on a diff, never on a guess.
#
# Range mode is the one `/deploy` step 2a uses, with the pre-pull revision.
#
# State mode is for the case that actually happens: you pulled, you did not
# capture $BEFORE, and now nothing knows what changed. It asks Docker when each
# container last started and compares that against the mtime of the files that
# stack owns — git rewrites a changed file on pull, so a file newer than the
# container that reads it is a container running old config. That answer does
# not depend on the reflog, on remembering, or on git at all.
#
# For a stack whose source is baked into an image it asks the IMAGE when it was
# built as well, because the container's start time lies there: a compose-file
# change recreates the container on the old image, and it comes up healthy with
# a start time newer than every file while running last week's code.
#
# With no argument and no reachable Docker, it falls back to ORIG_HEAD, which
# `git pull` writes for exactly this purpose.
#
# Two questions, not one
# ----------------------
# A FILE mount is compared by content, through /proc/<pid>/root — what the
# container actually reads. That is definitive, and it is the only way to see a
# mount that went stale on an inode.
#
# A DIRECTORY mount, and an image's build time, are compared by timestamp,
# which is a proxy: it answers "did this start before that changed". Right for
# config read once at boot; silent about content. Those lines are a prompt to
# look, not a finding.
#
# Step 4 of /deploy overlaps this on file mounts, deliberately. Keep running
# both: the first bug in this script was caught by the two disagreeing.
#
# Run by hand from the repo root:
#   ./scripts/deploy-plan.sh
#
set -eu

REPO=$(cd "$(dirname "$0")/.." && pwd)
cd "$REPO"

# Files that never change what a container serves. Kept narrow on purpose: it is
# better to suggest one unnecessary `up -d` than to stay quiet about a real one.
IGNORE='\.(md|example)$|(^|/)\.gitignore$'

say() { printf '%s\n' "$*"; }

MACHINE=0
# human: a line only the person reading the plan sees. act: a line only
# auto-deploy.sh sees. Every rule below emits both, side by side.
human() { [ "$MACHINE" = 1 ] || say "$*"; }
act() { if [ "$MACHINE" = 1 ]; then say "$*"; fi; }

# Did anything under scripts/host change besides comments and blank lines?
# m5 runs its own copy, and only a person can update it, so an edited comment is
# not worth asking for (homelab#519). A new, removed, renamed or re-moded file and
# a changed #! line all count. With no revision to compare (state mode), say yes.
host_changed() {
  [ -n "${BEFORE:-}" ] || return 0
  git diff -U0 "$BEFORE" HEAD -- scripts/host \
    | grep -vE '^(\+\+\+|---) ' \
    | grep -qE '^(old mode|new mode|new file|deleted file|rename |Binary )|^[-+]#!|^[-+][[:space:]]*[^#[:space:]]'
}

# --- the rules, in one place -------------------------------------------------
# Input: a newline-separated list of repo-relative paths. Output: the commands.
# Both modes feed this, so they cannot drift apart.
plan_for() {
  paths=$1
  [ -n "$paths" ] || { human "nothing to do — running containers are current"; return 0; }

  human "--- stacks to bring up ---"
  for s in $(printf '%s\n' "$paths" | sed -n 's#^docker/\([^/]*\)/.*#\1#p' | sort -u); do
    # proxy is the reverse proxy for everything. Never unattended —
    # see /deploy "Safety". Reported at the bottom instead.
    if [ "$s" = "proxy" ]; then continue; fi
    [ -f "docker/$s/docker-compose.yml" ] || continue
    # Source baked into an image is invisible to `up -d`: the service definition
    # is unchanged, so Compose does nothing and the container keeps the old
    # code. mcp-calendar and clipreview both work this way.
    # `verifier/` is docker/gateway's build context (its Dockerfile lives there).
    if printf '%s\n' "$paths" | grep -qE "^docker/$s/(app/|tests/|verifier/|Dockerfile|requirements\.txt)"; then
      human "docker compose -f docker/$s/docker-compose.yml up -d --build"
      act "build $s"
    else
      human "docker compose -f docker/$s/docker-compose.yml up -d"
      act "up $s"
    fi
  done

  human "--- config read only at startup ---"
  quiet=1
  if printf '%s\n' "$paths" | grep -qE '^docker/monitoring/grafana/provisioning/'; then
    human "docker compose -f docker/monitoring/docker-compose.yml restart grafana"
    act "restart monitoring grafana"
    human "    # a directory mount shows the files immediately; Grafana reads them once, at boot"
    quiet=0
  fi
  if printf '%s\n' "$paths" | grep -qE '^scripts/'; then
    human "./scripts/install-cron.sh   # scripts changed; idempotent, never rewrites an existing entry"
    act "cron"
    quiet=0
  fi
  if [ "$quiet" = 1 ]; then human "(none)"; fi

  human "--- needs you, not the runbook ---"
  quiet=1
  if printf '%s\n' "$paths" | grep -qE '^docker/proxy/'; then
    human "docker/proxy changed — Caddy, which fronts every page."
    human "    Run it while someone is watching. See /deploy Safety."
    act "manual proxy"
    quiet=0
  fi
  if printf '%s\n' "$paths" | grep -qE '^scripts/host/' && host_changed; then
    human "scripts/host changed — the Proxmox host runs its own copy, git pull does not reach it."
    human "    On your Mac, not on this server (it can't sign in to the Proxmox host):"
    human "    cd ansible && ansible-playbook site.yml --limit proxmox"
    human "    (or on m5: pct pull 100 /root/homelab/scripts/host/hl-vzdump-hook /usr/local/bin/hl-vzdump-hook)"
    human "    Then the check in docs/runbook-backups.md → SMART metrics."
    act "manual host"
    quiet=0
  fi
  if [ "$quiet" = 1 ]; then human "(nothing)"; fi
  # Explicit: a trailing conditional that happens to be false would otherwise
  # make this function "fail" and take the script down under `set -e`. It did.
  return 0
}

# --- provisioning deletions --------------------------------------------------
# File provisioning UPSERTS. A contact point, receiver or alert rule deleted
# from a file is not deleted from Grafana's database — it lingers, marked
# "Unused", and the UI will not remove a provisioned resource either. That is
# how a removed ntfy receiver kept firing at a host that no longer existed.
# Only answerable in range mode: it is a question about a diff.
check_deletions() {
  before=$1
  for f in $(git diff --name-only "$before" HEAD -- 'docker/monitoring/grafana/provisioning/alerting/*' || true); do
    [ -n "$f" ] || continue
    # Every uid or name the diff took out of this file.
    removed=$(git diff -U0 "$before" HEAD -- "$f" \
      | sed -n 's/^-[[:space:]]*-\{0,1\}[[:space:]]*\(uid\|name\): *\(.*\)/\2/p' | sort -u)
    [ -n "$removed" ] || continue
    for id in $removed; do
      # Still named in the file? Then provisioning still knows about it — which
      # is what a `deleteRules:` / `deleteContactPoints:` entry looks like, and
      # what a uid moved between sections looks like too. Either way, handled.
      if [ -f "$f" ] && grep -qE "(uid|name): *$id *$" "$f"; then continue; fi
      act "deletion $f $id"
      [ "$MACHINE" = 1 ] && continue
      say "$f drops '$id' with nothing left naming it —"
      say "    provisioning UPSERTS, so it lingers in Grafana marked Unused and the UI"
      say "    will not delete a provisioned resource either. It needs an explicit"
      say "    deleteRules:/deleteContactPoints: entry for that uid. (This is how a"
      say "    removed ntfy receiver kept firing at a host that no longer existed.)"
    done
  done
  return 0
}

# --- mode selection ----------------------------------------------------------
if [ "${1:-}" = "--machine" ]; then
  [ $# -eq 2 ] || { say "usage: $0 --machine <rev>" >&2; exit 2; }
  MACHINE=1
  BEFORE=$2
  git rev-parse --verify --quiet "$BEFORE^{commit}" >/dev/null \
    || { say "deploy-plan: $BEFORE is not a commit this repo has" >&2; exit 1; }
  changed=$(git diff --name-only "$BEFORE" HEAD | grep -vE "$IGNORE" || true)
  plan_for "$changed"
  check_deletions "$BEFORE"
  exit 0
fi

if [ $# -gt 0 ]; then
  BEFORE=$1
  git rev-parse --verify --quiet "$BEFORE^{commit}" >/dev/null \
    || { say "deploy-plan: $BEFORE is not a commit this repo has" >&2; exit 1; }
  say "# range mode: $(git rev-parse --short "$BEFORE")..$(git rev-parse --short HEAD)"
  say ""
  changed=$(git diff --name-only "$BEFORE" HEAD | grep -vE "$IGNORE" || true)
  plan_for "$changed"
  say ""
  say "--- provisioning deletions ---"
  out=$(check_deletions "$BEFORE")
  if [ -n "$out" ]; then say "$out"; else say "(none)"; fi
  exit 0
fi

# No revision given. Ask the running system.
if ! docker info >/dev/null 2>&1; then
  say "# docker is not reachable from here, falling back to git" >&2
  if git rev-parse --verify --quiet ORIG_HEAD >/dev/null; then
    # Single-quoted deliberately: backticks inside double quotes are command
    # substitution, and this one would have run `git pull` on the box.
    say '# ORIG_HEAD mode (the revision git pull left behind)' >&2
    exec "$0" ORIG_HEAD
  fi
  say "deploy-plan: no docker and no ORIG_HEAD — pass a revision, e.g. HEAD@{1}" >&2
  exit 1
fi

say "# state mode: each container's start time, and its image's build time, vs the files it serves"
say ""

# Only files git manages can change on a pull. Without this the list is mostly
# __pycache__ and other build litter, which buries the two lines that matter.
TRACKED=$(mktemp)
trap 'rm -f "$TRACKED"' EXIT INT TERM
git ls-files > "$TRACKED"

stale=""
REMAPPED=""   # pinned to an unlinked copy: same bytes today, deaf to the next edit
NO_PROC=""    # containers whose mount namespace could not be read
for c in $(docker ps --format '{{.Names}}'); do
  dir=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$c" 2>/dev/null || true)
  [ -n "$dir" ] || continue
  case "$dir" in "$REPO"/*) ;; *) continue ;; esac   # only stacks this repo owns
  started=$(docker inspect -f '{{.State.StartedAt}}' "$c" 2>/dev/null || true)
  [ -n "$started" ] || continue
  # RFC3339 with nanoseconds; `date -d` handles it, and find wants an epoch.
  epoch=$(date -d "$started" +%s 2>/dev/null || true)
  [ -n "$epoch" ] || continue

  # What this container actually reads from the repo — its own bind mounts,
  # plus the compose file that defines it.
  #
  # NOT the whole stack directory, which is what the first version did and is
  # wrong in the most damaging direction. `docker/monitoring` holds nine
  # containers; cadvisor reads nothing from this repo and has been up for
  # weeks, so it dragged in every file under that directory changed since it
  # started — Grafana's dashboards included, which it has never read. The same
  # arithmetic reported `docker/proxy changed` on a pull that did not touch
  # it, which is a false alarm pointed at what fronts every page. A tool
  # that cries wolf is worse than no tool: see the 2026-09-19
  # entry in docs/setup-log.md for what acting on bad DNS evidence costs.
  #
  # For a file mount, mtime is only a proxy for the question, and a poor one:
  # `repo-sync.sh` pulls at 04:00, so a file's mtime is when the BOX received
  # the commit, not when anything about it changed relative to the container.
  # Three rounds of false positives came out of that — the last one on the
  # Caddyfile, which is the worst possible place to be wrong.
  #
  # So for a file mount, ask the real question instead of a proxy for it:
  # what is this container actually mapped to? `/proc/<pid>/root` resolves
  # through the container's own mount namespace, so it shows the inode the
  # process will read — the unlinked one, if git replaced the file underneath
  # it. That needs no shell in the image (half of these have none) and no
  # `docker cp`, which follows the bind mount back to the host and therefore
  # cannot see this failure at all.
  #
  # Two outcomes, and they are not the same:
  #   different content  the container is serving stale config NOW.
  #   same content, different inode  it is pinned to an unlinked copy, so it
  #                      will never see another edit to that path. Harmless
  #                      today, guaranteed to bite later. Reported, not acted on.
  pid=$(docker inspect -f '{{.State.Pid}}' "$c" 2>/dev/null || true)
  watched=""
  [ -f "$dir/docker-compose.yml" ] && watched="$dir/docker-compose.yml"
  newer=""
  for pair in $(docker inspect \
        -f '{{range .Mounts}}{{if eq .Type "bind"}}{{.Source}}|{{.Destination}}{{"\n"}}{{end}}{{end}}' \
        "$c" 2>/dev/null || true); do
    src=${pair%%|*}
    dest=${pair#*|}
    case "$src" in "$REPO"/*) ;; *) continue ;; esac
    rel=${src#"$REPO"/}

    if [ ! -f "$src" ]; then
      # A directory mount cannot go stale on an inode, and what matters is
      # whether the process has read it since it changed — so mtime is the
      # right question here, not the wrong one.
      watched="$watched
$src"
      continue
    fi

    seen="/proc/$pid/root$dest"
    if [ -n "$pid" ] && [ "$pid" != "0" ] && [ -r "$seen" ]; then
      if ! cmp -s "$src" "$seen"; then
        newer="$newer
$rel"
      elif [ "$(stat -c %i "$src" 2>/dev/null)" != "$(stat -c %i "$seen" 2>/dev/null)" ]; then
        REMAPPED="$REMAPPED
$c $rel"
      fi
    else
      # No /proc (not root, or a stopped container) — fall back to the proxy,
      # and say so rather than reporting a weaker answer as the strong one.
      watched="$watched
$src"
      NO_PROC="$NO_PROC $c"
    fi
  done

  newer="$newer
$(printf '%s\n' "$watched" | grep -v '^$' | while read -r p; do
            find "$p" -type f -newermt "@$epoch" 2>/dev/null || true
          done | sed "s#^$REPO/##" | grep -Fxf "$TRACKED" || true)"

  # The container's start time answers "is this process older than its config",
  # and for a stack whose source is baked into an image that is the wrong
  # question. Adding an env var to the compose file changes the *service
  # definition*, so `up -d` recreates the container — on the old image. It comes
  # up healthy, with a start time newer than everything, running last week's
  # code. That happened on the very deploy this script was written for.
  #
  # So ask the image when it was built, not the container when it started, and
  # only about the files that go INTO an image. Gated on this SERVICE having a
  # `build:` key, not on the stack having a Dockerfile: a pulled image
  # (grafana, loki) carries an upstream build date from months ago, and
  # comparing repo files against that would flag the whole lab forever. The
  # stack-level gate did exactly that to AdGuard (since removed), a pulled image
  # that shared docker/proxy with Caddy's Dockerfile, and called it stale.
  img=""
  built=""
  svc=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "$c" 2>/dev/null || true)
  if [ -f "$dir/Dockerfile" ] && [ -n "$svc" ] && \
     docker compose --project-directory "$dir" -f "$dir/docker-compose.yml" config --format json 2>/dev/null \
       | jq -e --arg s "$svc" '.services[$s].build != null' >/dev/null 2>&1; then
    img=$(docker inspect -f '{{.Image}}' "$c" 2>/dev/null || true)
    built=$(docker image inspect -f '{{.Created}}' "$img" 2>/dev/null || true)
  fi
  if [ -n "$built" ]; then
    bepoch=$(date -d "$built" +%s 2>/dev/null || true)
    if [ -n "$bepoch" ]; then
      newer="$newer
$(find "$dir" -type f -newermt "@$bepoch" 2>/dev/null \
        | sed "s#^$REPO/##" | grep -Fxf "$TRACKED" \
        | grep -E '^docker/[^/]+/(app/|tests/|verifier/|Dockerfile$|requirements\.txt$)' || true)"
    fi
  fi

  newer=$(printf '%s\n' "$newer" | grep -v '^$' || true)
  [ -n "$newer" ] || continue
  stale="$stale
$newer"
done

stale=$(printf '%s\n' "$stale" | grep -v '^$' | grep -vE "$IGNORE" | sort -u || true)
if [ -n "$stale" ]; then
  n=$(printf '%s\n' "$stale" | wc -l)
  say "files the container or image serving them is behind ($n):"
  printf '%s\n' "$stale" | head -15 | sed 's/^/    /'
  if [ "$n" -gt 15 ]; then say "    ... and $((n - 15)) more"; fi
  say ""
fi
plan_for "$stale"

REMAPPED=$(printf '%s\n' "$REMAPPED" | grep -v '^$' | sort -u || true)
if [ -n "$REMAPPED" ]; then
  say ""
  say "--- pinned to an unlinked copy ---"
  printf '%s\n' "$REMAPPED" | sed 's/^/    /'
  say "    Same bytes as the repo today, so nothing is wrong right now — but the"
  say "    mount points at a file git has already replaced, so these containers"
  say "    will never see another edit to that path. Recreate at your convenience"
  say "    (proxy by hand, watching); it is not urgent until that file changes."
fi

NO_PROC=$(printf '%s\n' "$NO_PROC" | tr ' ' '\n' | grep -v '^$' | sort -u | tr '\n' ' ' || true)
if [ -n "$NO_PROC" ]; then
  say ""
  say "--- answered by timestamp, not by content ---"
  say "    Could not read the mount namespace of: $NO_PROC"
  say "    Those are mtime guesses. Run as root for the definitive answer."
fi

say ""
say "File mounts above are compared by content through /proc/<pid>/root, which is"
say "what the container actually reads. Directory mounts and images are still"
say "compared by timestamp, so those lines remain a proxy for the question."
