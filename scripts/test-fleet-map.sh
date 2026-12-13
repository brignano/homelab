#!/usr/bin/env bash
# Tests scripts/fleet-map.sh with local git repos and a stubbed npx. No network.
set -u
here=$(cd "$(dirname "$0")" && pwd)
d=$(mktemp -d); trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/git/o" "$d/state" "$d/prom"
for r in a b; do
  git init -q "$d/git/o/$r.git" && echo hi > "$d/git/o/$r.git/f" && git -C "$d/git/o/$r.git" add f \
    && git -C "$d/git/o/$r.git" -c user.email=t@t -c user.name=t commit -qm init
done
cat > "$d/bin/npx" <<S
#!/bin/sh
# last --out-dir value
while [ \$# -gt 0 ]; do [ "\$1" = --out-dir ] && out=\$2; shift; done
[ -f "$d/npx-fails" ] && { echo boom; exit 3; }
# a repo literally named "a" has something to draw; "b" does not
case "\$out" in */b) exit 0;; esac
mkdir -p "\$out" && echo "<html><body>map \$(ls "$d/state/repos" | tr '\n' ' ')</body></html>" > "\$out/index.html"; echo "merged: 3 entities, 2 edges"
S
chmod +x "$d/bin/npx"
export PATH="$d/bin:$PATH" HL_FLEET_OWNER=o HL_FLEET_MAP_DIR="$d/state" HL_FLEET_GIT_BASE="file://$d/git" \
  HL_FLEET_REPOS="a b missing" READ_GITHUB_TOKEN=secret-token HL_TEXTFILE_DIR="$d/prom"
fails=0
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fails=$((fails+1)); fi; }

out=$(sh "$here/fleet-map.sh" 2>&1); rc=$?
check "run succeeds with one repo missing" "[ $rc -eq 0 ]"
check "reports the skipped repo" "echo \"\$out\" | grep -q 'skipped.*missing'"
check "publishes the combined map" "grep -q 'map a b' $d/state/www/current/all/index.html"
check "publishes a per-repo map" "[ -s $d/state/www/current/a/index.html ]"
check "landing links the repo with a map" "grep -q 'href=\"./a/\"' $d/state/www/current/index.html"
check "landing says when a repo has nothing to draw" "grep -q 'nothing to draw yet' $d/state/www/current/index.html"
check "diagram pages get a bar linking the other repos" "grep -q 'href=\"/map/a/\"' $d/state/www/current/all/index.html && grep -q 'href=\"/map/all/\"' $d/state/www/current/a/index.html"
check "no Mermaid-only engine flag" "! grep -q 'engine mermaid' $here/fleet-map.sh"
check "token never printed" "! echo \"\$out\" | grep -q secret-token"
check "token not in .git/config" "! grep -rq secret-token $d/state/repos"
check "metric success=1" "grep -q 'homelab_fleet_map_success 1' $d/prom/fleet_map.prom"

first=$(readlink "$d/state/www/current"); sleep 1; touch "$d/npx-fails"
out=$(sh "$here/fleet-map.sh" 2>&1); rc=$?
check "failed scan exits non-zero" "[ $rc -ne 0 ]"
check "failed scan keeps yesterday's map" "[ \"\$(readlink $d/state/www/current)\" = \"$first\" ]"
check "metric success=0" "grep -q 'homelab_fleet_map_success 0' $d/prom/fleet_map.prom"

rm "$d/npx-fails"; unset READ_GITHUB_TOKEN; HL_PROXY_ENV="$d/none"; export HL_PROXY_ENV
out=$(sh "$here/fleet-map.sh" 2>&1); rc=$?
check "no token fails clearly" "[ $rc -ne 0 ] && echo \"\$out\" | grep -q READ_GITHUB_TOKEN"
[ $fails -eq 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
