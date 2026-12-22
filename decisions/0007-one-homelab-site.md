# 0007: One homelab site, with the Homelab theme, clear tabs and one search

**Status:** accepted, 2026-12-22 · **Wireframe:** https://claude.ai/artifact/JnHDn8Es4khxocPtdv8b3E · **Issues:** #521, #523

## Decision

- Home, Work, Ideas, Architecture and Status stay separate pages at the bare
  domain and share one shell. They are not a single-page app.
- Every page wears the design system's Homelab theme (`data-product="homelab"`):
  Archivo and Martian Mono, square corners, lime for what's current or next.
- Moving between pages is always visible: a rail on the left on a computer,
  five tabs along the bottom on a phone. Both are the same `<nav>`.
- Home and Status read the checks through one file, `platform/health.js`, so
  they never disagree. Its job limits match the "A job stopped running" alert.
- One search on every page finds work, ideas, apps and pages.
- The page layouts follow in their own pull requests, from the same wireframe:
  Status first (Anthony's ask), then Home, then Work and Ideas.

## Why

The pages looked plain beside Anthony's other sites, the theme made for them had
never been turned on, the page switch on a phone was hidden behind the page's
name, and nothing could be searched.

## Rejected

- A single-page app: the pages already move without a flash (view transitions
  and prerendering), and each one keeps working when another breaks.
- A search per page: it asks you to know where a thing lives before you look.
