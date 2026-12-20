# claude-relay

Where **cloud** Claude Code sessions (project threads, claude.ai/code) send
their telemetry, so the Claude Code sessions dashboard (homelab#466) sees them
without anything on the box being reachable from the internet.

```
cloud session: Claude Code OTLP export + fleet session hook
   └─ POST https://claude-relay.brignano.io/v1/{metrics,logs}  (Bearer PUSH_TOKEN)
        └─ D1 "claude-relay", table batches (bytes as sent)
             └─ POST /drain  ← CT 100 cron, scripts/claude-relay-pull.sh, every minute
                  └─ Alloy 127.0.0.1:4318 → Prometheus + Loki → Grafana
```

- **Two tokens.** `PUSH_TOKEN` lives in the cloud environment's variables,
  which anyone using that environment can read, so it can only add data.
  `PULL_TOKEN` stays on the box and is the only way to read anything back.
- **What is stored:** Claude Code's metrics and events with no prompt text or
  tool inputs (those stay off), plus the hook's session state. Rows live until
  the box pulls them, at most 3 days.
- **Cost:** free tier. A busy day is a few thousand requests and D1 rows; the
  cloud env sets `OTEL_LOGS_EXPORT_INTERVAL=60000` to keep it that way.

## Setup (once)

The D1 database and its table exist already (created 2026-12-20):

```sql
CREATE TABLE IF NOT EXISTS batches (id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL, ct TEXT NOT NULL, body BLOB NOT NULL, at INTEGER NOT NULL);
```

1. Workers & Pages → Create → Import a repository → `brignano/homelab`, root
   directory `workers/claude-relay`. Workers Builds deploys on every merge.
2. The Worker → Settings → Variables and secrets → secrets `PUSH_TOKEN` and
   `PULL_TOKEN` (two different `openssl rand -hex 32` values).
3. Zero Trust → Access → Applications → self-hosted app for
   `claude-relay.brignano.io`, policy **Bypass / Everyone** (a cloud session
   can't sign in; the tokens are the lock). Never a Worker-level bypass.
4. On CT 100, in `docker/monitoring/.env`: `CLAUDE_RELAY_URL` and
   `CLAUDE_RELAY_PULL_TOKEN`, then `scripts/install-cron.sh`.
5. Cloud environment variables: see brignano/ai-tools `.env.example`,
   "Claude Code sessions dashboard", with `PUSH_TOKEN` as the token.

Check: `curl -s -o /dev/null -w '%{http_code}\n' -X POST https://claude-relay.brignano.io/v1/metrics`
answers 401 when it is up.
