#!/usr/bin/env bash
#
# Mirror iCloud Photos onto the media drive with icloudpd (docker/photos/).
# Run from cron on the Docker LXC, nightly:
#
#   0 1 * * * /root/homelab/scripts/photos-sync.sh >> /var/log/photos-sync.log 2>&1
#
# And by hand, for the sign-in Apple asks for every couple of months:
#
#   ./scripts/photos-sync.sh --auth     # asks for the Apple ID password and 2FA code
#   ./scripts/photos-sync.sh            # then sync now, which also clears the alert
#
# Design: docs/design/tsd-photo-library.md. Setup: docker/photos/README.md.
#
# Download only, and that is the point
# ------------------------------------
# The mirror is what protects the library from a deletion nobody meant, so a
# photo deleted in iCloud stays here. icloudpd's --auto-delete,
# --delete-after-download and --keep-icloud-recent-days are never passed: the
# first deletes local files, the other two delete from iCloud. Anything that
# removes a photo from iCloud is a separate, reviewed step, never this job.
#
# Why it watches its own download
# -------------------------------
# The first sync is about 1.5 TB, and some Xfinity plans cap at about 1.2 TB a
# month. icloudpd has no byte limit of its own, so this script counts what the
# container has received (its eth0 rx_bytes, which is what the ISP counts too)
# and stops it at PHOTOS_MONTHLY_BUDGET_GB for the calendar month, or at
# PHOTOS_STOP_HOUR, whichever comes first. A stop is not a failure. icloudpd
# skips what is already on disk and resumes a half-written .part file, so the
# next night carries on where this one stopped. Once a month's budget is spent,
# runs fetch only the last 7 days (new photos stay backed up; the backfill
# waits for the 1st). The count is sampled every 30 seconds, so a run can
# overshoot by one interval's traffic; the default budget leaves room for that.
#
# Not configured = not running, and not paging
# --------------------------------------------
# Until docker/photos/.env sets ICLOUD_USERNAME this exits 0 and reports
# homelab_photos_configured 0, as offsite-backup.sh does before restic.env.
# Once it is set the job is real: the media drive must be mounted, the sign-in
# must be valid. A failed sign-in alerts as hl-photos-signin-needed; any other
# failure alerts as hl-photos-sync-failed after 3 nights in a row (#500).
#
set -uo pipefail

REPO="${HL_REPO:-$(cd "$(dirname "$0")/.." && pwd)}"
ENV_FILE="$REPO/docker/monitoring/.env"
STACK_DIR="$REPO/docker/photos"
COMPOSE="$STACK_DIR/docker-compose.yml"
PHOTOS_ENV="$STACK_DIR/.env"
# The bind-mount source in docker/photos/docker-compose.yml; keep them equal.
LIBRARY="${HL_PHOTOS_DIR:-/media/photos/icloud}"
# The Hidden album goes to its own folder, never into $LIBRARY: Jellyfin's
# "Photo Archive" library reads the mirror, and a photo hidden on purpose must
# not turn up there. The folder is created by hand once (README.md).
HIDDEN_LIBRARY="${HL_PHOTOS_HIDDEN_DIR:-/media/photos/icloud-hidden}"
STATE_DIR="${HL_PHOTOS_STATE_DIR:-/var/lib/homelab/photos}"
NAME="${HL_PHOTOS_CONTAINER:-photos-icloudpd}"
POLL_SECONDS="${HL_PHOTOS_POLL_SECONDS:-30}"

# shellcheck source=scripts/metrics.sh
. "$(dirname "$0")/metrics.sh"
# shellcheck source=scripts/healthchecks.sh
. "$(dirname "$0")/healthchecks.sh"

# env_get <VAR>: the last value of VAR in docker/photos/.env, quotes stripped.
# Read rather than sourced, so a stray line in .env cannot run as code here.
env_get() {
  [ -f "$PHOTOS_ENV" ] || return 0
  sed -n "s/^$1=//p" "$PHOTOS_ENV" | tail -n1 \
    | sed -e 's/[[:space:]]*$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}

USERNAME=$(env_get ICLOUD_USERNAME)
BUDGET_GB=$(env_get PHOTOS_MONTHLY_BUDGET_GB)
STOP_HOUR=$(env_get PHOTOS_STOP_HOUR)
case "$BUDGET_GB" in ''|*[!0-9]*) BUDGET_GB=500 ;; esac
case "$STOP_HOUR" in ''|*[!0-9]*) STOP_HOUR=7 ;; esac
[ "$STOP_HOUR" -le 23 ] || STOP_HOUR=7
BUDGET_BYTES=$((BUDGET_GB * 1000000000))

# The icloudpd arguments, the one copy of them. Positional parameters rather
# than an array: CI checks every script with `sh -n` (dash).
#
#   --folder-structure {:%Y/%m}   a folder per month, useful without any app
#   --file-match-policy name-id7  every file carries its iCloud asset id, so
#                                 two photos never share a name and a file can
#                                 be traced back to the asset it came from.
#                                 Changing this later re-downloads everything.
#   (no --xmp-sidecar)            icloudpd crashed with zlib.error while
#                                 writing one asset's sidecar (IMG_6191, 2026-12)
#                                 and failed every night after. Files keep date
#                                 and GPS; favourites, titles and keywords are
#                                 not saved next to new photos. Sidecars already
#                                 on disk stay. tools/photos/metadata-export.py
#                                 saves that context from Photos instead.
#   --password-provider keyring   the Apple ID password, saved by --auth in a
#                                 file on the session volume. Apple's session
#                                 token lasts hours, not months: icloudpd signs
#                                 in again with the password on most runs, and
#                                 the trust token (~2 months) is what spares
#                                 the 2FA code. With the console provider
#                                 instead, the first test run after --auth
#                                 (2026-10-30) got "Authentication required
#                                 (421)" and sat at a password prompt. Only
#                                 --auth adds console, so a night never waits.
PW_PROVIDERS='--password-provider
keyring'
set_args() {
  # Global options first, then the user and its options: icloudpd's usage is
  # `icloudpd [GLOBAL] [COMMON] [--username <user> [COMMON]]`.
  set -- icloudpd \
    --log-level info \
    --no-progress-bar \
    $PW_PROVIDERS \
    --mfa-provider console \
    --username "$USERNAME" \
    --directory "${PASS_DIR:-/data}" \
    --cookie-directory /config \
    --folder-structure '{:%Y/%m}' \
    --file-match-policy name-id7
  # The second pass sets PASS_ALBUM=Hidden (see the end of this script).
  if [ -n "${PASS_ALBUM:-}" ]; then set -- "$@" --album "$PASS_ALBUM"; fi
  for _a in "$@"; do printf '%s\n' "$_a"; done
}

AUTH_HINT="on CT 100, run cd /root/homelab && ./scripts/photos-sync.sh --auth"

# What icloudpd prints when Apple refused the sign-in. Matched in the log as
# well as judged by the exit code, because icloudpd 1.32.3 exits 0 after a
# rejected password (2026-10-30: "Invalid email/password combination", 401,
# and photos-sync.sh --auth then said "signed in").
# Not "Authentication required": icloudpd logs that (as ERROR, code 421) on
# almost every run, when Apple has dropped the short-lived session, and then
# signs in again with the saved password. Matching it made a good --auth
# report "NOT signed in" (2026-10-30).
# A failed nightly run that matches one of these (and isn't a crash) means
# Apple wants the 2FA sign-in again. Specific phrases only: the old catch-all
# "authenticat|password|mfa" also matched tracebacks and file names, and made
# 10 of 13 failed nights (Oct 31-Dec 20) read as "sign in again" (#500).
# Not "Authentication required" on its own: that 421 shows up on most runs
# and icloudpd recovers with the saved password (see AUTH_FAIL_RE).
AUTH_NEEDED_RE='None of providers|Password was not saved|Invalid email/password|PyiCloudFailedLoginException|PyiCloudFailedMFAException|-20101|EOF when reading|temporary refusing|two-factor|two-step|security code|no password was provided'
AUTH_FAIL_RE='None of providers|Password was not saved|Invalid email/password|PyiCloudAPIResponseException|PyiCloudFailedLoginException|PyiCloudFailedMFAException|-20101|EOFError|EOF when reading'

# Never two at once, the sign-in included: a hand run during the night would
# otherwise force-remove the nightly container (and fail its ping), and two
# icloudpd processes would share one session volume. Taken where each mode
# starts, so a run that is merely unconfigured never touches the lock.
LOCK="${HL_PHOTOS_LOCK:-/run/photos-sync.lock}"
# Where --auth parks the previous session while it signs in (on the session volume).
AUTH_BACKUP=/config/.pre-auth
take_lock() {
  exec 9>"$LOCK"
  flock -n 9 || { echo "photos-sync: another photos-sync is still running" >&2; exit 1; }
}

if [ "${1:-}" = "--auth" ]; then
  [ -n "$USERNAME" ] || { echo "photos-sync: set ICLOUD_USERNAME in $PHOTOS_ENV first" >&2; exit 2; }
  [ -d "$LIBRARY" ] || { echo "photos-sync: $LIBRARY is missing (media drive not mounted, or README step 1 not done)" >&2; exit 1; }
  take_lock
  # shellcheck disable=SC2046  # one argument per line, none contain newlines
  IFS='
'
  # Interactive on purpose: compose run gives it the terminal, so icloudpd can
  # ask for the password and the code Apple sends to your devices. Keyring
  # first: icloudpd writes a password that worked back to it, which is what
  # lets the nightly run sign in again on its own.
  PW_PROVIDERS='--password-provider
keyring
--password-provider
console'
  # Start from no session: icloudpd only asks for (and saves) the password
  # when its session token is invalid, and an --auth run while it still works
  # would otherwise leave the keyring empty. The saved password goes too, so
  # a changed Apple ID password replaces it.
  #
  # Set aside, not deleted: a Ctrl-C at the password prompt (2026-11-17) used
  # to leave no sign-in at all, so every night failed until --auth was run to
  # the end. The old session and password wait in $AUTH_BACKUP on the same
  # volume and come back unless this sign-in is proven good. A backup left by
  # an --auth that was killed outright is the last known-good one, so it is
  # kept rather than overwritten.
  auth_session() { docker compose -f "$COMPOSE" run --rm -T --entrypoint sh icloudpd -c "$1" </dev/null; }
  auth_session "mkdir -p $AUTH_BACKUP && for f in /config/* /config/.[!.]*; do
      [ -e \"\$f\" ] && [ \"\$f\" != $AUTH_BACKUP ] || continue
      if [ -e $AUTH_BACKUP/\"\${f##*/}\" ]; then rm -rf \"\$f\"; else mv \"\$f\" $AUTH_BACKUP/; fi
    done"
  restore_session() {
    auth_session "[ -d $AUTH_BACKUP ] || exit 0
      for f in /config/* /config/.[!.]*; do
        [ -e \"\$f\" ] && [ \"\$f\" != $AUTH_BACKUP ] && rm -rf \"\$f\"
      done
      for f in $AUTH_BACKUP/* $AUTH_BACKUP/.[!.]*; do [ -e \"\$f\" ] && mv \"\$f\" /config/; done
      rmdir $AUTH_BACKUP"
  }
  trap 'unset IFS; restore_session; echo "photos-sync: cancelled; the previous sign-in is back" >&2; exit 130' INT TERM
  docker compose -f "$COMPOSE" run --rm icloudpd $(set_args) --auth-only
  rc=$?
  PW_PROVIDERS='--password-provider
keyring'
  # A valid session would let the check below pass even if the password never
  # reached the keyring, and then the first expired token fails a night.
  if ! docker compose -f "$COMPOSE" run --rm -T --entrypoint test icloudpd \
      -s /config/python_keyring/keyring_pass.cfg </dev/null; then
    rc=1
    echo "photos-sync: the password was not saved on the session volume" >&2
  fi
  # The exit code alone is not proof (see AUTH_FAIL_RE), so ask again with no
  # terminal: a saved session answers without a password, and anything else
  # fails at the prompt. Same check the nightly run will face.
  out=$(docker compose -f "$COMPOSE" run --rm -T icloudpd $(set_args) --auth-only </dev/null 2>&1)
  vrc=$?
  unset IFS
  if [ "$rc" -eq 0 ] && [ "$vrc" -eq 0 ] && ! printf '%s' "$out" | grep -qiE "$AUTH_FAIL_RE"; then
    trap - INT TERM
    auth_session "rm -rf $AUTH_BACKUP"
    echo "photos-sync: signed in. Run ./scripts/photos-sync.sh to sync now and clear the alert."
    exit 0
  fi
  trap - INT TERM
  restore_session
  printf '%s\n' "$out" | grep -iE "$AUTH_FAIL_RE" | tail -n 3 >&2
  echo "photos-sync: the previous sign-in was put back, so nothing changed for the nightly run." >&2
  echo "photos-sync: NOT signed in. Check the Apple ID in $PHOTOS_ENV (Settings → your name on the iPhone) and the password, then run --auth again." >&2
  exit 1
elif [ -n "${1:-}" ]; then
  echo "usage: $0 [--auth]" >&2
  exit 2
fi

configured=0
[ -n "$USERNAME" ] && configured=1

if hc_url HEALTHCHECKS_PHOTOS_URL "$ENV_FILE"; then HC_URL=$HC_VALUE; else HC_URL=""; fi

START=$(date +%s)
MONTH=$(date +%Y-%m)
month_used=0
run_rx=0
stopped=none
auth_needed=0
files_before=""
hidden_code=-1   # -1 = the Hidden pass did not run; 0 = ok; other = failed

count_files() {
  find "$LIBRARY" -type f ! -name '*.xmp' ! -name '*.part' 2>/dev/null | wc -l | tr -d ' '
}

finish() {
  _code=$?

  if [ "$configured" -eq 1 ] && [ "$_code" -eq 0 ]; then
    mkdir -p "$STATE_DIR" 2>/dev/null && touch "$STATE_DIR/last-success" 2>/dev/null || true
  fi

  # Failed nights in a row, so a one-night blip (Apple indexing, a crash that
  # clears) doesn't page; hl-photos-sync-failed waits for 3 (#500).
  _fails=0
  if [ "$configured" -eq 1 ]; then
    if [ "$_code" -ne 0 ]; then
      read -r _fails < "$STATE_DIR/consecutive-failures" 2>/dev/null || true
      case "${_fails:-}" in ''|*[!0-9]*) _fails=0 ;; esac
      _fails=$((_fails + 1))
    fi
    mkdir -p "$STATE_DIR" 2>/dev/null && echo "$_fails" > "$STATE_DIR/consecutive-failures" 2>/dev/null || true
  fi

  metrics_open photos_sync

  metric_help homelab_photos_configured gauge \
    "1 once docker/photos/.env names an Apple ID and the mirror is expected to run"
  metric homelab_photos_configured "$configured"

  if [ "$configured" -eq 1 ]; then
    metric_help homelab_photos_success gauge \
      "1 if the last photos-sync.sh run succeeded (a budget or deadline stop counts)"
    if [ "$_code" -eq 0 ]; then metric homelab_photos_success 1; else metric homelab_photos_success 0; fi

    metric_help homelab_photos_auth_needed gauge \
      "1 if the last run failed because Apple wants the sign-in done again"
    metric homelab_photos_auth_needed "$auth_needed"

    metric_help homelab_photos_consecutive_failures gauge \
      "Failed runs in a row; 0 after a success"
    metric homelab_photos_consecutive_failures "$_fails"

    metric_help homelab_photos_stopped gauge \
      "1 for the reason the last run was stopped early: budget, deadline or none"
    for _r in none budget deadline; do
      if [ "$_r" = "$stopped" ]; then _v=1; else _v=0; fi
      metric homelab_photos_stopped "$_v" "$(metric_kv reason "$_r")"
    done

    if [ "$hidden_code" -ge 0 ]; then
      metric_help homelab_photos_hidden_success gauge \
        "1 if the last Hidden-album pass succeeded, 0 if it failed (not reported when it did not run)"
      if [ "$hidden_code" -eq 0 ]; then metric homelab_photos_hidden_success 1; else metric homelab_photos_hidden_success 0; fi
    fi
    if [ -d "$HIDDEN_LIBRARY" ]; then
      metric_help homelab_photos_hidden_files gauge "Files in the Hidden-album mirror"
      metric homelab_photos_hidden_files \
        "$(find "$HIDDEN_LIBRARY" -type f ! -name '*.xmp' ! -name '*.part' 2>/dev/null | wc -l | tr -d ' ')"
    fi

    metric_help homelab_photos_month_received_bytes gauge \
      "Bytes the sync has downloaded so far this calendar month"
    metric homelab_photos_month_received_bytes "$month_used"

    metric_help homelab_photos_month_budget_bytes gauge \
      "PHOTOS_MONTHLY_BUDGET_GB in bytes; 0 means no limit"
    metric homelab_photos_month_budget_bytes "$BUDGET_BYTES"

    metric_help homelab_photos_duration_seconds gauge "How long the last run took"
    metric homelab_photos_duration_seconds "$(( $(date +%s) - START ))"

    if [ -d "$LIBRARY" ]; then
      _files=$(count_files)
      metric_help homelab_photos_files gauge \
        "Photos and videos in the mirror (sidecars and partial files not counted)"
      metric homelab_photos_files "$_files"

      if [ -n "$files_before" ]; then
        metric_help homelab_photos_new_files gauge "Files the last run added"
        metric homelab_photos_new_files "$((_files - files_before))"
      fi

      metric_help homelab_photos_bytes gauge "Size of the mirror on the media drive"
      metric homelab_photos_bytes "$(du -sb "$LIBRARY" 2>/dev/null | cut -f1 || echo 0)"
    fi

    # From a marker file, not "now", so a failing run cannot hide the age of
    # the last good one.
    if [ -f "$STATE_DIR/last-success" ]; then
      metric_help homelab_photos_timestamp_seconds gauge \
        "When photos-sync.sh last succeeded"
      metric homelab_photos_timestamp_seconds \
        "$(stat -c %Y "$STATE_DIR/last-success" 2>/dev/null || echo 0)"
    fi
  fi

  metrics_close

  if [ "$configured" -eq 1 ] && [ -n "$HC_URL" ]; then
    if [ "$auth_needed" -eq 1 ]; then _body="Apple ended the iCloud session: $AUTH_HINT"
    else _body="stopped=$stopped received=$run_rx month=$month_used/$BUDGET_BYTES failures_in_a_row=$_fails"; fi
    # Same bar as Grafana (#500): Healthchecks also posts to #alerts, so a
    # one-night blip pings as a run (the check still catches a job that stops
    # running); a sign-in failure or a third failed night pings as failed.
    _hc_code=$_code
    if [ "$_code" -ne 0 ] && [ "$auth_needed" -eq 0 ] && [ "$_fails" -lt 3 ]; then _hc_code=0; fi
    hc_ping "$HC_URL/$_hc_code" photos-sync "$_body" || true
  fi
}
trap finish EXIT

if [ "$configured" -eq 0 ]; then
  # Quiet: an unset Apple ID is a setup step, not a fault (README.md).
  exit 0
fi

if [ -z "$HC_URL" ]; then
  echo "photos-sync: $HC_REASON — nothing notices if this stops running" >&2
  hc_unarmed photos-sync
fi

# The media drive. If it is not mounted, /media/photos is absent and nothing
# must be created in its place; compose would refuse anyway, but saying so
# here names the cause.
if [ ! -d "$LIBRARY" ]; then
  echo "$(date -Is) photos-sync: $LIBRARY is missing (media drive not mounted?)" >&2
  exit 1
fi

take_lock

files_before=$(count_files)

# This month's running total. A new month starts from zero.
mkdir -p "$STATE_DIR" 2>/dev/null || true
if [ -f "$STATE_DIR/month" ]; then
  read -r _m _b < "$STATE_DIR/month" || true
  if [ "${_m:-}" = "$MONTH" ]; then
    case "${_b:-}" in ''|*[!0-9]*) ;; *) month_used=$_b ;; esac
  fi
fi

# Over budget: new photos only. The listing itself is a few MB.
extra=""
if [ "$BUDGET_BYTES" -gt 0 ] && [ "$month_used" -ge "$BUDGET_BYTES" ]; then
  # Newline-separated, like set_args' output: IFS is a newline where it is used.
  extra=$(printf '%s\n%s' --skip-created-before 7d)
  echo "$(date -Is) photos-sync: this month's ${BUDGET_GB} GB budget is spent; fetching the last 7 days only"
fi

# The deadline: the next PHOTOS_STOP_HOUR:00 after the start.
deadline=$(date -d "$(date +%F) $STOP_HOUR:00" +%s)
[ "$deadline" -gt "$START" ] || deadline=$((deadline + 86400))
# A cap for a run started by hand in the daytime, which would otherwise run
# until tomorrow morning:  HL_PHOTOS_MAX_MINUTES=10 ./scripts/photos-sync.sh
case "${HL_PHOTOS_MAX_MINUTES:-}" in
  ''|*[!0-9]*) ;;
  *) [ $((START + HL_PHOTOS_MAX_MINUTES * 60)) -ge "$deadline" ] \
       || deadline=$((START + HL_PHOTOS_MAX_MINUTES * 60)) ;;
esac

# A container left behind by a run that was killed with the script.
docker rm -f "$NAME" >/dev/null 2>&1 || true

IFS='
'
# shellcheck disable=SC2046,SC2086
if ! docker compose -f "$COMPOSE" run -d -T --name "$NAME" icloudpd $(set_args) $extra >/dev/null; then
  unset IFS
  echo "$(date -Is) photos-sync: could not start icloudpd" >&2
  exit 1
fi
unset IFS

while [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" = "true" ]; do
  _rx=$(docker exec "$NAME" cat /sys/class/net/eth0/statistics/rx_bytes 2>/dev/null || true)
  case "$_rx" in ''|*[!0-9]*) ;; *) run_rx=$_rx ;; esac

  if [ "$BUDGET_BYTES" -gt 0 ] && [ -z "$extra" ] \
     && [ $((month_used + run_rx)) -ge "$BUDGET_BYTES" ]; then
    stopped=budget
  elif [ "$(date +%s)" -ge "$deadline" ]; then
    stopped=deadline
  fi
  if [ "$stopped" != none ]; then
    echo "$(date -Is) photos-sync: stopping at the $stopped ($((run_rx / 1000000)) MB this run)"
    docker stop -t 20 "$NAME" >/dev/null 2>&1 || true
    break
  fi
  sleep "$POLL_SECONDS"
done

code=$(docker wait "$NAME" 2>/dev/null || echo 1)
logs=$(docker logs --tail 200 "$NAME" 2>&1 || true)
docker rm -f "$NAME" >/dev/null 2>&1 || true

month_used=$((month_used + run_rx))
printf '%s %s\n' "$MONTH" "$month_used" > "$STATE_DIR/month" 2>/dev/null || true

if [ "$stopped" != none ]; then
  # Our own stop: SIGTERM, or SIGKILL after the grace period. Not a failure.
  code=0
fi

# A refused sign-in can exit 0 (AUTH_FAIL_RE), so the log decides too.
if printf '%s' "$logs" | grep -qiE "$AUTH_FAIL_RE"; then
  [ "$code" -ne 0 ] || code=1
fi
# icloudpd 1.32.3 exits 0 after ANY error (fixed upstream after 1.32.3,
# "executables always exit with code 0"), so a run that ended on its own
# only counts if it reached its last line. Its first "ok" (2026-10-30) was
# Apple refusing Photos with AUTHENTICATION_FAILED: 0 MB in seconds.
if [ "$stopped" = none ] && [ "$code" -eq 0 ] \
    && ! printf '%s' "$logs" | grep -q 'have been downloaded'; then
  code=1
fi

if [ "$code" -ne 0 ]; then
  printf '%s\n' "$logs" | tail -n 20 >&2
  if printf '%s' "$logs" | grep -qE 'setup is not complete|AUTHENTICATION_FAILED|ZONE_NOT_FOUND'; then
    # Signed in, but Apple will not serve Photos to the web yet. Seen when
    # the account had new iCloud terms to accept ("termsUpdateNeeded": true).
    echo "$(date -Is) photos-sync: Apple refused iCloud Photos; sign in at https://www.icloud.com in a browser and accept any new terms, then run ./scripts/photos-sync.sh" >&2
  elif printf '%s' "$logs" | grep -q 'has not finished indexing'; then
    echo "$(date -Is) photos-sync: icloudpd exited $code; Apple is still indexing the library (clears by itself, NOT a sign-in problem)" >&2
  elif printf '%s' "$logs" | grep -qiE "$AUTH_NEEDED_RE"; then
    auth_needed=1
    echo "$(date -Is) photos-sync: icloudpd exited $code; Apple wants the sign-in again: $AUTH_HINT" >&2
  elif printf '%s' "$logs" | grep -q 'Traceback (most recent call last)'; then
    # A crash, even one inside icloudpd's sign-in code (2026-12-20: KeyError
    # 'dsInfo' in authentication.py on 1.32.3), is not Apple asking for the
    # sign-in, and used to page as one because "authenticat" matched the
    # file name. Real sign-in failures matched AUTH_NEEDED_RE above.
    echo "$(date -Is) photos-sync: icloudpd exited $code; icloudpd crashed (NOT a sign-in problem; check for an icloudpd release if it repeats)" >&2
  else
    echo "$(date -Is) photos-sync: icloudpd exited $code" >&2
  fi
  exit 1
fi

echo "$(date -Is) photos-sync: ok, $((run_rx / 1000000)) MB this run, $((month_used / 1000000000)) GB this month, stopped=$stopped"

# Second pass: the Hidden album. icloudpd's default listing is the main library
# only, so a photo hidden in Photos never reached the mirror (2026-11-01: the
# duplicate review held back ~170 hidden photos as "not in the mirror"). Only
# after a clean, unstopped main pass, and never fatal: the main mirror is the
# job; this pass is reported as homelab_photos_hidden_success. It is skipped
# until the folder exists (README.md, "Hidden photos"), so nothing is created
# on the rootfs if the media drive is missing.
if [ "$stopped" = none ] && [ -d "$HIDDEN_LIBRARY" ]; then
  PASS_DIR=/data-hidden
  PASS_ALBUM=Hidden
  IFS='
'
  # shellcheck disable=SC2046,SC2086
  hlogs=$(timeout "${HL_PHOTOS_HIDDEN_MAX_SECONDS:-3600}" docker compose -f "$COMPOSE" run --rm -T \
    --name "$NAME-hidden" -v "$HIDDEN_LIBRARY:/data-hidden" icloudpd $(set_args) $extra </dev/null 2>&1)
  hidden_code=$?
  unset IFS
  PASS_DIR=""
  PASS_ALBUM=""
  # Same reading of icloudpd as above: it can exit 0 after an error.
  if [ "$hidden_code" -eq 0 ] && ! printf '%s' "$hlogs" | grep -q 'have been downloaded'; then
    hidden_code=1
  fi
  if [ "$hidden_code" -ne 0 ]; then
    printf '%s\n' "$hlogs" | tail -n 10 >&2
    echo "$(date -Is) photos-sync: the Hidden-album pass failed (exit $hidden_code); the main mirror is unaffected" >&2
  fi
  docker rm -f "$NAME-hidden" >/dev/null 2>&1 || true
fi
exit 0
