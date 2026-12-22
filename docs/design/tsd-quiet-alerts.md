# TSD: Alerts worth reading

**Status:** approved 2026-12-22 · **Issue:** #512 · **Decision:** [ADR 0006](../../decisions/0006-urgent-and-quiet-alerts.md)

## Problem

Every alert and the nightly report shared `#alerts`. In 30 days eight alerts
started and Discord got at least 218 notifications, and the report was amber or
red 35 nights running. Eight of the nine public sites were not checked at all.

## Design

| Part | Change |
|---|---|
| Severity | `critical` to `#urgent` with a mention, `warning` to `#alerts` daily, `info` muted |
| Rules | One rule per cause: `hl-job-stale`, `hl-stack-drift` and `hl-probe-down` absorb eleven others |
| Nightly report | What waits on a person is posted once, again when it changes, and weekly |
| Public sites | All nine probed. The house's internet stands the alert down only when every site and the DNS lookup fail together |
| Certificates | `hl-cert-expiring` under 14 days. A probe that fails outright is `hl-probe-down` or `hl-site-down` |

## Failure modes checked

- **`DISCORD_URGENT_WEBHOOK` unset:** Compose falls back to the `#alerts` webhook.
- **A list that empties and refills in the same week:** the remembered list is
  cleared when nothing waits, so the second time is reported.
- **A job that never ran here:** no timestamp, so no alert. Same as before.

## Verify

`check-observability.sh`, `check-probes.sh`, `test-repo-sync-report.sh`, and the
provisioning loaded in a throwaway Grafana. After the deploy, one test message
to `#urgent` with the phone app closed.
