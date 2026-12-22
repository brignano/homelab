# 0006: Urgent and quiet alerts

**Status:** accepted, 2026-12-22 · **Issue:** #512 ·
**Spec:** [`tsd-quiet-alerts.md`](../docs/design/tsd-quiet-alerts.md)

## Decision

- **Six alerts are urgent** and go to `#urgent` with a mention: a public site is
  down, a filesystem or the thin pool is filling, the offsite backup failed, the
  backup drive is gone, a drive has unreadable sectors. The mention is
  `@everyone`, because `@here` skips a phone Discord counts as offline. A full
  media drive is quiet: filling it is its job.
- **Every other alert is quiet.** It goes to `#alerts` once a day while it fires.
- **Four are never sent** (`severity: info`): three that already fixed
  themselves, and "internet down", which cannot be delivered while it is true.
  A site outage is held back only when every site and the DNS lookup fail together.
- **Rules that share a cause are one rule.** Nine "job went stale" rules are
  `hl-job-stale`; config drift joined `hl-stack-drift`; the Home Assistant route
  joined `hl-probe-down`.
- **The nightly report says what waits on a person once**, again when the list
  changes, and weekly. A stack that cannot start until another one is switched
  on is only logged.
- **Every public site is probed**, and certificates with under 14 days left
  raise a quiet alert.

## Why

In 30 days eight alerts started and Discord got at least 218 notifications. The
nightly report was amber or red 35 times in a row. 16 of 46 rules were critical,
in the same channel as everything else.

## Rejected

- One channel with louder formatting: a phone cannot tell them apart.
- A push app: ntfy was removed for being a second server to keep.
- Deleting the self-healing rules: they still show in Grafana how often the box
  repaired itself.

This replaces ADR 0005's "one channel" position. A second channel is one more
place to look only if both need looking at, and `#urgent` comes to you.
