# Dashboard assets

The design system every first-party page (Home, Work, Ideas, Architecture,
Status; the platform shell, homelab#461) and the review page load, served at
`/assets/...` by Caddy. Homepage,
which this directory was first vendored for, was retired in #395; the
`homepage-palette.css` sections below describe a file nothing reads any more.


| File | What it is |
|---|---|
| `design-tokens.css` | `tokens.css` from [`@brignano/design`](https://github.com/brignano/design), **verbatim**. The source of truth for colour, type, space, shape and motion. |
| `components.css`, `app-shell.css`, `platform-shell.css` | `components.css`, `templates/app-shell.css` and `templates/platform-shell.css` from the same package, **verbatim**: the platform shell (top bar, rail, Apps popover, cross-fade). Load order on a page: tokens, components, app-shell, platform-shell, theme. |
| `theme-homelab.css` | `themes/homelab.css`, **verbatim**: the Homelab theme, on where `data-product="homelab"` is set. |
| `design-tokens.version` | The version all five came from (0.20.1). |
| `homepage-palette.css` | **Generated** from the tokens. Do not edit. |
| `fonts/` | Archivo and Martian Mono (the theme's faces) and Geist (the review page's), latin and variable, from `@fontsource-variable/*`, each with its licence and version. |

All of it is committed, because nothing on the box runs npm: `git pull` is the
whole install.

## Updating

```sh
./scripts/update-design-tokens.sh            # refresh at the pinned versions
./scripts/update-design-tokens.sh 0.20.1     # move to a version, or `latest`
./scripts/update-design-tokens.sh --check    # what CI runs; offline
```

The script fetches the packages (tokens, components, the two shell templates and the Homelab theme from the design package; Archivo, Martian Mono and Geist from fontsource) from the npm registry, writes the versions it
actually took, and regenerates `homepage-palette.css`. Then
`docker compose up -d --force-recreate dashboard` on the box — or just a
restart, since `assets/` is a directory mount and file replacements inside it
are visible to the running container.

## Why the palette is generated

Homepage has no design-token layer. It themes itself from ten CSS variables,
`--color-50` … `--color-900`, each holding **RGB channels** rather than a
colour:

```css
.theme-zinc { --color-800: 39 39 42; }          /* Homepage */
:root       { --n-900: light-dark(#111114, #f2f2f4); }   /* the design system */
```

CSS cannot turn one into the other, so something has to translate. Do it by
hand and the dashboard owns a private copy of the palette, which is the drift
this repo keeps building checks against — so the translation is generated from
the vendored tokens instead, and CI diffs it on every push.

The mapping is not step-for-step, and the reasoning is in the generator:
Homepage's ramp runs light → dark in *both* themes (in dark it takes the page
background from `--color-800` and its ink from `--color-200`), while the design
system's ramp inverts between them. Each step is therefore chosen from what
Homepage *does* with it.

## What is deliberately not here

- **IBM Plex Mono.** `--mono` names it, but Homepage uses `font-mono` in four
  places, none of them prominent. The token's fallback chain lands on the
  platform's mono face, which is not worth another vendored file to avoid.
- **Silkscreen.** Marketing tier only. On the tool tier `--display` aliases to
  `--sans`, so there is nothing to load.
