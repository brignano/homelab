# 0011: A press on the Work page goes straight to Claude

**Status:** accepted when its PR merges, 2026-12-22 · **Issue:** #538

## Decision

- An answer on a card starts one scheduled task in the Build project, through
  that task's own key. The key lives in `docker/proxy/.env` and can do nothing else.
- Caddy writes the message from the address: a known answer, a repo name and a
  number. Nothing typed or sent by the browser reaches Claude.
- A press never merges, deploys, spends or deletes. Merging stays something
  Anthony says in the thread.
- Without the key, the same buttons copy the answer.

## Why

Anthony asked to stop jumping between screens to start things, and picked this
over the two others below. Home and Work are open to his LAN and Tailscale with
no sign-in, so a press proves only that someone was on his network.

## Rejected

- **Copy, then open Claude:** no key, but he still pastes and sends. It is the
  fallback. No link can fill in text inside an existing project.
- **Change the GitHub label:** needs a write key for about ten repos, and a
  label starts no work by itself.
