# 0008: No Architecture page in the homelab site

**Status:** accepted, 2026-12-22 · **Issue:** #528 · **Changes:** [0007](0007-one-homelab-site.md), which had five pages

## Decision

- The homelab site has four pages: Home, Work, Ideas and Status.
- `/architecture/` and `/map` send you to https://architecture.brignano.io, which
  draws every project from its code.
- Status has one picture of how the homelab fits together. The page draws it from
  `services.json` and the live checks, so an app that isn't there can't be in it.
- The nightly fleet map job (`scripts/fleet-map.sh`) is gone.

## Why

The page was a site inside the site, with its own menu, and nearly all of it was
already public. All it added was the inside of the homelab and Standby. Anthony
asked to drop it, link to the public one and keep one simple picture.

## Rejected

- Driftwood's own homelab drawing on Status: 40 boxes on a wide canvas, too small
  to read on a phone. It is still in every pull request's CI run.
- Keeping the nightly job for one picture: a clone, a scan and a mount to feed
  what the page can already work out.
