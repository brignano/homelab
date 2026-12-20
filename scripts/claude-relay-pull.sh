#!/usr/bin/env sh
#
# Pull cloud Claude Code sessions' telemetry from the claude-relay Worker into
# Alloy, for the Claude Code sessions dashboard (homelab#466).
#
# Cron (scripts/install-cron.sh): * * * * *
#
# The box is never reachable from the internet, so cloud sessions post to
# claude-relay.brignano.io (workers/claude-relay) and this job fetches what
# they left: POST /drain hands back up to 50 stored OTLP bodies, each is
# replayed byte for byte to Alloy on 127.0.0.1:4318, and the next /drain
# acknowledges the ones Alloy took, which the Worker then deletes. A body
# Alloy refuses stays in the relay and is tried again next minute.
#
# No-op until CLAUDE_RELAY_URL and CLAUDE_RELAY_PULL_TOKEN are in
# docker/monitoring/.env. Writes homelab_claude_relay_* to the textfile
# collector so a stuck relay shows on Grafana.
set -eu
REPO=$(cd "$(dirname "$0")/.." && pwd)
exec python3 -I - "$REPO" <<'PY'
import base64, json, os, sys, time, urllib.request

REPO = sys.argv[1]
TEXTFILE = os.environ.get("HL_TEXTFILE_DIR", "/var/lib/node_exporter/textfile")
ALLOY = os.environ.get("HL_ALLOY_OTLP", "http://127.0.0.1:4318")

def env(key):
    try:
        val = ""
        with open(os.path.join(REPO, "docker/monitoring/.env")) as f:
            for line in f:
                if line.startswith(key + "="):
                    val = line[len(key) + 1:].strip().strip('"').strip("'")
        return val
    except OSError:
        return ""

url, token = env("CLAUDE_RELAY_URL").rstrip("/"), env("CLAUDE_RELAY_PULL_TOKEN")
if not url or not token:
    sys.exit(0)

def post(u, data, headers, timeout=20):
    # Cloudflare's Browser Integrity Check answers 403 to urllib's default
    # User-Agent before the Worker sees the request (phone-status.sh, same fix).
    req = urllib.request.Request(u, data=data, headers={"User-Agent": "homelab-claude-relay-pull", **headers}, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()

ack, replayed, failed, ok = [], 0, 0, 1
try:
    for _ in range(20):  # at most 1,000 bodies a minute
        reply = json.loads(post(url + "/drain", json.dumps({"ack": ack}).encode(),
                                {"Authorization": "Bearer " + token, "Content-Type": "application/json"}))
        ack = []
        batches = reply.get("batches", [])
        if not batches:
            break
        for b in batches:
            if b.get("kind") not in ("metrics", "logs"):
                continue
            try:
                post(f"{ALLOY}/v1/{b['kind']}", base64.b64decode(b["body"]), {"Content-Type": b["ct"]})
                ack.append(b["id"])
                replayed += 1
            except Exception:
                failed += 1
        if not ack:
            break  # Alloy is refusing everything: leave it all for next minute
    if ack:
        post(url + "/drain", json.dumps({"ack": ack}).encode(),
             {"Authorization": "Bearer " + token, "Content-Type": "application/json"})
except Exception as e:
    ok = 0
    print(f"claude-relay-pull: {e}", file=sys.stderr)

out = os.path.join(TEXTFILE, "claude_relay.prom")
try:
    with open(out + ".tmp", "w") as f:
        f.write("# HELP homelab_claude_relay_success 1 if the last pull reached the relay.\n"
                "# TYPE homelab_claude_relay_success gauge\n"
                f"homelab_claude_relay_success {ok}\n"
                "# HELP homelab_claude_relay_replayed Bodies the last pull handed to Alloy.\n"
                "# TYPE homelab_claude_relay_replayed gauge\n"
                f"homelab_claude_relay_replayed {replayed}\n"
                "# HELP homelab_claude_relay_failed Bodies Alloy refused on the last pull (kept in the relay).\n"
                "# TYPE homelab_claude_relay_failed gauge\n"
                f"homelab_claude_relay_failed {failed}\n"
                "# HELP homelab_claude_relay_timestamp_seconds When the last pull ran.\n"
                "# TYPE homelab_claude_relay_timestamp_seconds gauge\n"
                f"homelab_claude_relay_timestamp_seconds {int(time.time())}\n")
    os.replace(out + ".tmp", out)
except OSError:
    pass
sys.exit(0 if ok else 1)
PY
