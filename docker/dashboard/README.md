# dashboard — the home page

The landing page at the **bare** `$HOMELAB_DOMAIN`, the parent of every service
name, so it is the one URL that does not have to be remembered. It answers
three questions (homelab#395): is everything working (one sentence over three
rows of blocks, the same as Status), what needs me (each with an answer to press,
which goes to Claude), and where is the app I came for. Under those: what's being built,
and the ideas ready to move. The box's own numbers live on Status.

**It is also the platform's front door and shell (homelab#461).** All four
first-party pages live on this origin, in the design system's platform shell
(`templates/platform-shell.css`): Home `/`, Work `/work/`, Ideas `/ideas/`
and Status `/status/`. `work.` and `ideas.` redirect here. `/architecture/` and
`/map` go to the public https://architecture.brignano.io (homelab#528). The look is the design system's Homelab theme
(`data-product="homelab"` on every page, homelab#521). On a phone
the page's name in the bar opens the same list (homelab#533). The header, rail, search box and Apps popover are static markup,
the same in each page's HTML (`tests/shell.test.mjs` fails CI if one drifts),
and `site/platform/shell.js` does the rest: marks the current page, remembers
the rail's open or closed choice (one choice for all four pages, so moving
between them never moves the rail), fills the Apps popover from
`services.json` (third-party apps, new tab; never reskinned), prerenders
same-origin pages on hover. `site/platform/search.js` is the search on every
page (homelab#523): work, ideas, apps and pages, opened from the bar or with
`/`, reading GitHub only once it is opened. A new first-party page goes in the rail on every
page and in that test. Status (homelab#526) opens with one sentence, everything is
working or what's down, over three rows of blocks: public sites, apps at home and
regular jobs. Under it: what to do when something is wrong, what's running,
backups, space left, the server's numbers and Claude sessions. The reading and
its words are `site/platform/health.js`, tested by `tests/health.test.mjs`; a new
job with a timestamp metric goes in its `JOBS` list.

**No container.** Caddy serves these files, the read-only routes and `/api/ask`,
which sends Claude an answer pressed on Home or Work (homelab#538;
`docker/proxy/Caddyfile`, the bare-domain block). It replaced Homepage, whose
look could only be changed by overriding its markup, which broke on its updates.

| Path | What it is | Served at |
|---|---|---|
| `site/index.html`, `app.css`, `app.js` | The page. | `/` |
| `site/platform/` | The shell's glue (`shell.js`, `shell.css`, `search.js`), the checks (`health.js`, `health.css`) and the cards with answers to press (`asks.js`, Home and Work) and the sections, lists and find box all four pages share (`page.css`). | `/platform/...` |
| `site/status/`, `site/architecture/` | The Status page and a redirect from the old Architecture address. | `/status/`, `/architecture/` |
| `tests/home-screenshots.mjs`, `tests/status-screenshots.mjs` | Draw each page with demo data and use its controls (needs Playwright). | |
| `tests/shell.test.mjs` | The shell is identical on all four pages (`node --test docker/dashboard/tests/shell.test.mjs`). | CI |
| `site/services.json` | Every third-party tile, in order, by section, plus the footer links. Also the Apps popover's list. | `/services.json` |
| `icons/` | The page's mark and every tile icon. [README](icons/README.md) | `/icons/...` |
| `assets/` | The design system: vendored tokens, components, shell, Homelab theme and fonts. [README](assets/README.md) | `/assets/...` |
| `.env` | Healthchecks id (see `.env.example`). Read by the proxy. | `/api/home.json` |

## Where the numbers come from

| On the page | Source |
|---|---|
| CPU, memory, network, uptime | node-exporter (`job="node"`), via `/api/prom/` |
| System disk, media drive | the Capacity dashboard's series: `host="docker-lxc"` `/` and `host="proxmox"` `/mnt/media` |
| Temperature | node-exporter hwmon: the CPU is chip `…00:18_3` (AMD k10temp), the SSD `nvme_nvme0` |
| Busiest and biggest apps, containers count, desktops Asleep/Running | cAdvisor |
| Up/Down and response time per tile | the blackbox probe named by the tile's `probe` |
| "What's on it" and "TB of movies and shows" | `homelab_media_folder_bytes`, written daily by `scripts/media-usage.sh` |
| Needs you, Being built | the Work page's `data.js` over the same GitHub route, so the lists match it |
| Ideas ready to move | `/api/ledger.json`, the Ideas page's own route |
| The sentence and the blocks | `site/platform/health.js`, the same reading as Status |

Prometheus is reachable on the LAN already; `/api/prom/` passes only GET
`/api/v1/query` and `/api/v1/query_range`, the two read endpoints.

A third-party app (Jellyfin, Grafana, the arrs) is a tile here and an entry in
the Apps popover, never a rail item, and opens in a new tab. A first-party
page is not a tile.

## Adding a tile

1. A site block in `docker/proxy/Caddyfile`.
2. A tile in `site/services.json`: `name`, `href` (`https://<name>.{domain}`),
   `icon`, a plain-words `desc`, and a `probe` that is a blackbox target in
   `docker/monitoring/prometheus/prometheus.yml` (or `container` for a
   scale-to-zero desktop, which must not be probed).
3. `./scripts/update-tile-icons.sh` to vendor the icon.

`scripts/check-dashboard.sh` (CI) fails if any of those is missing.

## Deploying a change

Files under `site/`, `icons/` and `assets/` are directory mounts into Caddy, so
a pull is the whole deploy. A Caddyfile or proxy compose change needs
`/deploy proxy`.
