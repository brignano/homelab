#!/usr/bin/env sh
#
# Daily repo sync + deployment drift report. Run from cron on the Docker LXC:
#
#   0 4 * * * /root/homelab/scripts/repo-sync.sh >> /var/log/repo-sync.log 2>&1
#
# Why this exists
# ---------------
# Two separate gaps, and only fixing one of them makes things worse.
#
# The first is obvious: the working tree falls behind GitHub because pulling is
# a manual step that's easy to forget. `git pull --ff-only` daily bounds that to
# 24 hours.
#
# The second is the one an auto-pull *creates*. Nothing on this box runs from
# the working tree — every service runs from a built image, or read its config
# when its container started. So a silent pull leaves the repo ahead of what is
# actually running, and now `git log` says you're current when you aren't. That
# turns a visible gap into an invisible one. Pulling without reporting would be
# a downgrade, so this does both or neither.
#
# What "stale" means, per container
# ---------------------------------
# The right question differs by how the code got there, so the check does too —
# decided per CONTAINER, by whether the image it runs was built here or pulled:
#
#   built here (caddy, clipreview) ->  compare against the IMAGE's creation
#       time, which is the build time. A restart does not rebuild, so container
#       start time would report fresh while the image is stale — exactly the
#       case worth catching, since a host reboot restarts everything without
#       rebuilding anything.
#
#   pulled upstream (everything else)  ->  compare against the CONTAINER's
#       start time. These read their config from the repo via bind mounts, so
#       replacing the process is what picks a change up — and the image's own
#       creation date is a vendor release date that says nothing about this box.
#
# Per container and not per stack, which is what this originally did: `proxy`
# once mixed the two (caddy built, adguard pinned upstream), and measuring
# adguard by AdGuard's release date pinned the stack permanently stale. See the
# staleness loop.
#
# What it does about a stale stack is `--force-recreate`, on both branches, and
# that flag is load-bearing rather than belt-and-braces: every stack here keeps
# its config in a bind mount, and a change inside a mount is invisible to the
# hash Compose decides recreates by. Without it `up -d` exits 0 having replaced
# nothing. See the note at the staleness loop — the version of this script that
# shipped without the flag reported a heal on every run and performed none.
#
# It is a heuristic, not proof: a stack rebuilt for an unrelated reason reads as
# fresh. It is right about the case that actually happens — you pulled, and
# forgot to restart.
#
# The second axis: is the image itself old
# ----------------------------------------
# Everything above measures the deployment against the REPO, which says nothing
# about whether the repo is asking for a current image. A stack in perfect sync
# with git, running something upstream built a year ago, passes every check
# above. That is how every image in this lab reached 3-23 months old without a
# word being said — see the block above the staleness loop for the full story,
# and docs/design/tsd-dependency-updates.md for the design.
#
# So a second pass reports any running image older than HL_MAX_IMAGE_AGE_DAYS
# (default 90).
#
# Who fixes it, per stack
# -----------------------
# Reporting is the floor, not the whole answer. Where a bad version is cheap,
# this job now also PULLS — see the image-pull section. Where it is not
# (HL_NO_AUTOPULL: proxy, core, monitoring, homeassistant, desktops) the report is all you get, and a
# person decides; `proxy` additionally has Renovate opening PRs for it, see
# renovate.json5. Every automatic pull writes the digest it is replacing to
# HL_DIGEST_LOG first, because a floating tag cannot be rolled back to.
#
# Reports only when there is something to do. Silence means "up to date and
# everything is running current code", the same discipline as heartbeat.sh.
#
# Self-healing, and where it stops
# -------------------------------
# A stale stack is restarted automatically, because the fix was always the same
# command and running it by hand added nothing. CI gates main, and a build
# failure is inherently safe: `up -d --build` builds *before* it recreates, so a
# broken build leaves the old container serving.
#
# The dangerous case is a build that succeeds and then crashes, which is why
# every restart is *verified* rather than fired and forgotten. Restarting
# without checking is not self-healing, it is auto-breaking faster.
#
# HL_NO_AUTOHEAL lists stacks that are only ever reported, never restarted.
# `proxy` is there by default and should stay: it is Caddy, which fronts
# every page. A 4am restart that does not come back takes every service's name
# down until someone notices. CI validating the Caddyfile reduces that risk; it
# cannot know whether Caddy comes back.
#
# `matterbridge` is there too. It builds its own image, so a 4am heal is a
# rebuild with whatever Renovate last bumped, and a Matterbridge release the
# plugin cannot load leaves Alexa unable to reach the house with nobody awake
# to notice. Its pairing lives in a volume a bad start can corrupt, and the
# fix for that is re-pairing by hand. Rebuild it when you are there to check.
#
# Auto-healing is also skipped entirely when the pull failed — a tree in an
# unknown state is not one to deploy from.
#
set -eu

REPO="${HL_REPO:-/root/homelab}"
ENV_FILE="$REPO/docker/monitoring/.env"
# The report goes out as an embed, whose description caps at 4096 characters —
# content would have capped at 2000. Leave room for the code fences.
MAX_CHARS=3800

# shellcheck source=scripts/metrics.sh
. "$(dirname "$0")/metrics.sh"
# shellcheck source=scripts/healthchecks.sh
. "$(dirname "$0")/healthchecks.sh"
# shellcheck source=scripts/deploy-common.sh
. "$(dirname "$0")/deploy-common.sh"

# Stacks never restarted automatically — see "Self-healing" above.
NO_AUTOHEAL="${HL_NO_AUTOHEAL:-proxy matterbridge}"
# Set HL_AUTOHEAL=no for report-only behaviour.
AUTOHEAL="${HL_AUTOHEAL:-yes}"
# Verification after a restart: attempts x delay. Compose needs a few seconds to
# settle, and a container that crashes on boot usually does so within one cycle.
VERIFY_TRIES="${HL_VERIFY_TRIES:-3}"
VERIFY_DELAY="${HL_VERIFY_DELAY:-10}"

# Reclaiming what the pulls and rebuilds below replace — see "Reclaim".
PRUNE="${HL_PRUNE:-yes}"
BUILD_CACHE_KEEP_HOURS="${HL_BUILD_CACHE_KEEP_HOURS:-168}"

# --- this script's own dead man's switch --------------------------------------
#
# heartbeat.sh proves the box is alive. Nothing proved *this* was still running,
# and it only speaks when there is something to say — so a cron entry that was
# never installed looks exactly like a run of quiet, healthy days. It stayed
# that way for three weeks (2026-09-19), while a merged change sat undeployed
# and `git log` on GitHub said everything had shipped.
#
# A job cannot report its own absence, so Healthchecks does it from outside:
# every run pings, and silence past the grace period pages. Same shape as
# heartbeat.sh, one level up — that one watches the box, this one watches the
# thing that watches the box.
# A placeholder counts as unset, and HC_REASON says which it was — the report
# below repeats it, so the fix is named in the channel rather than inferred.
if hc_url HEALTHCHECKS_REPO_SYNC_URL "$ENV_FILE"; then HC_URL=$HC_VALUE; else HC_URL=""; fi

ping_healthchecks() {
  _code=$?
  if [ -n "$HC_URL" ]; then
    # /<exit code>: 0 records a success and anything else a failure, so "ran and
    # failed" stays distinguishable from "never ran".
    #
    # `|| true` because this runs in an EXIT trap and the sync's own verdict is
    # already decided; hc_ping reports a failed ping itself.
    hc_ping "$HC_URL/$_code" repo-sync || true
  else
    hc_unarmed repo-sync
  fi
}
trap ping_healthchecks EXIT

# The deploy lock (deploy-common.sh), shared with auto-deploy.sh and /deploy.
# Waits rather than skipping: this run is daily, and an auto-deploy holds the
# lock for minutes at most (a few `--build`s and a verify per stack). Half an
# hour without it means something is stuck, which is worth a failed run and the
# Healthchecks page that follows.
exec 9>"$DEPLOY_LOCK"
if ! flock -w 1800 9; then
  echo "repo-sync: could not take $DEPLOY_LOCK in 30 minutes — another deploy is stuck" >&2
  exit 1
fi

cd "$REPO" || { echo "repo-sync: $REPO not found" >&2; exit 1; }
# Docker reports bind-mount sources with symlinks resolved; the drift loop
# matches them against both spellings of the repo path.
REPO_REAL=$(pwd -P)

# --- pull ---------------------------------------------------------------------

BEFORE=$(git rev-parse HEAD)
PULL_ERROR=""

CLEARED=""

if ! FETCH_ERR=$(git fetch --quiet origin 2>&1); then
  PULL_ERROR="git fetch failed: $FETCH_ERR"
else
  # A container that owns a bind-mounted config directory writes its own
  # skeletons into it. Homepage does exactly this: on start it drops an empty
  # custom.css and custom.js into docker/dashboard/config/ when they are
  # missing. The day the repo starts tracking such a file, every pull stops —
  # "untracked working tree files would be overwritten" — for every stack at
  # once, over a file that has nothing in it.
  #
  # So for each file an incoming commit ADDS, an untracked *empty* copy in the
  # working tree is cleared out of the way. Deliberately narrow: anything with a
  # byte in it is somebody's work and still stops the pull, to be looked at.
  for f in $(git diff --name-only --diff-filter=A HEAD..@{u} 2>/dev/null || true); do
    [ -e "$f" ] || continue
    if [ -s "$f" ]; then
      continue
    fi
    if git ls-files --error-unmatch -- "$f" >/dev/null 2>&1; then
      continue
    fi
    rm -f "$f"
    CLEARED="$CLEARED
  $f"
  done

  if ! PULL_ERR=$(git pull --ff-only --quiet 2>&1); then
    # --ff-only refuses to merge or rebase, so a diverged tree or a local edit
    # stops here rather than being silently resolved. Reported, not swallowed:
    # a cron job that fails quietly is worse than no cron job.
    PULL_ERROR="git pull --ff-only failed: $PULL_ERR"
  fi
fi

AFTER=$(git rev-parse HEAD)
# Kept as two values rather than one sentence: the count goes in the report's
# headline, the revisions in the same line as a short range, and the count is
# what decides whether the line appears at all.
PULL_COUNT=""
PULL_RANGE=""
if [ "$BEFORE" != "$AFTER" ]; then
  PULL_COUNT=$(git rev-list --count "$BEFORE..$AFTER")
  PULL_RANGE="$(git rev-parse --short "$BEFORE") → $(git rev-parse --short "$AFTER")"
fi

# --- drift --------------------------------------------------------------------

# RFC3339 -> epoch seconds. Empty on anything unparseable, so a weird value
# degrades to "cannot tell" rather than to a bogus verdict.
epoch() {
  [ -n "${1:-}" ] || return 0
  date -d "$1" +%s 2>/dev/null || true
}

human() {
  awk -v s="$1" 'BEGIN {
    if      (s < 3600)  printf "%dm", s / 60
    else if (s < 86400) printf "%dh", s / 3600
    else                printf "%dd", s / 86400
  }'
}

# running_ids, verify_stack, job_only and in_list live in deploy-common.sh,
# shared with auto-deploy.sh so the two cannot disagree about what "deployed"
# means.

# --- image pull ---------------------------------------------------------------
#
# Currency without a human in the loop, for the stacks where a bad version is
# cheap. `docker compose up -d` does not pull — Compose's default pull policy is
# `missing`, so it finds the tag on disk and stops — which is why `:latest` in
# this lab produced the appearance of currency and three to nine months of
# drift. This asks for the new image explicitly.
#
# Which stacks, and why the list is what it is
# --------------------------------------------
# HL_NO_AUTOPULL is the same judgement as HL_NO_AUTOHEAL, applied to versions
# rather than restarts, and it starts wider than the TSD first proposed:
#
#   proxy       Caddy fronts every page and holds every
#               certificate. Already never auto-restarted; it is not going to be
#               auto-upgraded either. Renovate opens PRs for it instead
#               (renovate.json5) and a person runs the rebuild.
#
#   core        Portainer's database migrations are one-way. Once a newer
#               version has opened that volume, the digest you wrote down above
#               will not take you back, so "revert the tag" is not a rollback
#               here. Postgres is in this stack too, and a patch bump means a
#               database restart.
#
#   monitoring  The one the evidence changed. The TSD argued these stacks "fail
#               visibly and recover cheaply" — and this repo already contains
#               the counter-example. Grafana 11 disabled Angular panels and
#               Grafana 12 removed them, which blanked 10 of 11 panels on one
#               dashboard and 32 of 35 on another, for months, on some ordinary
#               restart of a `:latest` image. Nothing errored. A blank dashboard
#               reads like a quiet lab. That is invisible breakage, which is the
#               failure this whole design exists to prevent, so monitoring does
#               not get automatic major versions. Pinning Grafana to a major
#               would let it back in; see the TSD.
#
#   homeassistant
#               Same shape as core. HA migrates its recorder database one way
#               on upgrade and ships breaking changes monthly, so a version you
#               did not choose is one you cannot back out of. Update it by hand
#               after reading the release notes.
#
#   desktops    Added 2026-10-10, after it failed this job on and off for two
#               weeks. The stack holds lscr.io/linuxserver/kali-linux:latest, a
#               multi-GB desktop rebuilt upstream every few days, and pulling its
#               layers trips the registry's per-minute limit ("retry-after: …,
#               allowed: 44000/minute"), so most nights the whole stack's pull
#               failed and Healthchecks went DOWN. That failure was also hiding a
#               second problem: Renovate had bumped Sablier 1.8.1 → 1.18.0, and
#               the first night the pull succeeded would have recreated it
#               unattended, ten minor versions on, against a Caddy plugin pinned
#               separately in docker/proxy/Dockerfile. Kali scaled to zero gains
#               nothing from a nightly multi-GB pull, and Sablier is coupled to
#               proxy, which is never auto-upgraded either. Both are now updated
#               by hand; the report's "older than 90d" section says when.
#
# Everything else — ai, mcp, dashboard, jellyfin, epg — pulls. dashboard, jellyfin and
# mcp are version-pinned (jellyfin by digest), so a pull is a no-op for them until
# the pin moves, which is the point: this is a mechanism, not a gamble. epg floats
# on :master on purpose: its scrapers break when listings sites change, and the
# fixes land there (docker/epg/README.md).
#
# Stacks that build their own image are skipped entirely: there is no upstream
# image to fetch, and `--pull` on their rebuild (below) refreshes the base.
NO_AUTOPULL="${HL_NO_AUTOPULL:-proxy core monitoring homeassistant desktops}"
AUTOPULL="${HL_AUTOPULL:-yes}"

# Rollback insurance. Before anything is replaced, what is running is written
# down as a pullable digest — because a floating tag cannot be rolled back to,
# only forward. Degrades to a no-op on an unwritable path, the same discipline
# metrics.sh uses: failing to record a digest must never fail the sync.
DIGEST_LOG="${HL_DIGEST_LOG:-/var/lib/homelab/image-digests.log}"
# What the last report said was waiting on a person, and when. See "Say what is
# waiting on a person once" below.
STANDING_FILE="${HL_STANDING_FILE:-/var/lib/homelab/repo-sync-standing}"

# What each tag USED BY a running container resolves to right now. Compared
# either side of the pull: the container keeps running the old image until it is
# recreated, so the container's own image ID cannot tell you a new one arrived —
# only the tag's can.
tag_ids() {
  for _c in $(running_ids "$1"); do
    _n=$(docker inspect -f '{{.Config.Image}}' "$_c" 2>/dev/null || true)
    [ -n "$_n" ] || continue
    printf '%s %s\n' "$_n" "$(docker image inspect -f '{{.Id}}' "$_n" 2>/dev/null || true)"
  done | sort -u
}

record_digests() {
  [ -n "$DIGEST_LOG" ] || return 0
  _d=$(dirname "$DIGEST_LOG")
  [ -d "$_d" ] || mkdir -p "$_d" 2>/dev/null || return 0
  _ts=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  for _c in $(running_ids "$1"); do
    _n=$(docker inspect -f '{{.Config.Image}}' "$_c" 2>/dev/null || true)
    [ -n "$_n" ] || continue
    # RepoDigests is what `docker pull` can take back; a locally-built image has
    # none, so its ID is recorded instead and the note says rebuild, not pull.
    _rd=$(docker image inspect \
      -f '{{if .RepoDigests}}{{index .RepoDigests 0}}{{else}}{{.Id}} (local build){{end}}' \
      "$_n" 2>/dev/null || true)
    printf '%s\t%s\t%s\t%s\n' "$_ts" "$2" "$_n" "$_rd" >> "$DIGEST_LOG" 2>/dev/null || true
  done
}

PULLED_NEW=""
PULL_STACK_FAILED=""

for dir in docker/*/; do
  stack=$(basename "$dir")
  compose="${dir}docker-compose.yml"
  [ -f "$compose" ] || continue
  if job_only "$compose"; then continue; fi

  # `if`, not `&&`: under `set -e` an AND-list whose test fails takes the whole
  # script down, and the test failing is the normal case. Same reason the report
  # section below is built the way it is.
  if [ "$AUTOPULL" != "yes" ] || [ -n "$PULL_ERROR" ]; then continue; fi
  if in_list "$stack" "$NO_AUTOPULL"; then continue; fi
  if grep -qE '^[[:space:]]+build:' "$compose"; then continue; fi

  abs=$(cd "$dir" && pwd)
  cids=$(running_ids "$abs")
  [ -n "$cids" ] || continue
  # A stack that joins an external network nobody has created yet cannot be
  # recreated (Compose will not create it), so a pull could only end in a failed
  # `up -d`. Left alone here; the drift check below logs it.
  if [ -n "$(missing_networks "$stack")" ]; then continue; fi

  before=$(tag_ids "$abs")
  record_digests "$abs" "$stack"

  if ! err=$(cd "$REPO" && docker compose -f "$compose" pull -q 2>&1); then
    PULL_STACK_FAILED="$PULL_STACK_FAILED
  $stack — pull failed, still on the old image
    $(printf '%s' "$err" | tail -n 2 | tr '\n' ' ')"
    continue
  fi

  after=$(tag_ids "$abs")
  [ "$before" != "$after" ] || continue

  # Only the tags that actually moved, so the report names images rather than
  # just stacks. Done with a loop rather than `comm <(...)`: process
  # substitution is a bashism and this runs under /bin/sh.
  changed=""
  for _t in $(printf '%s\n' "$after" | awk '{print $1}'); do
    _a=$(printf '%s\n' "$after"  | awk -v t="$_t" '$1 == t { print $2 }')
    _b=$(printf '%s\n' "$before" | awk -v t="$_t" '$1 == t { print $2 }')
    # `if`, not `&&`, for the set -e reason above: a loop whose last iteration
    # ends in a failed test exits the script.
    if [ "$_a" != "$_b" ]; then changed="$changed $_t"; fi
  done
  [ -n "$changed" ] || continue

  want=$(printf '%s\n' "$cids" | wc -l | tr -d ' ')
  if ! err=$(cd "$REPO" && docker compose -f "$compose" up -d 2>&1); then
    PULL_STACK_FAILED="$PULL_STACK_FAILED
  $stack — new image pulled but recreate failed; previous containers likely still up
    $(printf '%s' "$err" | tail -n 2 | tr '\n' ' ')"
    continue
  fi
  if ! why=$(verify_stack "$abs" "$want"); then
    PULL_STACK_FAILED="$PULL_STACK_FAILED
  $stack — updated but did NOT come back: $why
    roll back with the last digests in $DIGEST_LOG"
    continue
  fi
  PULLED_NEW="$PULLED_NEW
  $stack: $changed"
done

HEALED=""
FAILED=""
MANUAL=""
MANUAL_CMDS=""
NOT_RUNNING=""

# --- metrics ------------------------------------------------------------------
#
# Everything below is already computed to build the Discord report; this writes
# it down as well. The distinction is worth stating because it decides what goes
# where: Discord answers "does this need me *now*", and is read once. A time
# series answers "is this still true", "how long has it been true", and "did the
# restart actually fix it" — which is what you want at 9am when the 4am message
# has scrolled away, and what nothing in this lab could answer before.
#
# The drift number in particular is the one that was missing on 2026-09-19. It
# existed in the report the moment the job ran; it just never existed anywhere
# you could look.
#
# Collected during the loop below and written out afterwards, grouped by family
# — the text format needs each family's samples contiguous under its own
# HELP/TYPE, and this loop produces two families at once. See metric_raw().
M_STACK_RUNNING=""
M_STACK_DRIFT=""

# Drift is recorded at every exit from the staleness loop rather than at the
# point of measurement, because the measurement is not the answer yet — a
# verified heal a few lines later resets the clock the number describes.
#
# Publishing it where it was measured is what kept `hl-stack-drift` firing over
# stacks that had already been fixed. The loop measured 52 days, healed the
# stack, said so in the report, and then wrote the 52 days it had just
# invalidated. Textfile metrics persist until their writer runs again and this
# writer is daily, so that dead number stood for another 24 hours — long enough
# to fire a `for: 30m` alert, be read on a phone, and send someone looking for a
# fault that no longer existed. A stale-until-tomorrow gauge next to a nightly
# "healed" line is the metric contradicting the report, and the metric was the
# one that got believed.
#
# record_drift <stack> <basis> <seconds> [stack it is waiting on]
record_drift() {
  _wait=""
  if [ -n "${4:-}" ]; then _wait=",$(metric_kv waiting_on "$4")"; fi
  M_STACK_DRIFT="$M_STACK_DRIFT
homelab_stack_deploy_drift_seconds{$(metric_kv stack "$1"),$(metric_kv basis "$2")$_wait} $3"
}

metrics_open repo_sync

for dir in docker/*/; do
  stack=$(basename "$dir")
  compose="${dir}docker-compose.yml"
  [ -f "$compose" ] || continue
  if job_only "$compose"; then continue; fi

  # Newest commit touching this stack that could actually change what runs.
  #
  # Documentation, tests and .env.example live inside the stack directories but
  # are never deployed — the assistant Dockerfile, for instance, copies only
  # requirements.txt, app/ and guild.yml. Counting them meant a README-only
  # commit reported the stack as stale, which on the first real run flagged two
  # of four stacks for changes that could not possibly affect them. A drift
  # report with a 50% false-positive rate is one you learn to ignore, which is
  # worse than not having it.
  #
  # `:(exclude,glob)` and not plain `:(exclude)`: without glob magic `**` is not
  # expanded and the exclusion silently does nothing.
  #
  # Empty result (a stack whose only commits are docs) -> nothing deployable has
  # ever changed, so there is nothing to be stale against. Skip it.
  commit_ts=$(git log -1 --format=%ct -- "$dir" \
    ":(exclude,glob)${dir}**/*.md" \
    ":(exclude,glob)${dir}tests/**" \
    ":(exclude)${dir}.env.example" 2>/dev/null || true)
  [ -n "$commit_ts" ] || continue

  # Absolute path is what compose stamps on its containers.
  abs=$(cd "$dir" && pwd)
  cids=$(running_ids "$abs")
  if [ -z "$cids" ]; then
    NOT_RUNNING="$NOT_RUNNING $stack"
    M_STACK_RUNNING="$M_STACK_RUNNING
homelab_stack_running{$(metric_kv stack "$stack")} 0"
    continue
  fi
  M_STACK_RUNNING="$M_STACK_RUNNING
homelab_stack_running{$(metric_kv stack "$stack")} 1"

  # A stack that builds its own image must be compared against the image.
  #
  # `--pull always` because `docker build` caches base images exactly the way
  # `up -d` caches service images: `FROM caddy:2-alpine` is served from disk
  # unless told otherwise. On 2026-09-19 caddy-sablier:local was 22 minutes old
  # on a three-month-old Caddy, and this script called it fresh — it measures
  # built stacks by image creation time, so a rebuild resets the clock while the
  # base underneath keeps ageing. Without this the staleness check below is blind
  # in the same place, since rebuilding is what it asks for.
  #
  # `always`, and the argument is not optional: `docker compose build --pull` is
  # a boolean, but `docker compose up --pull` takes always|missing|never. Bare
  # `--pull` on `up` fails with "flag needs an argument" — which this script
  # shipped, and which would have failed every auto-rebuild of `assistant` (the
  # other stack with a `build:` key, and unlike `proxy` not on HL_NO_AUTOHEAL).
  #
  # `--force-recreate` on BOTH, and without it this whole loop was a no-op that
  # reported success. Compose decides whether to replace a container by hashing
  # the SERVICE definition — image, env, ports, the mount's source and target.
  # The bytes *behind* a mount are not in that hash and cannot be. Every stack
  # here keeps its config in a bind mount, so the single most common change is
  # the one Compose is structurally unable to notice:
  #
  #   dashboard   ./config, ./icons, ./assets — image pinned, so nothing in a
  #               deploy ever changes the service definition.
  #   proxy       ./Caddyfile, which the Dockerfile does not COPY. A rebuild
  #               with every layer cached produces the same image id, so
  #               `--build` does not rescue it either.
  #
  # `up -d` then finds nothing to do and exits 0 with the old process still
  # running. `verify_stack` counts containers that never stopped and calls it
  # healed, `StartedAt` never moves, the stack is flagged stale again tomorrow,
  # and `homelab_stack_deploy_drift_seconds` climbs next to a success line. A
  # heal loop that had never once healed anything.
  #
  # That is not merely untidy. Homepage enumerates /app/public only at startup
  # (see docker/dashboard/docker-compose.yml), so "the container was never
  # replaced" is the difference between the dashboard's mark being served and
  # being a 404 — which it silently was, from the day it was drawn until this
  # was found. The same applies to the report-only path: `proxy` is on
  # HL_NO_AUTOHEAL, so the command printed for a human to run has to work too.
  #
  # Recreating when nothing needed it is not a cost worth guarding against:
  # this line is only reached for a stack already measured as stale.
  # The COMMAND is a property of the stack: a compose file with a `build:` key
  # anywhere in it needs `--build --pull always`, whichever service turns out to
  # be the stale one.
  if grep -qE '^[[:space:]]+build:' "$compose"; then
    hint="up -d --build --pull always --force-recreate"
  else
    hint="up -d --force-recreate"
  fi

  # The BASIS is a property of each container, and conflating the two is what
  # made `proxy` permanently stale.
  #
  # `proxy` is a mixed stack: `caddy` is built here from the Dockerfile, and
  # `adguard` (removed 2026-12-22) was a pinned upstream image.
  # Deciding the basis per STACK meant one
  # `build:` key put every container in it on image-creation time — so adguard
  # was measured by when AdGuard's maintainers built v0.107.79. That is a vendor
  # release date. It is not a fact about this lab at all, nothing done on this
  # box can move it, and `oldest` takes the minimum, so it pinned the stack's
  # drift at 32 days through a correct rebuild that reset everything else.
  #
  # An alert nothing can clear is worse than no alert: `proxy` is the one stack
  # whose staleness only a human ever acts on, and this taught that human the
  # line was furniture.
  #
  # So ask what the container's code actually came from:
  #
  #   built here      -> the image's creation time IS the build time, which is
  #                      the number that matters: a restart does not rebuild, and
  #                      a host reboot restarts everything without rebuilding
  #                      anything.
  #   pulled upstream -> its creation time says when a vendor built it and
  #                      nothing about this deploy. What picked up the repo's
  #                      config is the container START, bind mounts being read at
  #                      boot — the same basis a pure-pull stack already uses.
  #
  # Detected by RepoDigests rather than by parsing the compose file for which
  # service owns the `build:` key: a locally built image has never been pulled
  # from or pushed to a registry, so its RepoDigests list is empty. That is a
  # fact Docker already holds about the image the container is actually running,
  # which beats re-deriving it from YAML in `sh`. An image inspect that fails
  # falls back to `start`, the conservative direction — a missed staleness is
  # caught by tomorrow's run, an unclearable alert is forever.
  #
  # 2026-11-06: and the dependency is a property of each container too. This
  # loop used to measure every container against the newest commit anywhere in
  # the stack directory, so a Caddyfile edit counted against `adguard`, which
  # never reads it. adguard's config lives in Docker volumes and its image is
  # pinned; nothing in the repo except its own service definition can make it
  # stale. proxy is on HL_NO_AUTOHEAL, so nothing redeployed it, and
  # `hl-stack-drift` re-posted "proxy is Nh behind" to Discord every 4h from
  # 2026-11-02 over a container that was running exactly what the repo says.
  #
  # So each container is measured against what it actually consumes:
  #
  #   bind mounts     every source inside this stack's directory -> oldest
  #                   non-doc change since the container's START
  #                   (mounts are read at boot).
  #   its service     Compose's own answer: the config-hash label the container
  #                   was created with vs `config --hash` for the file as it is
  #                   now. Different -> the oldest change to THIS service since the
  #                   container was CREATED counts (a restart or a reboot keeps
  #                   the old image and settings, so START would hide it).
  #                   Same -> edits to OTHER services in the file
  #                   are not this container's problem. A hash that cannot be
  #                   computed counts as different, the conservative direction.
  #   its build       built here only: the stack directory minus the compose
  #                   file and the bind-mounted paths (each already handled
  #                   above), against the image's creation time. Excluding the
  #                   mounts matters for caddy: a Caddyfile-only change rebuilds
  #                   with every layer cached, the image's Created never moves,
  #                   and measuring the Caddyfile by it could never clear.
  #
  # The stack reports its worst container and that container's basis.
  #
  # The number is how long the oldest undeployed change has been WAITING: now
  # minus when it landed on main. It used to be the newest commit minus the
  # container's start, which is mostly how long the container had been up. On
  # 2026-12-20 an AdGuard update merged over a container started Nov 12, and
  # `hl-stack-drift` said "904h behind" on day one for a change hours old.
  now=$(date +%s)
  worst=""
  basis=""
  for cid in $cids; do
    img=$(docker inspect -f '{{.Image}}' "$cid" 2>/dev/null || true)
    [ -n "$img" ] || continue
    started=$(epoch "$(docker inspect -f '{{.State.StartedAt}}' "$cid" 2>/dev/null || true)")
    [ -n "$started" ] || continue
    cdrift=0
    cbasis="start"

    # Bind mounts inside the repo. Docker reports absolute host paths; the
    # repo-relative form is what git log takes.
    excl=""
    for src in $(docker inspect -f '{{range .Mounts}}{{if eq .Type "bind"}}{{println .Source}}{{end}}{{end}}' "$cid" 2>/dev/null || true); do
      case "$src" in
        "$REPO_REAL"/*) rel=${src#"$REPO_REAL"/} ;;
        "$REPO"/*)      rel=${src#"$REPO"/} ;;
        *) continue ;;
      esac
      # Only mounts inside this stack's own directory. Another stack's files
      # mounted here (caddy's ../dashboard/assets) are served
      # live as static files, so a commit there leaves nothing to restart; they
      # never counted before this loop either.
      case "$rel/" in "$dir"*) ;; *) continue ;; esac
      excl="$excl :(exclude)$rel"
      # Same doc/test excludes as the stack-level lookup: a README inside a
      # mounted directory is in the container but changes nothing it runs.
      bts=$(waiting_since "$started" "$rel" \
        ":(exclude,glob)$rel/**/*.md" \
        ":(exclude,glob)$rel/**/tests/**")
      if [ -n "$bts" ] && [ $((now - bts)) -gt "$cdrift" ]; then
        cdrift=$((now - bts))
      fi
    done

    # Its own service definition.
    svc=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "$cid" 2>/dev/null || true)
    have=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$cid" 2>/dev/null || true)
    want=""
    if [ -n "$svc" ]; then
      want=$(cd "$REPO" && docker compose -f "$compose" config --hash "$svc" 2>/dev/null | awk -v s="$svc" '$1 == s { print $2 }' || true)
    fi
    if [ -z "$want" ] || [ "$want" != "$have" ]; then
      made=$(epoch "$(docker inspect -f '{{.Created}}' "$cid" 2>/dev/null || true)")
      dts=$(service_waiting_since "${made:-$started}" "$compose" "$svc" "$have")
      if [ -n "$dts" ] && [ $((now - dts)) -gt "$cdrift" ]; then
        cdrift=$((now - dts))
      fi
    fi

    # Built here: the build context, by image creation time. RepoDigests empty
    # means never pulled from a registry, i.e. built on this box.
    if [ "$(docker image inspect -f '{{len .RepoDigests}}' "$img" 2>/dev/null || echo 1)" = "0" ]; then
      created=$(epoch "$(docker image inspect -f '{{.Created}}' "$img" 2>/dev/null || true)")
      # An unreadable build time is "cannot tell", so no verdict from it.
      # shellcheck disable=SC2086 # $excl is a list of pathspecs, split on purpose
      cts=$(waiting_since "${created:-$now}" "$dir" \
        ":(exclude,glob)${dir}**/*.md" \
        ":(exclude,glob)${dir}tests/**" \
        ":(exclude)${dir}.env.example" \
        ":(exclude)$compose" $excl)
      if [ -n "$cts" ] && [ $((now - cts)) -gt "$cdrift" ]; then
        cdrift=$((now - cts))
        cbasis="image"
      fi
    fi

    if [ -z "$worst" ] || [ "$cdrift" -gt "$worst" ]; then worst=$cdrift; basis=$cbasis; fi
  done
  [ -n "$worst" ] || continue

  # Recorded for every stack, including the ones that are in sync — a gauge that
  # only appears when something is wrong cannot be graphed, and "0 for the last
  # 30 days" is the reassurance the panel exists to give.
  if [ "$worst" -le 0 ]; then
    record_drift "$stack" "$basis" 0
    continue
  fi
  drift=$worst
  age=$(human "$drift")
  cmd="docker compose -f $compose $hint"

  # Joins an external network another stack creates, and that stack is not up
  # (docker/tunnel needs gateway_edge from docker/gateway). Restarting it would
  # fail every night and page Healthchecks for something that is a person's
  # call, not a fault: from 2026-11-22 this exited 1 daily for weeks. Same rule
  # as auto-deploy's may_deploy.
  #
  # Checked before the report-only list so the series always carries
  # `waiting_on`, which is what hl-stack-drift leaves out: nobody can deploy
  # this stack yet. The drift dashboard shows it as waiting. Once the
  # network exists the label goes, and the alert is back.
  nets=$(missing_networks "$stack")
  if [ -n "$nets" ]; then
    record_drift "$stack" "$basis" "$drift" "${nets%%_*}"
    # To the log, not the channel: nobody can act on it until the other stack
    # is switched on, and saying so nightly kept this report amber for weeks.
    echo "repo-sync: $stack ($basis, $age) waits for docker/${nets%%_*} (network ${nets% })"
    continue
  fi

  # Report-only: globally disabled, on the never-touch list, or the tree is in
  # an unknown state because the pull failed.
  if [ "$AUTOHEAL" != "yes" ] || in_list "$stack" "$NO_AUTOHEAL" || [ -n "$PULL_ERROR" ]; then
    record_drift "$stack" "$basis" "$drift"
    MANUAL="$MANUAL
  $stack ($basis, $age)"
    MANUAL_CMDS="$MANUAL_CMDS
$cmd"
    continue
  fi

  want=$(printf '%s\n' "$cids" | wc -l | tr -d ' ')
  if ! err=$(cd "$REPO" && $cmd 2>&1); then
    # The build or the pull failed. `up -d --build` builds before recreating, so
    # the previous containers are almost certainly still serving — say so rather
    # than implying the stack is down.
    record_drift "$stack" "$basis" "$drift"
    FAILED="$FAILED
  $stack ($basis, $age) — command failed, previous containers likely still up
    $(printf '%s' "$err" | tail -n 2 | tr '\n' ' ')"
    continue
  fi

  if ! why=$(verify_stack "$abs" "$want"); then
    record_drift "$stack" "$basis" "$drift"
    FAILED="$FAILED
  $stack ($basis, $age) — restarted but did NOT come back: $why
    $cmd"
    continue
  fi
  # Zero, and not a re-measure: `verify_stack` has just confirmed the containers
  # this drift was measured against are gone and their replacements are up, and
  # a container that started moments ago cannot be behind a commit that is
  # already in the tree. Asking Docker again would cost a round-trip per service
  # to arrive at the same 0 the next run computes.
  record_drift "$stack" "$basis" 0
  HEALED="$HEALED
  $stack ($basis, $age)"
done

# --- reclaim ------------------------------------------------------------------
#
# Every pull above and every rebuild above leaves the image it replaced on disk.
# A floating tag that moves does not delete what it moved off — the old layers
# stay, untagged and unreferenced, forever. Nothing in this repo has ever
# removed one.
#
# That was harmless while nothing pulled. Auto-pull landed on 2026-09-19 and
# turned it into a nightly ratchet: four stacks pull, two rebuild with
# `--pull always`, and the superseded copy of each is left behind every time.
# The images involved are not small (the Kali webtop and Ollama are GB-scale),
# and CT 100's rootfs is 400 GB on a thin pool that tops out around 348 GiB and
# cannot auto-extend — so the guest's own free-space number is optimistic about
# the only ceiling that matters. `hl-disk-filling` firing four days out is the
# alert that catches this; reclaiming is what stops it recurring.
#
# `image prune` WITHOUT `-a`, and the distinction is the whole safety argument.
# Bare `prune` removes dangling images only: untagged, and referenced by no
# container, running or stopped. That is exactly the set a `pull` creates and
# nothing else. `-a` would also take any tagged image with no container on it —
# which here means the Kali webtop, since Sablier's entire job is to scale it to
# zero. It would be deleted every night and re-pulled on the next visit, turning
# an on-demand desktop into a multi-GB download.
#
# Build cache is kept for a week rather than dropped: `assistant` and `proxy`
# rebuild here, and a cold cache turns a 20-second rebuild into a full one on
# the nightly run that is meant to be cheap.
#
# Both are best-effort. A prune that fails must not fail the sync — the stacks
# are already deployed by this point, and disk that was not reclaimed tonight is
# a thing the next run and the disk alerts both still catch.
RECLAIMED=""

# `docker prune` ends with "Total reclaimed space: 1.234GB". Empty on anything
# unexpected, which reads as "reclaimed nothing" and says nothing — the right
# failure for a cleanup step that is not allowed to be load-bearing.
reclaimed_from() {
  printf '%s\n' "$1" | awk '
    /Total reclaimed space:/ {
      sub(/^.*Total reclaimed space:[[:space:]]*/, "")
      print; exit
    }'
}

if [ "$PRUNE" = "yes" ]; then
  _img=$(reclaimed_from "$(docker image prune -f 2>/dev/null || true)")
  _bld=$(reclaimed_from "$(docker builder prune -f --filter "until=${BUILD_CACHE_KEEP_HOURS}h" 2>/dev/null || true)")
  # "0B" is the ordinary result on a night with no updates, and a report line
  # saying so every day is how a channel teaches you to stop reading it.
  case "$_img" in ""|0B|0b) _img="" ;; esac
  case "$_bld" in ""|0B|0b) _bld="" ;; esac
  if [ -n "$_img" ]; then
    RECLAIMED="$RECLAIMED
  $_img — image layers the pulls replaced"
  fi
  if [ -n "$_bld" ]; then
    RECLAIMED="$RECLAIMED
  $_bld — build cache older than ${BUILD_CACHE_KEEP_HOURS}h"
  fi
fi

# --- image staleness ----------------------------------------------------------
#
# The second drift axis, and the one the first could never have caught.
#
# Everything above asks "is the running container older than the commit". A
# stack that matches git perfectly, running an image upstream built in January,
# is reported as healthy by every check in this script — correctly, by its own
# definition, and uselessly. On 2026-09-19 every image in this lab was between
# 3 and 23 months old and nothing had ever mentioned it.
#
# The two worst were the two that were PINNED: sablier at 1.8.1 (23 months) and
# homepage at v1.5.0 (12 months). Floating tags drifted because Compose's
# default pull policy is `missing` and nothing here runs `docker compose pull`;
# pinned tags drifted because nothing opened the PRs. Opposite mechanisms, same
# root — no signal existed that would ever have said so. Same failure as the
# cron job that was never installed, and it gets the same fix: make silence the
# alarm.
#
# Age, not availability, deliberately. Asking a registry what is current needs
# network, credentials for some of them, and fails per-registry; creation time
# is already in the local metadata, always answers, and still works on the day
# the internet is what broke. The cost is a false positive on a project that
# genuinely has not shipped in 90 days. The error in the other direction is the
# one that actually happened.
#
# Locally-built images are included rather than exempted: their age IS the build
# time, so a stack nobody has rebuilt in 90 days is exactly what wants saying,
# and `--pull` above makes the rebuild it asks for refresh the base too.
#
# REPORT ONLY, and that is a boundary rather than an unfinished edge. Restarting
# a stale stack is safe — the image is on disk and CI gated the config. Pulling
# a new one is a version change nobody reviewed, landing at 4am on the box the
# house relies on. That decision belongs in a PR.
# See docs/design/tsd-dependency-updates.md.
MAX_IMAGE_AGE_DAYS="${HL_MAX_IMAGE_AGE_DAYS:-90}"
STALE=""
STALE_PINNED=""
M_IMAGE_AGE=""
STALE_CMDS=""
NOW=$(date +%s)

# Would `docker compose pull` actually move this image?
#
# The report used to print a pull command for every stale image and then explain
# underneath that it does nothing for a pinned one. That is the same mismatch as
# the whole-stack pull below, one level down: a copy-paste block whose lines do
# not all do something is one you re-read before trusting, every night, for as
# long as the pin stays old — and `homepage` has been old for a year.
#
# Worse, it points at the wrong fix. A pinned tag moves when the tag changes in
# the compose file, which since renovate.json5 covers `dashboard` and `desktops`
# is a PR someone merges, not a command someone runs. Printing a pull asks the
# reader to do a thing that cannot work instead of waiting for the thing that
# will.
#
# A digest is definitive: it cannot resolve to anything else. Otherwise the test
# is whether the tag is a full three-part version, the convention for a release
# tag nobody republishes — `v1.5.0` and `1.8.1` stay put, while `latest`, `main`
# and a series tag like `16-alpine` all move under you on a pull. Anything else
# falls through to movable, which is the safe direction: the worst case there is
# exactly the command this printed before.
moves_on_pull() {
  case "$1" in
    *@sha256:*) return 1 ;;
  esac
  _ref=${1##*/}
  case "$_ref" in
    *:*) _tag=${_ref#*:} ;;
    # No tag at all is `:latest`.
    *)   return 0 ;;
  esac
  case "$_tag" in
    v[0-9]*.[0-9]*.[0-9]*|[0-9]*.[0-9]*.[0-9]*) return 1 ;;
  esac
  return 0
}

# Is there anything newer upstream than the image this container runs?
#
# Age alone could not tell "nobody updated this" from "upstream has not shipped
# in 90 days", and by November 2026 three of the five warnings were the second
# kind: node-exporter, postgres-exporter and gluetun were all on their newest
# release, re-flagged every night with nothing anyone could do. A warning that
# is right but unactionable every day is how the channel learns to scroll past
# the one that is not.
#
# So an old image is asked about once, and only once it is already old: one
# registry lookup per stale image, none for the rest. The age decision above
# stays local and offline; this only ever REMOVES an entry.
#
#   floating tag   the remote digest of the same tag. Equal to the one we
#                  pulled means a pull would fetch nothing new.
#   pinned tag     the remote digest of its major series tag (`v3` for
#                  v3.41.3, `2` for 2.10.2). Equal means the pin IS the newest
#                  release in its series. A new major is a project, not a
#                  nightly nag, and Renovate opens it as a PR.
#
# Any failure — no buildx, no network, a registry that does not publish series
# tags, a timeout — answers "yes, newer", which keeps the warning. That is the
# direction this check was written to protect: a Renovate that has quietly
# stopped still shows up here, because a newer patch moves the series tag.
upstream_newer() { # image-ref image-id
  # _u_ prefix: sh has no locals, and moves_on_pull writes _ref and _tag.
  _u_ref=$1
  if moves_on_pull "$_u_ref"; then
    _u_check=$_u_ref
  else
    _u_r=${_u_ref%%@*}
    case "${_u_r##*/}" in *:*) ;; *) return 0 ;; esac
    _u_tag=${_u_r##*:}
    _u_check="${_u_r%:*}:${_u_tag%%.*}"
  fi
  _u_remote=$(timeout 30 docker buildx imagetools inspect \
    --format '{{json .Manifest.Digest}}' "$_u_check" 2>/dev/null | tr -d '"' || true)
  case "$_u_remote" in sha256:*) ;; *) return 0 ;; esac
  # Pinned by digest in the compose file: the ref itself carries it.
  case "$_u_ref" in *"@$_u_remote") return 1 ;; esac
  _u_have=$(docker image inspect -f '{{range .RepoDigests}}{{.}} {{end}}' "$2" 2>/dev/null || true)
  case " $_u_have " in *"@$_u_remote "*) return 1 ;; esac
  return 0
}

for dir in docker/*/; do
  stack=$(basename "$dir")
  compose="${dir}docker-compose.yml"
  [ -f "$compose" ] || continue
  if job_only "$compose"; then continue; fi

  abs=$(cd "$dir" && pwd)
  cids=$(running_ids "$abs")
  # Nothing running is already reported by the drift loop as NOT_RUNNING; a
  # stopped stack has no image age worth acting on.
  [ -n "$cids" ] || continue

  # Report per distinct image, not per container: one line per thing to update.
  seen=""
  # Split by what would actually fix the entry: `hits` is what a pull moves and
  # gets a command, `phits` is what needs the tag changed in the compose file and
  # gets none. A stack can have both — `proxy` builds caddy and pins adguard.
  hits=""
  phits=""
  # The compose SERVICES behind the movable images, which is what the command
  # needs — collected per container rather than per image, because two services
  # can run the same image and updating only the first leaves the other behind.
  stale_svcs=""
  for cid in $cids; do
    name=$(docker inspect -f '{{.Config.Image}}' "$cid" 2>/dev/null || true)
    [ -n "$name" ] || continue

    # The image the container is ACTUALLY running, by ID. Going via the tag
    # would read whatever that tag points at now, which for `:latest` is a
    # different image the moment anything pulls.
    img=$(docker inspect -f '{{.Image}}' "$cid" 2>/dev/null || true)
    [ -n "$img" ] || continue
    ts=$(epoch "$(docker image inspect -f '{{.Created}}' "$img" 2>/dev/null || true)")
    [ -n "$ts" ] || continue
    age_days=$(( (NOW - ts) / 86400 ))
    # Old and already the newest upstream counts as not stale: there is nothing
    # to pull or bump. The age gauge below still records it.
    stale=0
    if [ "$age_days" -ge "$MAX_IMAGE_AGE_DAYS" ] && upstream_newer "$name" "$img"; then
      stale=1
    fi

    # POSIX-safe dedupe — no arrays, and the spaces make it a whole-word match.
    case " $seen " in
      *" $name "*) ;;
      *)
        seen="$seen $name"
        # Emitted for every image, not just the stale ones: a gauge that appears
        # only when something is wrong cannot be graphed, and the flat line is
        # the reassurance. Same reasoning as the deploy-drift gauge above.
        M_IMAGE_AGE="$M_IMAGE_AGE
homelab_image_age_seconds{$(metric_kv stack "$stack"),$(metric_kv image "$name")} $((NOW - ts))"
        if [ "$stale" = 1 ]; then
          if moves_on_pull "$name"; then
            hits="$hits
    $name ($(human $((NOW - ts))))"
          else
            phits="$phits
    $name ($(human $((NOW - ts))))"
          fi
        fi
        ;;
    esac

    [ "$stale" = 1 ] || continue
    # A pinned image contributes no service: the command below is a pull, and a
    # pull is not what moves it.
    moves_on_pull "$name" || continue
    svc=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' \
      "$cid" 2>/dev/null || true)
    [ -n "$svc" ] || continue
    case " $stale_svcs " in *" $svc "*) continue ;; esac
    stale_svcs="$stale_svcs $svc"
  done

  if [ -n "$phits" ]; then
    STALE_PINNED="$STALE_PINNED
  $stack:$phits"
  fi

  if [ -n "$hits" ]; then
    # Scoped to the services actually named above, never the whole stack.
    #
    # `monitoring` is the case that forced this. The finding there is cadvisor
    # and blackbox-exporter, but a bare `docker compose pull` on that stack takes
    # grafana and prometheus with it — both on `:latest`, and both on
    # HL_NO_AUTOPULL precisely because an unreviewed Grafana major once blanked
    # 10 of 11 panels on one dashboard and 32 of 35 on another for months. So
    # the report printed, under "review before running", the exact command the
    # rest of this script exists to stop running unattended.
    #
    # A command that does more than the finding it is printed under cannot be
    # pasted without re-deriving its blast radius, which is the work the report
    # was supposed to have done. Naming the services keeps the two in step: what
    # it says is stale is what the command updates.
    #
    # Falls back to the whole stack when no service label came back — containers
    # this script did not see Compose create. `running_ids` filters on
    # `com.docker.compose.project.working_dir`, so that should be unreachable;
    # it degrades to the previous behaviour rather than emitting a command with
    # no services on the end of it, which would mean something different.
    if grep -qE '^[[:space:]]+build:' "$compose"; then
      stale_cmd="docker compose -f $compose up -d --build --pull always$stale_svcs"
    else
      stale_cmd="docker compose -f $compose pull$stale_svcs && docker compose -f $compose up -d$stale_svcs"
    fi
    STALE="$STALE
  $stack:$hits"
    STALE_CMDS="$STALE_CMDS
$stale_cmd"
  fi
done

# --- stack metrics ------------------------------------------------------------
metric_help homelab_stack_running gauge \
  "1 if any container is running for a stack declared in docker/"
metric_raw "$M_STACK_RUNNING"
metric_help homelab_stack_deploy_drift_seconds gauge \
  "Seconds the oldest change not yet running has been waiting on main, 0 if none"
metric_raw "$M_STACK_DRIFT"
metric_help homelab_image_age_seconds gauge \
  "Age in seconds of the image a running container was created from"
metric_raw "$M_IMAGE_AGE"

# --- config drift -------------------------------------------------------------
#
# The six-day bug, as a metric. `prometheus.yml`, the Caddyfile and friends are
# bind-mounted as single FILES, and Docker resolves a file mount to an inode
# when the container is created. git replaces files rather than editing them, so
# a pull gives the path a new inode and leaves the container reading the old,
# now-unlinked copy — indefinitely, while `git pull` says "Already up to date",
# `/-/reload` returns 200 and the repo looks correct. It cost three sessions of
# re-diagnosing an alert that had already been fixed.
#
# probe-status.sh answers this on demand, on the box, for Prometheus. This
# answers it for every container in the lab, every night, without being asked.
#
# Compared by copying the container's copy out with `docker cp` rather than by
# checksumming inside it: half these images have no shell, let alone md5sum, and
# a check that silently skips the containers it cannot run a binary in is the
# kind of check that reports all-clear forever.
#
# Directory mounts are deliberately not checked — they do not have this problem,
# which is exactly why the README recommends them for new config.
metric_help homelab_config_drift gauge \
  "1 if a container's bind-mounted config file differs from the repo's copy"
_cfg_tmp=$(mktemp)
for _c in $(docker ps --format '{{.Names}}' 2>/dev/null || true); do
  docker inspect \
    -f '{{range .Mounts}}{{if eq .Type "bind"}}{{.Source}}|{{.Destination}}{{"\n"}}{{end}}{{end}}' \
    "$_c" 2>/dev/null \
  | while IFS='|' read -r _src _dest; do
      [ -n "${_src:-}" ] && [ -n "${_dest:-}" ] || continue
      # Only files this repo owns. A container's own data volume bind is not
      # drift, it is storage.
      case "$_src" in "$REPO"/*) ;; *) continue ;; esac
      [ -f "$_src" ] || continue
      docker cp "$_c:$_dest" "$_cfg_tmp" >/dev/null 2>&1 || continue
      if cmp -s "$_cfg_tmp" "$_src"; then _drift=0; else _drift=1; fi
      metric homelab_config_drift "$_drift" \
        "$(metric_kv container "$_c")" \
        "$(metric_kv path "${_src#"$REPO"/}")"
    done
done
rm -f "$_cfg_tmp"

# --- run metrics --------------------------------------------------------------
metric_help homelab_repo_sync_timestamp_seconds gauge \
  "Unix time of the last repo-sync run"
metric homelab_repo_sync_timestamp_seconds "$(date +%s)"

metric_help homelab_repo_sync_success gauge \
  "1 if the last repo-sync pulled cleanly and every restart it attempted came back"
if [ -n "$PULL_ERROR" ] || [ -n "$FAILED" ] || [ -n "$PULL_STACK_FAILED" ]; then
  metric homelab_repo_sync_success 0
else
  metric homelab_repo_sync_success 1
fi

# Non-zero here means the box is knowingly behind GitHub — the pull failed, or
# was never attempted. After a healthy run it is 0, which is the point: the
# three-week gap would have shown as a line climbing off the top of a panel.
metric_help homelab_repo_commits_behind gauge \
  "Commits the working tree is behind its upstream branch"
metric homelab_repo_commits_behind "$(git rev-list --count HEAD..@{u} 2>/dev/null || echo 0)"
metrics_close

# --- report -------------------------------------------------------------------

# The lists above are built two-space-indented, one entry per line, with
# four-space continuation lines for the "and here is why" detail. They used to
# be printed inside code fences, which preserved that shape and cost a lot to
# read: a fence is monospace, does not wrap, and on a phone turns a list of
# three stack names into a horizontally scrolling grey slab. Bullets wrap.
#
# Discord collapses leading whitespace in ordinary text, so the continuation
# lines get a mark rather than an indent.
as_bullets() {
  printf '%s' "${1:-}" \
    | sed -e '/^[[:space:]]*$/d' -e 's/^    \(.*\)$/↳ \1/' -e 's/^  \(.*\)$/• \1/'
}

# `grep -c` would do this, but it exits 1 when it counts nothing, and under
# `set -e` that takes the script down on the ordinary case.
count_entries() {
  printf '%s' "${1:-}" | awk '/^  [^ ]/ { n++ } END { print n + 0 }'
}

# The nested lines under those — the images themselves, four spaces in. The
# stale-image sections group by stack, so counting entries there counts STACKS,
# and "3 stale images" was printed over a list of four.
count_images() {
  printf '%s' "${1:-}" | awk '/^    [^ ]/ { n++ } END { print n + 0 }'
}

# "1 stack needs you" / "3 stacks need you". Worth the six lines: "1 stack(s)"
# is how a report tells you it was written by a machine that did not care.
plural() { # count singular plural
  if [ "$1" = 1 ]; then printf '%s %s' "$1" "$2"; else printf '%s %s' "$1" "$3"; fi
}

# Sections are joined with blank lines, so the first one arrives with a leading
# gap and the last may leave a trailing one. Discord renders both.
trim_blank_lines() {
  printf '%s' "${1:-}" | awk '
    { line[NR] = $0 }
    END {
      first = 1; while (first <= NR && line[first] ~ /^[[:space:]]*$/) first++
      last = NR;  while (last >= first && line[last] ~ /^[[:space:]]*$/) last--
      for (i = first; i <= last; i++) print line[i]
    }'
}

# Say what is waiting on a person once, not every night. Old images and a stack
# that needs a hand keep until tomorrow, and repeating them nightly kept 35
# reports in a row amber (#512). They are posted again when the list changes,
# and once a week as a reminder. Until then they are in this log and on the
# dashboards, and hl-stack-drift still speaks for a merged change after 48h.
STANDING_KEY=""
if [ -n "$MANUAL$STALE$STALE_PINNED" ]; then
  STANDING_KEY=$(standing_key "$MANUAL
$STALE
$STALE_PINNED")
  if standing_unchanged "$STANDING_FILE" "$STANDING_KEY" "$(date +%s)"; then
    echo "repo-sync: still waiting, already reported:$MANUAL$STALE$STALE_PINNED"
    MANUAL=""; MANUAL_CMDS=""; STALE=""; STALE_CMDS=""; STALE_PINNED=""
  fi
else
  # Nothing waits any more. Forget the list, or the same stack falling behind
  # again this week would count as already reported.
  standing_clear "$STANDING_FILE"
fi

# The headline: what this run did, in one line, before any detail. Written as
# facts joined by `·` rather than a sentence, because it is read at a glance in
# a channel list.
SUMMARY=""
add_summary() {
  if [ -n "$SUMMARY" ]; then SUMMARY="$SUMMARY · $1"; else SUMMARY="$1"; fi
}

if [ -n "$PULL_ERROR" ]; then
  add_summary "pull failed"
elif [ -n "$PULL_COUNT" ]; then
  add_summary "pulled $(plural "$PULL_COUNT" commit commits) \`$PULL_RANGE\`"
fi
if [ -n "$CLEARED" ]; then
  add_summary "cleared $(plural "$(count_entries "$CLEARED")" "empty file" "empty files")"
fi
if [ -n "$PULLED_NEW" ]; then
  add_summary "$(plural "$(count_entries "$PULLED_NEW")" "image update" "image updates")"
fi
if [ -n "$HEALED" ]; then
  add_summary "restarted $(plural "$(count_entries "$HEALED")" stack stacks)"
fi
if [ -n "$FAILED" ]; then
  add_summary "$(plural "$(count_entries "$FAILED")" "restart failed" "restarts failed")"
fi
if [ -n "$PULL_STACK_FAILED" ]; then
  add_summary "$(plural "$(count_entries "$PULL_STACK_FAILED")" "update failed" "updates failed")"
fi
if [ -n "$MANUAL" ]; then
  add_summary "$(plural "$(count_entries "$MANUAL")" "stack needs you" "stacks need you")"
fi
if [ -n "$RECLAIMED" ]; then
  add_summary "reclaimed disk"
fi
if [ -n "$STALE" ]; then
  add_summary "$(plural "$(count_images "$STALE")" "stale image" "stale images")"
fi
if [ -n "$STALE_PINNED" ]; then
  add_summary "$(plural "$(count_images "$STALE_PINNED")" "pin waiting" "pins waiting")"
fi
# The one run that says something without having done anything: the dead man's
# switch nag, which is a standing condition rather than tonight's news.
if [ -z "$SUMMARY" ]; then SUMMARY="nothing to deploy"; fi

# Built with `if` rather than `[ x ] && MSG=...`: under `set -e` an AND-list
# whose test fails takes the whole script down with it, and the test failing is
# the *normal* case here.
#
# One section per outcome, and the commands you still have to run collected into
# a single block at the end rather than repeated after every line — they are all
# the same shape, and a block is one paste instead of three. Fences are kept for
# exactly two things now: raw error output, and commands meant to be copied.
MSG=""
if [ -n "$PULL_ERROR" ]; then
  MSG="$MSG

**Pull failed** — nothing was restarted
\`\`\`
$PULL_ERROR
\`\`\`"
fi
if [ -n "$CLEARED" ]; then
  MSG="$MSG

**Cleared empty files a container had written**, so the pull could apply
$(as_bullets "$CLEARED")"
fi
if [ -n "$PULL_STACK_FAILED" ]; then
  MSG="$MSG

**Image update failed**
$(as_bullets "$PULL_STACK_FAILED")"
fi
if [ -n "$FAILED" ]; then
  MSG="$MSG

**Restart failed — still on old code**
$(as_bullets "$FAILED")"
fi
if [ -n "$PULLED_NEW" ]; then
  # Always reported, never silent: an automatic version change is the one thing
  # here that happened without anyone asking for it, so the channel is also the
  # record of what changed underneath you overnight.
  MSG="$MSG

**Updated to new upstream images**
$(as_bullets "$PULLED_NEW")
*previous digests: \`$DIGEST_LOG\`*"
fi
if [ -n "$HEALED" ]; then
  MSG="$MSG

**Restarted, now running current code**
$(as_bullets "$HEALED")"
fi
if [ -n "$RECLAIMED" ]; then
  # Only ever present when something was actually freed, so this is not a daily
  # line. It will occasionally be the *only* line — the build cache ages past
  # the cutoff on its own schedule, unrelated to whether anything deployed —
  # and that is fine: the channel doubles as the record of what the box did.
  MSG="$MSG

**Reclaimed disk**
$(as_bullets "$RECLAIMED")"
fi
if [ -n "$MANUAL" ]; then
  MSG="$MSG

**Needs you**
$(as_bullets "$MANUAL")
\`\`\`bash
cd $REPO$MANUAL_CMDS
\`\`\`"
fi
# Last on purpose. MAX_CHARS truncates the tail, and this is the only section
# that is slow-burn rather than about today — a 90-day-old image keeps until
# tomorrow, a failed restart does not.
if [ -n "$STALE" ]; then
  MSG="$MSG

**Images older than ${MAX_IMAGE_AGE_DAYS}d, with a newer one upstream**
$(as_bullets "$STALE")
*review before running — this pulls versions nobody has looked at*
\`\`\`bash
cd $REPO$STALE_CMDS
\`\`\`"
fi
# Separate, and with no command, because a pull cannot move these and printing
# one anyway is what made the block above something you had to read twice.
if [ -n "$STALE_PINNED" ]; then
  MSG="$MSG

**Pinned and old — waiting on a tag bump, not on you**
$(as_bullets "$STALE_PINNED")
Pinning is what let these get old, and a pull does not move them: the tag has to
change in the compose file. Renovate opens those as PRs for the stacks
renovate.json5 covers — merge one, deploy it, and the entry goes. A stack
Renovate does not cover needs the bump by hand."
fi
if [ -z "$HC_URL" ]; then
  # Reported every run, deliberately: an unconfigured dead man's switch is
  # exactly the silence this section exists to break, and it stops the moment
  # the variable is set. Last and quiet, because it is a standing condition
  # rather than something that happened tonight.
  MSG="$MSG

*No dead man's switch on this sync — $HC_REASON. Nothing notices when it stops running.*"
fi

# Nothing worth saying. Silence now means "nothing changed and nothing needs
# you" — a successful restart IS a change and is always reported, so the channel
# doubles as a deployment log.
if [ -z "$MSG" ]; then
  if [ -n "$NOT_RUNNING" ]; then
    echo "repo-sync: ok (stacks not running:$NOT_RUNNING)"
  else
    echo "repo-sync: ok"
  fi
  exit 0
fi

# Status decides the colour and the leading glyph. Three states, in the order
# they matter: something broke, something wants a person, nothing did either but
# the run still changed the box.
#
# Colours are the design system's semantic tokens, dark-surface step, since a
# Discord embed is read on a dark card by default — see
# docker/dashboard/assets/design-tokens.css.
if [ -n "$PULL_ERROR" ] || [ -n "$FAILED" ] || [ -n "$PULL_STACK_FAILED" ]; then
  STATUS_GLYPH="❌"; COLOR=14711391  # --danger  #e07a5f
elif [ -n "$MANUAL" ] || [ -n "$STALE" ] || [ -z "$HC_URL" ]; then
  STATUS_GLYPH="⚠️"; COLOR=14722127  # --attention #e0a44f
else
  STATUS_GLYPH="✅"; COLOR=7323541   # --success #6fbf95
fi
TITLE="$STATUS_GLYPH Repo sync · $(hostname)"

# Headline first, then the sections. MSG already starts with a blank line, so
# the two join with the gap the layout wants.
MSG=$(trim_blank_lines "$SUMMARY$MSG")
MSG=$(printf '%s' "$MSG" | cut -c1-"$MAX_CHARS")
echo "$TITLE"
echo "$MSG"

[ -f "$ENV_FILE" ] || { echo "repo-sync: $ENV_FILE not found — cannot report" >&2; exit 1; }
# #alerts or #deploys by colour (deploy-common.sh); never sources the .env.
WEBHOOK=$(discord_webhook "$COLOR")
[ -n "$WEBHOOK" ] || { echo "repo-sync: DISCORD_ALERT_WEBHOOK unset in $ENV_FILE" >&2; exit 1; }

# json_escape and json_escape_line: deploy-common.sh.

# An embed rather than plain content, for one reason: Discord renders a
# message's content ABOVE its embeds, so anything sent as content arrives before
# its own heading. Inside an embed the title comes first, which is the order
# this report is read in — what happened, then what it was.
#
# It also buys a 4096-character description where content caps at 2000, which is
# why MAX_CHARS could go up, and a colour bar that says which of the three
# states this run was without reading a word.
curl -fsS -m 20 --retry 3 --retry-delay 5 \
  -H 'Content-Type: application/json' \
  -d "{\"embeds\":[{\"title\":\"$(json_escape_line "$TITLE")\",\"description\":\"$(json_escape "$MSG")\",\"color\":$COLOR}]}" \
  "$WEBHOOK" >/dev/null

# Only after it was delivered, so a failed post is said again tomorrow. With the
# standing items held back above there is nothing new to remember.
if [ -n "$MANUAL$STALE$STALE_PINNED" ]; then
  standing_save "$STANDING_FILE" "$STANDING_KEY" "$(date +%s)"
fi

# Exit non-zero if anything actually went wrong, so cron surfaces it even when
# Discord is unreachable. A stack merely *needing* a human is not an error, and
# neither is an image merely being old — but an image update that left a stack
# down is exactly as wrong as a failed restart, so it counts here too.
[ -z "$PULL_ERROR" ] && [ -z "$FAILED" ] && [ -z "$PULL_STACK_FAILED" ]
