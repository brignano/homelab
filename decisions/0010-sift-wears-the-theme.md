# 0010: Sift has no colors of its own

**Status:** accepted when its PR merges, 2026-12-22 · **Issue:** #537 · Changes the mark's color in [0004](0004-sift-clip-review.md)

## Decision

- Sift's three pages use the Homelab theme (`data-product="homelab"` and
  `theme-homelab.css`), like Home, Work, Ideas and Status.
- It keeps its own mark, the funnel, in the theme's ink with the one worth
  keeping in lime.
- Green, red and orange stay for keep, remove and "needs a look".

## Why

Anthony asked whether Sift needs its own colors. It doesn't: it is one of the
homelab's own pages, not a separate product. The orange mark and blue buttons
came from before the theme existed, and read as an old icon in the Apps list.

## Rejected

- A Sift theme: one more set of colors to keep readable, for a page one person uses.
- The homelab mark for Sift too: the Apps list and the home screen need to tell
  the two apart.
