#!/usr/bin/env sh
#
# When repo-sync.sh repeats what is waiting on a person. Run by CI and by hand:
#
#   ./scripts/test-repo-sync-report.sh
#
# What it pins down: the same list is not reported nightly, a night's difference
# in age is not a change, a new or finished item is, and a week is long enough.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT INT TERM
# shellcheck source=deploy-common.sh
. "$HERE/deploy-common.sh"

fails=0
is() { # <what> <want> <got>
  if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1: want '$2', got '$3'"; fails=$((fails + 1)); fi
}
held() { if standing_unchanged "$F" "$1" "$2"; then echo yes; else echo no; fi; }

F="$WORK/state/standing"
T=1700000000
DAY=86400
one=$(standing_key "
  proxy (containers, 3d)

  monitoring:
    cadvisor:latest (91d)")
older=$(standing_key "
  proxy (containers, 4d)

  monitoring:
    cadvisor:latest (92d)")
more=$(standing_key "
  proxy (containers, 4d)
  matterbridge (image, 2d)

  monitoring:
    cadvisor:latest (92d)")

is "nothing reported yet: say it" no "$(held "$one" $T)"
standing_save "$F" "$one" $T
is "the same list, a day older: hold it" yes "$(held "$older" $((T + DAY)))"
is "one more thing waiting: say it" no "$(held "$more" $((T + DAY)))"
is "six days on: still held" yes "$(held "$one" $((T + 6 * DAY)))"
is "a week on: remind" no "$(held "$one" $((T + 7 * DAY)))"
standing_clear "$F"
is "cleared, then waiting again the same week: say it" no "$(held "$one" $((T + 2 * DAY)))"
standing_clear "$F"
is "repo-sync clears it when nothing waits" 1 "$(grep -c '^  standing_clear "\$STANDING_FILE"' "$HERE/repo-sync.sh")"
echo garbage > "$F"
is "an unreadable file: say it" no "$(held "$one" $T)"

[ "$fails" -eq 0 ]
