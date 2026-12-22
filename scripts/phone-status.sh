#!/usr/bin/env sh
#
# Push a small status summary to the phone-status Worker, for the iPhone
# widgets "Needs you" and "Homelab health" (homelab#457).
#
# Cron (scripts/install-cron.sh): */5 * * * *
#
# What it sends (JSON, a few KB):
#   needs   open issues labeled needs:anthony, PRs waiting on Anthony's review,
#           and his open non-draft PRs, across the ten Build repos only.
#           PRIVATE repos keep their name, number, kind and link, never the
#           title: the Worker answers anyone who knows its address.
#   health  firing Grafana alert names, the last deployed commit and when,
#           the last failed deploy, unhealthy containers. "Is CT 100 up" is
#           the age of `at`: this job stops when the box does.
#
# Read-only on everything it asks. No-op until PHONE_STATUS_URL and
# PHONE_STATUS_TOKEN are in docker/monitoring/.env.
# HL_PHONE_STATUS_DRY=1 prints the JSON instead of sending it.
set -eu
REPO=$(cd "$(dirname "$0")/.." && pwd)
exec python3 -I - "$REPO" <<'PY'
import base64, json, os, subprocess, sys, time, urllib.parse, urllib.request

REPO = sys.argv[1]
OWNER = "brignano"
BUILD = ["homelab", "ai-tools", "design", "driftwood", "guidebook", "sites", "receipts", "brignano.io", "breakeven", "card"]
STATE = os.environ.get("HL_AUTO_DEPLOY_STATE", "/var/lib/homelab/auto-deploy")

def env(path, key):
    try:
        with open(os.path.join(REPO, path)) as f:
            val = ""
            for line in f:
                if line.startswith(key + "="):
                    val = line[len(key) + 1:].strip().strip('"').strip("'")
            return val
    except OSError:
        return ""

URL = env("docker/monitoring/.env", "PHONE_STATUS_URL")
PUSH = env("docker/monitoring/.env", "PHONE_STATUS_TOKEN")
if not URL or not PUSH:
    sys.exit(0)
GH = env("docker/proxy/.env", "READ_GITHUB_TOKEN")

def get(url, headers):
    req = urllib.request.Request(url, headers={"User-Agent": "homelab-phone-status", **headers})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.load(r)

def gh(path):
    h = {"Accept": "application/vnd.github+json"}
    if GH:
        h["Authorization"] = "Bearer " + GH
    return get("https://api.github.com/" + path, h)

def needs():
    private = {}
    for r in BUILD:
        try:
            private[r] = bool(gh(f"repos/{OWNER}/{r}").get("private"))
        except Exception:
            private[r] = True  # unknown: treat as private, never leak a title
    queries = [
        ("ask", 'is:issue is:open label:"needs:anthony"'),
        ("review", f"is:pr is:open review-requested:{OWNER}"),
        ("merge", f"is:pr is:open author:{OWNER} draft:false"),
    ]
    items, seen, more = [], set(), False
    for kind, q in queries:
        d = gh("search/issues?per_page=50&sort=updated&q=" + urllib.parse.quote(f"user:{OWNER} {q}"))
        more = more or d.get("total_count", 0) > len(d.get("items", []))
        for x in d.get("items", []):
            url = x.get("html_url", "")
            parts = url.split("/")
            if len(parts) < 7 or parts[3] != OWNER or parts[4] not in BUILD or url in seen:
                continue
            seen.add(url)
            repo = parts[4]
            items.append({
                "kind": kind, "repo": repo, "n": x.get("number"), "url": url,
                "private": private[repo],
                "title": None if private[repo] else (x.get("title") or "")[:140],
            })
    return items[:40], more

def alerts():
    user = env("docker/monitoring/.env", "GRAFANA_ADMIN_USER") or "admin"
    pw = env("docker/monitoring/.env", "GRAFANA_ADMIN_PASSWORD")
    if not pw:
        return None
    auth = base64.b64encode(f"{user}:{pw}".encode()).decode()
    url = os.environ.get("GRAFANA_URL", "http://localhost:3000")
    try:
        d = get(url + "/api/alertmanager/grafana/api/v2/alerts?active=true&silenced=false&inhibited=false", {"Authorization": "Basic " + auth})
    except Exception:
        return None
    # info alerts are never sent to Discord (decisions/0006), so not here either
    labels = [a.get("labels") or {} for a in d if isinstance(a, dict)]
    names = sorted({l.get("alertname", "Alert")[:60] for l in labels if l.get("severity") != "info"})
    return names[:10]

def mark(name):
    p = os.path.join(STATE, name)
    try:
        with open(p) as f:
            sha = f.read().strip()[:7]
        return {"sha": sha, "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(os.path.getmtime(p)))}
    except OSError:
        return None

def unhealthy():
    try:
        out = subprocess.run(["docker", "ps", "--filter", "health=unhealthy", "--format", "{{.Names}}"],
                             capture_output=True, text=True, timeout=20).stdout.split()
        return out[:10]
    except Exception:
        return None

body = {"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
try:
    body["needs"], body["needsMore"] = needs()
except Exception as e:
    print(f"phone-status: GitHub read failed: {e}", file=sys.stderr)
    body["needs"], body["needsMore"] = None, False
body["health"] = {"alerts": alerts(), "deploy": mark("last-good"), "failed": mark("last-failed"), "unhealthy": unhealthy()}

if os.environ.get("HL_PHONE_STATUS_DRY"):
    print(json.dumps(body, indent=1))
    sys.exit(0)
req = urllib.request.Request(URL.rstrip("/") + "/status", data=json.dumps(body).encode(), method="PUT",
                             headers={"Authorization": "Bearer " + PUSH, "Content-Type": "application/json", "User-Agent": "homelab-phone-status"})
try:
    urllib.request.urlopen(req, timeout=15).read()
except Exception as e:
    print(f"phone-status: push failed: {e}", file=sys.stderr)
    sys.exit(1)
PY
