# 0005: Fewer reports, fewer prompts

**Status:** accepted, 2026-12-22 · **Issue:** #506 · **Changed by:** [0006](0006-urgent-and-quiet-alerts.md), which moves critical alerts to a second channel

## Decision

- **No daily digest.** The Discord bot (`docker/assistant/`) is removed. Claude
  Duet writes the morning brief, and the Status page and `#alerts` cover the lab.
- **`severity` decides how often an unfixed alert repeats.** `warning` repeats
  every 24h. `critical`, and a rule with no label, repeat every 4h. The thin pool
  alert became critical, because a day is too long to wait on it.
- **One script runs on CT 100 without a permission prompt**, `scripts/look.sh`.
  It only reads, and its arguments are checked names, counts, search text or a
  query. Anything else still asks.

## Why

The digest repeated what three other places already said. Every alert repeated
six times a day, whether it was a dead database or a sign-in to renew, so the
channel taught its reader to skim. And diagnosis on the box stopped at a prompt
for each new shape of command, which put Anthony in the loop for reads.

## Rejected

- `DIGEST_ENABLED=false`: a bot with nothing to post still needs updates, a
  token and a Google sign-in.
- Sending warnings to a second channel: one more place to check.
- Allowing more raw commands in `.claude/settings.json`: a pattern on a shell
  command is hard to review, and `docker exec` or `curl` can do anything.
