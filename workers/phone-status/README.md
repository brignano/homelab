# phone-status

A tiny public Worker that holds the summary CT 100 pushes for the iPhone
widgets "Needs you" and "Homelab health" (homelab#457).

```
CT 100 cron (scripts/phone-status.sh, every 5 min)
   └─ PUT https://status.brignano.io/status  (Bearer PUSH_TOKEN)
        └─ KV "phone-status", key "status"
             └─ GET /status  ← iPhone widgets (public, no sign-in)
```

- **Public on purpose.** A phone widget can't sign in to Cloudflare Access or
  hold a secret. So the summary carries nothing private: private repos have
  their name, number, kind and link but no title (Anthony's call, 2026-12-16).
- **Nothing here talks to GitHub or the box.** CT 100 builds the JSON with the
  existing `READ_GITHUB_TOKEN`.
- **Box down = old `at`.** The widget calls the box down when the summary is
  more than 15 minutes old.

## Setup (once, in the Cloudflare dashboard)

1. Workers & Pages → Create → Import a repository → `brignano/homelab`, root
   directory `workers/phone-status`. Workers Builds deploys on every merge.
2. The Worker → Settings → Variables and secrets → add secret `PUSH_TOKEN`.
3. Zero Trust → Access → Applications → add a self-hosted app for
   `status.brignano.io`, policy **Bypass / Everyone** (the account-wide floor
   would otherwise ask the phone to sign in).
4. On CT 100, in `docker/monitoring/.env`: `PHONE_STATUS_URL` and
   `PHONE_STATUS_TOKEN` (the same value), then `scripts/install-cron.sh`.

The KV namespace `phone-status` already exists; its id is in `wrangler.jsonc`.

Check: `HL_PHONE_STATUS_DRY=1 scripts/phone-status.sh` prints what would be
sent; `curl -s https://status.brignano.io/status` shows what is stored.

Workers Builds builds only when something is pushed to `main`. A Worker that you connect
after the last merge keeps the dashboard's "Hello world" code until the next merge
that touches this folder.
