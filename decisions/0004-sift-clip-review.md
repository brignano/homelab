# 0004: Brand the photo and clip review as Sift, built from the design system

**Status:** accepted, 2026-12-20 · **Wireframe:** https://claude.ai/artifact/T7ybSu1pAR4RkjL5qQDYzb · **Issue:** #477

## Decision

- The review page (`docker/clipreview`, review.home.brignano.io) is called
  **Sift**. Its mark is two frames held on a mesh, with the one worth keeping
  dropping through the gap. It's inked in the family amber, with no ground, like
  the homelab mark.
- The address stays review.home.brignano.io.
- All three pages share one bar: the mark, a segmented control for Videos,
  Duplicates and Cold storage, the count, a Filter button with a badge, and a ⋯
  menu for rare actions (exports, bulk accepts, clearing a decision on a phone).
- Filters live in a sheet: a bottom sheet on a phone, a panel under the bar on
  desktop (native `popover`).
- Every `<select>` becomes the design system's select menu (`ui.SELECT_JS`). The
  `<select>` stays in the page, hidden, as the only source of truth, so the page
  code that reads, sets and refills it doesn't change.

## Why

"Review" said nothing when Anthony showed the page to someone. The page showed
three native dropdowns, an export row and 11 buttons before the clip, so it read
as noisy beside the design-system pages. Sift is one syllable and is the verb
for what the page does.

## Rejected

- Keepers: longer, and reads like a pet-sitting app.
- Cull: the photographers' word, but harsh to most people.
- Reel: says video only, and Instagram owns the word.
- Rewriting each page's filter code against the select menu: a hidden `<select>`
  behind it keeps the change to markup and one shared script.
