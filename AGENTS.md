# Homelab — Claude Code Context

## Hardware
- **Device:** GMKtec M5 Ultra
- **CPU:** AMD Ryzen 7 7730U (8c/16t) — CPU-only, no discrete GPU
- **RAM:** 16 GB DDR4
- **Storage:** 512 GB NVMe

## LXC Configuration

Planned Proxmox LXC container for Docker workloads:

| Parameter | Value |
|-----------|-------|
| RAM | 14 GB (limit) |
| vCPUs | 6 cores |
| Disk | 400 GB (thin-provisioned) |
| Disk bus | VirtIO |
| Network | VirtIO |
| OS | Debian (latest stable) |
| Privilege | Privileged container |
| Features | `nesting=1` (required for Docker-in-LXC) |

**Rationale:** LXC RAM is a limit, not a hard carve-out, and the disk is thin-provisioned, leaving host headroom on a 16 GB / 512 GB box.

## Disk

**CT 100's free-space number is optimistic, and by design.** The rootfs is
provisioned at 400 GB on a `pve/data` thin pool of roughly **348 GiB**, with
~16 GiB free in the VG — so the pool cannot auto-extend. The guest can believe
it has room the pool does not have, and the pool is the ceiling that actually
exists. `node_filesystem_avail_bytes` (and therefore `hl-disk-full` and
`hl-disk-filling`) measures the guest's view: treat every disk alert here as
arriving **later** than it should, never earlier.

The pool is watched by `hl-thinpool-full`, which fires above 80%, and
`scripts/health.sh` reports it on demand. Both read `pve_disk_usage_bytes` /
`pve_disk_size_bytes` with `id="storage/<node>/local-lvm"`, names confirmed
against the running exporter on 2026-10-10. If the exporter renames them, the
alert goes quiet without erroring, the same way the alert described at the top
of `rules.yml` did. `health.sh` printing "thin pool usage unknown" is what
reveals it.

**The pool does not get space back unless someone trims it.** When the guest
deletes a file, the pool still counts those blocks as used until they are
discarded, and Proxmox does not trim containers by itself. Image prunes and
log rotation free a lot, so the pool climbs even while the guest holds steady.
On 2026-10-10 the guest read 18% and the pool 52%, and one `pct fstrim 100`
brought the pool to 16%. The fix is a weekly cron job on the **Proxmox host**
(`pct` does not exist inside CT 100, so `install-cron.sh` cannot install it).
It runs at 05:00 Sunday, an hour after `repo-sync.sh` prunes images at 04:00,
so it hands back what the prune just freed. It lives in its own `/etc/cron.d`
file rather than root's crontab, so it can be written and checked with one
command and needs no editor. Installed on `m5` on 2026-10-10:

```bash
# on the Proxmox host. /etc/cron.d lines name the user, hence "root".
echo '0 5 * * 0 root /usr/sbin/pct fstrim 100 >/dev/null 2>&1' > /etc/cron.d/fstrim-ct100

cat /etc/cron.d/fstrim-ct100                                   # is it there?
journalctl -u cron --since "last sunday" | grep fstrim         # did it run?
```

If `health.sh` shows the pool well above the guest, check that file still
exists before looking for anything else. `crontab -l` will not show it.

```bash
# pve-exporter publishes no host port — ask it from inside the network.
docker exec prometheus wget -qO- \
  'http://pve-exporter:9221/pve?module=default&target=10.0.0.200' \
  | grep -i 'storage.*local-lvm'
```

**Cleanup no longer waits for the schedule.** `hl-disk-guard` on m5 (systemd
timer, every 10 min, `scripts/host/hl-disk-guard`) runs the safe prunes inside
CT 100 and then `pct fstrim 100` when the pool reaches 70% or the guest 75%,
at most once an hour. It never uses `image prune -a` and never touches
volumes. `hl-thinpool-full` and `hl-disk-full` are still the "not enough"
alert; `hl-disk-self-cleaned` reports a run. Installed by the `proxmox_host`
Ansible role (`diskguard.yml`).

**Three things grow. Two of them now have a ceiling** (a fourth, media, lives on its own drive):

- **Prometheus** — 30d (`--storage.tsdb.retention.time`), **Loki** — 30d
  (`retention_period`). Both are at steady state.
- **Images.** Every `docker compose pull` leaves the image it replaced on disk,
  untagged and unreferenced. Nightly auto-pull (added 2026-09-19) turned that
  into a ratchet. `repo-sync.sh` now runs `docker image prune -f` and a
  week-old `builder prune` after its pulls, and reports what it freed.
  **Never `image prune -a` on this box** — Sablier scales the Kali webtop to
  zero, so `-a` deletes a GB-scale image that has no container on it by design.
- **Media.** Jellyfin's library is on its own 5 TB drive, never the
  backup drive, and its mount point on CT 100 carries `backup=0` — otherwise the
  nightly vzdump tries to copy the library and fails. See
  `docs/design/tsd-backups-and-monitoring.md`, Phase 1 step 7.
- **Container logs.** `json-file` is Docker's default driver and its default
  max-size is *unlimited*; `restart: unless-stopped` means nothing truncates
  them either. Capped daemon-wide at 10m x 3 in `/etc/docker/daemon.json`
  (written by `bootstrap-docker.sh`), not per-stack, because the containers
  that need it most are the ones no compose file of ours starts. Shipping logs
  to Loki does **not** bound them: Alloy reads through the Docker API, which
  does not truncate what it reads.

**The log cap applies at container create time.** A daemon restart does not
retro-fit a running container, and neither does `docker compose restart` —
existing containers keep their unlimited driver and their existing log file
until they are **recreated**, and the file on disk survives even that. On a
box that predates the cap, the one-time apply is:

```bash
du -sh /var/lib/docker/containers/*/*-json.log | sort -h | tail
systemctl restart docker
for f in docker/*/docker-compose.yml; do docker compose -f "$f" up -d --force-recreate; done
```

`proxy` is on `HL_NO_AUTOHEAL` for a reason and a recreate of it takes the
household's DNS down for a few seconds — do it deliberately and verify with two
`dig`s, not one (see `.claude/commands/deploy.md`).

## Stack overview

| Service | Stack file | Network exposure |
|---------|-----------|-----------------|
| Proxmox VE | bare-metal hypervisor | Tailscale only (host mgmt) |
| Portainer | `docker/core/` | LAN + tailnet (`apps.home`) |
| PostgreSQL 16 | `docker/core/` | internal only (`127.0.0.1` + Docker network) |
| Prometheus | `docker/monitoring/` | LAN + tailnet |
| Grafana | `docker/monitoring/` | LAN + tailnet (`stats.home`) |
| node-exporter | `docker/monitoring/` | internal |
| cAdvisor | `docker/monitoring/` | internal |
| pve-exporter | `docker/monitoring/` | internal (Proxmox API) |
| postgres-exporter | `docker/monitoring/` | internal (+ `core_core`) |
| blackbox-exporter | `docker/monitoring/` | internal (+ `core`/`proxy`) |
| Loki | `docker/monitoring/` | internal (log store) |
| Alloy | `docker/monitoring/` | internal (log shipper). Also the OTLP receiver for Claude Code telemetry (homelab#466): `alloy:4318`, host port on 127.0.0.1 only (for `scripts/claude-relay-pull.sh`, which pulls cloud sessions from the `claude-relay` Worker), otherwise reached only through Caddy at `otel.$HOMELAB_DOMAIN` (bearer `CLAUDE_OTEL_TOKEN`, POST `/v1/metrics` + `/v1/logs` only, LAN + tailnet, never the tunnel) |
| assistant (Discord bot) | `docker/assistant/` | **outbound only** — no ports, no Caddy route |
| mcp-calendar | `docker/mcp-calendar/` | internal: no ports; reached from outside CT 100 only through Caddy at `mcp.$HOMELAB_DOMAIN/calendar/mcp` (same bearer token as Grafana MCP, LAN + tailnet). Read-only iCloud calendars via HA `GET /api/calendars/<entity>`, limited to `HA_CALENDARS`. Containers on `monitoring_monitoring` can reach it without the token. No public listener; cloud Claude reads it through the `life` Remote Control session (`scripts/life`) |
| actions-runner | `docker/actions-runner/` | **outbound only** — no ports, no Docker socket. Five ephemeral GitHub Actions runners for the PRIVATE repos only (driftwood, guidebook, sites, receipts, standby), so their jobs stop spending the shared Actions minutes (#430). Never add a public repo: its fork PRs would run here. One fine-grained token in its `.env` |
| Caddy | `docker/proxy/` | LAN + tailnet (`:80`, routes `*.home`) |
| AdGuard Home | `docker/proxy/` | LAN + tailnet (`:53` DNS, `dns.home`) |
| cloudflared | `docker/tunnel/` | **the only public listener**, outbound to Cloudflare; joins `gateway_edge` only, so it can reach the gateway and nothing else. Pinned, path normalization on, Protect with Access on every route. Off until `docker/tunnel/.env` exists; `scripts/gateway-off.sh` stops it |
| gateway (Caddy) + gateway-verifier | `docker/gateway/` | internal only: no ports, no internet (verifier has one egress network for Access's signing keys). Every route: Access JWT re-checked per route and identity (`forward_auth`), exact host/path/method, body limit, caller credentials stripped, upstream credential added. Hostnames/AUDs only in its `.env`. Watched by `gateway-watch.sh` and `access-log-poll.sh`. See `docs/runbook-gateway.md` |
| Sablier | `docker/desktops/` | internal (on-demand engine for desktops) |
| Kali webtop | `docker/desktops/` | LAN + tailnet (via Caddy, `kali.home`, on-demand). Outbound only through its own VPN (`kali-vpn` gluetun; Kali shares its namespace). Tools from `kali/packages.txt`, reinstalled at start. Terminal: `hl-kali-shell` |
| Home Assistant | `docker/homeassistant/` | LAN + tailnet: **host networking** (`:8123` direct, and via Caddy at `ha.$HOMELAB_DOMAIN`), for HomeKit/Matter/discovery. Reached by other containers as `host.docker.internal:8123`. Saves Blink clips to its volume; `scripts/blink-clips.sh` moves them into Jellyfin's library. |
| Matterbridge | `docker/matterbridge/` | **host networking** for Matter: UDP 5540 (LAN + tailnet, authenticated), mDNS 5353 (LAN), needs IPv6. Web UI on `127.0.0.1:8283` only, no Caddy route, opened over SSH. Offers HA entities labelled `Alexa` to an Echo |
| Jellyfin | `docker/jellyfin/` (running since 2026-10-11) | LAN + tailnet (via Caddy, `jellyfin.$HOMELAB_DOMAIN`) — **not** Cloudflare Tunnel; joins `proxy_proxy`; iGPU via `dev0`; library read-only on its own drive (`backup=0`) |
| TV guide (iptv-org/epg) | `docker/epg/` | internal (`epg:3000/guide.xml` and `epg:3000/playlist.m3u` on `proxy_proxy`, no route); XMLTV for Jellyfin's Live TV, built for the channels in its M3U playlists, plus those playlists cut to the channels whose streams answer; grabs nightly at 01:00, watched by `hl-epg-stale`, `hl-epg-empty` and `hl-epg-playlist-stale` |
| gluetun (Proton VPN) | `docker/downloads/` (built; waits on `/dev/net/tun` + key) | **no ports**; WireGuard tunnel out only; `/dev/net/tun` via `dev1`. Its network namespace is qBittorrent's only network |
| qBittorrent | `docker/downloads/` | LAN + tailnet (via Caddy, `torrent.$HOMELAB_DOMAIN` → `gluetun:8080`); inside gluetun's namespace, so offline whenever the VPN is |
| Sonarr / Radarr / Prowlarr | `docker/downloads/` | LAN + tailnet (via Caddy, `sonarr.` / `radarr.` / `prowlarr.`); join `proxy_proxy`; hardlink downloads into Jellyfin's library |
| icloudpd (iCloud Photos mirror) | `docker/photos/` (built 2026-10-25) | **outbound only**: no ports, no route; never `up`, run nightly by `scripts/photos-sync.sh` with `docker compose run`; writes `/media/photos/icloud` on the media drive (`backup=0`) |
| clipreview | `docker/clipreview/` | LAN + tailnet (via Caddy, `review.`); joins `proxy_proxy`; no ports. Review page for videos in the iCloud mirror (climb-judge verdicts for climbing clips; keep-in-iCloud / cold-storage and exact-duplicate grouping for the rest), styled with the dashboard's design tokens: mirror and `../dashboard/assets` mounted read-only, writes only `labels.csv`, `review-log.csv` and `video-review.csv` in `/root/climb-judge` (and reads `video-triage.csv` from `tools/photos/triage.py`, whose suggestions the page can accept in bulk); never deletes. `tools/photos/to-album.py` (Mac) turns its export into a Photos album |
| FlareSolverr | `docker/downloads/` | internal (`flaresolverr:8191` on `proxy_proxy`, no route); Prowlarr's Cloudflare-challenge solver, outside the VPN |
| Cleanuparr | `docker/downloads/` | LAN + tailnet (via Caddy, `cleanuparr.`); join `proxy_proxy`; removes fake/stalled/failed downloads via the *arr and qBittorrent APIs, whitelist in `docker/downloads/cleanuparr/whitelist.txt`; no media mount |
| Home page + platform shell | `docker/dashboard/` | LAN + tailnet only, at the bare `$HOMELAB_DOMAIN` (own A record); **no container**: Caddy serves `docker/dashboard/site` and read-only routes: `/api/prom/` (Prometheus `query` and `query_range` only, GET), `/api/graphql` (the Work page's GitHub route, same guards), `/api/ledger.json` (the Ideas ledger) and `/api/home.json`. **One origin for every first-party page (#461)**: `/` Home, `/work/`, `/ideas/`, `/architecture/`, `/status/`, all in the design system's platform shell (top bar + left rail, app-grid button for third-party apps). The shell is static markup, identical in each page (`docker/dashboard/tests/shell.test.mjs`, CI) plus `site/platform/shell.js`; design files vendored by `scripts/update-design-tokens.sh` (0.19.0). `work.`, `ideas.` and `/map` are 308 redirects. Tiles in `site/services.json` (third-party apps only), checked against the Caddyfile and probes by `scripts/check-dashboard.sh`. Replaced Homepage (#395) |
| Work page | `docker/work/` | LAN + tailnet only (via Caddy, at `$HOMELAB_DOMAIN/work/`; `work.` redirects); **no container**: Caddy serves `docker/work/site` and proxies `POST /api/graphql` to api.github.com with a fine-grained read-only token (`READ_GITHUB_TOKEN` in `docker/proxy/.env`, shared with Ideas). Open issues/PRs across the repos in ai-tools `fleet/board.yml`, status from fleet labels, read on every load; replaces the GitHub Projects board sync. Never the tunnel: private repos' issues |
| Fleet map | `scripts/fleet-map.sh` | LAN + tailnet only, at `$HOMELAB_DOMAIN/architecture/` (the Architecture page frames it from `/architecture/view/`; `/map` redirects); **no container**: nightly cron (05:40) shallow-clones the ten build repos with `READ_GITHUB_TOKEN` (needs Contents: Read), runs one pinned `driftwood scan` over all of them (`/architecture/view/all/`) and one per repo (`/architecture/view/<repo>/`, landing page at `/architecture/view/`), and swaps a `current` symlink under `/var/lib/homelab/fleet-map/www` (mounted into Caddy). A failed run keeps yesterday's map and sets `homelab_fleet_map_success 0`. Costs nothing (#442) |
| Phone status | `scripts/phone-status.sh` + `workers/phone-status` | Public Worker at `status.brignano.io/status` (Access Bypass), the only thing the iPhone widgets read. CT 100 pushes every 5 min with `PHONE_STATUS_TOKEN`; private repos go without titles; no container. Costs nothing (#457) |
| Claude relay | `workers/claude-relay` + `scripts/claude-relay-pull.sh` | Worker at `claude-relay.brignano.io` (Access Bypass; tokens are the lock) where cloud Claude Code sessions post OTLP. Push-only `PUSH_TOKEN` in the cloud env; CT 100 pulls every minute with `PULL_TOKEN` and replays into Alloy. D1 `claude-relay`, rows kept 3 days max. Free tier (#466) |
| Ideas page | `docker/ideas/` | LAN + tailnet only (via Caddy, at `$HOMELAB_DOMAIN/ideas/`; `ideas.` redirects); **no container**: Caddy serves `docker/ideas/site` (its layout is Work's `/work/app.css`) and answers `GET /api/ledger.json` by reading one file from the ledger's repo with the read-only token it shares with Work (`READ_GITHUB_TOKEN`; repo and path in `docker/proxy/.env`, never in git). Never the tunnel |

## Networking rules
- **Remote access:** the Proxmox host runs Tailscale as a subnet router advertising `10.0.0.0/24`, so tailnet devices reach the LXC and its services at `10.0.0.201`. (Tailscale runs on the host, not in the LXC. `/dev/net/tun` is passed in as `dev1` only for gluetun, `docker/downloads/`; Tailscale stays on the host.)
- **Domain:** `HOMELAB_DOMAIN` is `home.brignano.io`, so services are at `https://<name>.home.brignano.io` (e.g. `review.home.brignano.io`). Use real URLs in replies, not placeholders.
- **Service names (`*.$HOMELAB_DOMAIN`):** a real domain with real Let's Encrypt certificates. A single wildcard DNS record (`*.<base> → 10.0.0.201`, Cloudflare proxy **off**) covers every service; Caddy routes by Host header. **These are not public** — the name resolves publicly but the address is private, so only LAN/tailnet devices can reach it. Certificates come via the ACME **DNS-01** challenge (Caddy writes a TXT record to the zone), so no inbound connection is ever needed. Adding a service needs only a Caddyfile block — the wildcard already covers it.
- **Legacy `*.home`:** still served, now as redirects to the real names. AdGuard keeps the `*.home → 10.0.0.201` rewrites for these; once nothing uses them, both can go. AdGuard itself stays for ad blocking and as the tailnet resolver.
- **Port bindings:** admin UIs and the metrics services (Portainer, Grafana, Prometheus) bind to all interfaces — reachable over LAN + tailnet, **not** public. Home Assistant runs on **host networking** (HomeKit/discovery need LAN multicast), so its `:8123` is on all interfaces too; hand out `ha.$HOMELAB_DOMAIN`, not the plain-HTTP port. Matterbridge is host-networked for the same reason, but its web UI binds to `127.0.0.1` only: it can install npm packages as root and authenticates by client IP, so behind Caddy one login would unlock it for everyone (`docker/matterbridge/README.md` → "The web UI"). PostgreSQL stays on `127.0.0.1` (apps reach it over the internal Docker network).
- **Public access:** only through the secure gateway (#362, [`docs/runbook-gateway.md`](docs/runbook-gateway.md)): Cloudflare Access → tunnel → `cloudflared` (Protect with Access) → `docker/gateway/` (verifier, exact routes) → one upstream with its own least-privilege credential. Private (LAN, tailnet, the `life` Remote Control session) stays the first choice; a new endpoint follows the runbook's checklist and nothing else. Never budget, admin UIs, media, Matterbridge or Kali (CI denylist). Hostnames are random first-level names under `brignano.io`, kept in `docker/gateway/.env`, never in this public repo. **Not for Jellyfin:** Cloudflare's terms require non-Enterprise plans to use paid products (Stream) to serve video through its network. Whether a personal tunnel counts is disputed, but enforcement would land on the account that also serves `life` and `hoststats`. Jellyfin is reached over Tailscale like every other service here. `cloudflared` joins only `gateway_edge` (it used to join `core_core` and `ai_ai`); a tunnel route to anything but `http://gateway:8080` does not resolve. The calendar MCP is not public.

## No local model (since 2026-11)

Ollama and Open WebUI were removed after the Duet trial: chat happens in Claude,
and nothing on the box needed the 3B any more. The digest is rendered by code.
If a local model ever comes back, the hard-won tuning (pin `num_thread 4` in a
Modelfile, never send it per request, one generation at a time) is in git
history under `docker/ai/` and the old "Ollama / AI tuning" section here.

## Host config is code

The Proxmox host and CT 100's own config are described in
[`ansible/`](ansible/README.md): apt sources, packages, Tailscale, drive
mounts, the vzdump job and hook, cron files on m5, and `pct config 100`. A
plain run changes nothing that restarts a service and **reports** CT 100 drift
instead of fixing it. Anything done by hand on m5 (`pct set`, a new
`/etc/cron.d` file, a package) belongs in a role or `group_vars/all.yml` in the
same change, or the next run flags it and the next rebuild loses it. What to do
when hardware is lost is [`docs/runbook-rebuild.md`](docs/runbook-rebuild.md).

## Repo conventions
- Each Docker stack lives in its own `docker/<name>/` directory with its own `docker-compose.yml` and `.env.example`.
- Never commit `.env` files — only `.env.example` with placeholder values.
- Secrets that must exist use `${VAR:?required}` syntax so Compose fails loudly if unset.
- Document every significant change in `docs/setup-log.md` using the template at the top of that file.
- New services default to `127.0.0.1:<port>` bindings. Bind to all interfaces only when the service must be reached over LAN/tailnet, and prefer fronting it with Caddy for a `*.home` name rather than exposing a raw port.
- **Anything with a visual choice in it follows [brignano/design](https://github.com/brignano/design)** — never pick a colour. The rules for icons, favicons, the app manifest, tile icons and design tokens are in [`.claude/skills/dashboard-visuals/SKILL.md`](.claude/skills/dashboard-visuals/SKILL.md); read it before touching `docker/dashboard/` or adding a service tile.
- **Docs vs. design specs:** `docs/` holds operational/reference docs (`setup-log.md`, strategy, runbooks — *how the system works now*). Design specs/TSDs live in `docs/design/` (`tsd-*.md`, all lifecycle stages — the `Status:` field tracks maturity; files are not moved when shipped). Homelab-specific specs live here, not in the `ideas` repo (which is greenfield products/apps only).

## Alerting

**Nothing that runs on CT 100 can tell you CT 100 is down.** Grafana and the
assistant bot both live on the machine they watch, so a dead host is silent.
That gap is closed from outside by `scripts/heartbeat.sh` — a dead man's switch
that pings Healthchecks.io from cron, so *silence* is the signal. See
[`docs/design/tsd-alerting-off-box.md`](docs/design/tsd-alerting-off-box.md).

- `#alerts` in Discord is fed by **webhooks only** (Grafana + Healthchecks),
  never by the assistant bot — routing through the bot would reintroduce the
  dependency the design removes. It is for red and amber only: a script's green
  report goes through `discord_webhook` in `scripts/deploy-common.sh`, which
  sends it to `#deploys` (`DISCORD_REPORT_WEBHOOK`) when that is set.
- **Anything scheduled needs a dead man's switch, including the scheduler.** A
  job that only speaks when something is wrong cannot report never having run.
  Ping Healthchecks through `scripts/healthchecks.sh`, write results through
  `scripts/metrics.sh`, and install the schedule with `scripts/install-cron.sh`.

The rest — arming a ping URL, metrics, dashboards, probes, grouping, the
`summary` annotation, how Discord renders a message — is in
[`.claude/skills/alerting/SKILL.md`](.claude/skills/alerting/SKILL.md). Read it
before adding or changing an alert, probe, dashboard, metric or scheduled job.

## Config mounts

**A config bind-mounted as a single file needs the container *recreated*, not
restarted or reloaded.** Docker pins a file mount to an inode at container
creation, and git replaces files rather than editing them, so after a
`git pull` the container is mapped to the old unlinked copy — and a reload
returns 200 while changing nothing. Use
`docker compose up -d --force-recreate <svc>`. Mounting a whole *directory*
avoids this (that is why `grafana/provisioning/` only needs a restart), so
prefer a directory mount for new config where the directory holds no secrets.

**A directory mount fixes the inode problem and nothing else — the process
still has to be replaced.** Compose decides recreates by hashing the *service
definition*; bytes behind a mount are not in that hash and cannot be, so
`up -d` on a pinned image with an unchanged compose file exits 0 having
replaced nothing. Whether that matters depends on when the service reads the
files: Grafana and Homepage read theirs once at boot, so a change is invisible
until the container restarts. Homepage is the sharpest case — Next.js
enumerates `/app/public` *once at startup* (`setupFsCheck`; the refresh path
is behind `if (opts.dev)`) and matches every later request against that frozen
list, so a **new filename** under `docker/dashboard/icons/` is a 404 no matter
how current the mount is, while an edit to a file already there is served
fine. That is how the dashboard's mark shipped, passed CI and was never served
once. (Homepage was retired in #395: Caddy now serves the home page from
directory mounts, so its files are live on pull.) Ask what reads the file and when, not just how it is mounted.

## The assistant bot

How Otto works (`guild.yml`, the digest) and the two
rules for extending it are in
[`.claude/skills/assistant-bot/SKILL.md`](.claude/skills/assistant-bot/SKILL.md).

## Planned / proposals (not yet deployed)
- [`docs/design/tsd-backups-and-monitoring.md`](docs/design/tsd-backups-and-monitoring.md) — backups + restore testing + job monitoring. **🚧 Phases 0–1 running.** Since 2026-10-11 a nightly 02:30 `vzdump` images all of CT 100 (every volume and `.env`) to the 2 TB LUKS drive on the host, verified with `zstd -t` and watched by Healthchecks. ⚠️ **That copy is on the same desk as the original** — fire, theft or a surge takes both — and it has **never been restored** (the drill, Phase 1 step 6, is still to do). Offsite (restic → B2, Phase 2) is built and waits on the B2 account. The media drive is `backup=0` and has no copy by design.
- [`docs/design/tsd-jellyfin.md`](docs/design/tsd-jellyfin.md) — **✅ deployed 2026-10-11.** Running in `docker/jellyfin/` with VA-API transcoding (verified ~40x real time); library on the 5 TB drive at `/media` (`backup=0`). It still refuses to start without the GPU and the media drive, on purpose.
- [`docs/design/tsd-media-downloads.md`](docs/design/tsd-media-downloads.md) — **🚧 built 2026-10-11** in `docker/downloads/`: gluetun (Proton VPN, port forwarding) with qBittorrent inside its namespace, plus Sonarr, Radarr and Prowlarr hardlinking into Jellyfin's library. **Never restart or recreate gluetun alone**: qBittorrent keeps the dead namespace and loses its network; recreate the stack. Steps: `docker/downloads/README.md`.
- [`docs/design/tsd-photo-library.md`](docs/design/tsd-photo-library.md) — **🚧 Phase 1 built 2026-10-25, not deployed** (`docker/photos/README.md`). A nightly, download-only `icloudpd` mirror of iCloud Photos onto the 5 TB drive (the second copy; iCloud stays primary and offsite), plus a Mac-side cleanup that reads Apple's own quality scores and *proposes* deletions into review albums. No script ever deletes a photo. The first sync is held under a monthly download budget (`PHOTOS_MONTHLY_BUDGET_GB`) because the lab is still on Xfinity.
- [`docs/design/tsd-self-healing-remediation.md`](docs/design/tsd-self-healing-remediation.md) — **🚧 first remediations shipped 2026-10-31**: verified nightly restarts in repo-sync, scheduled prune + fstrim, the backup-drive watchdog on m5. Hung-container restart (#252), threshold disk cleanup (#253) and deploy rollback (#254) are open.
- [`docs/design/tsd-personal-assistant.md`](docs/design/tsd-personal-assistant.md) — **✅ watch lane running; act lane retired 2026-11-23 (#366).** Calendar, mail metadata, lead/starred counts and Home Assistant states in the daily digest, rendered by code with no model (`docker/assistant/README.md` → "Today", `docker/homeassistant/README.md`). The concierge (`#ask`, Claude via the API, with approval-gated writes, #memory, follow-ups and the brief/review) was removed so the assistant costs nothing; Claude Duet does that job.

## Where code changes happen

**Never edit, commit or build in the repo checkout on CT 100.** The box has no
git credentials, so a commit made there cannot be pushed and gets stranded.
Make every change in a normal clone (branch, push, PR, merge), then on CT 100
only `git pull` (fast-forward) and deploy. Work on the box is limited to
diagnosing, running commands and jobs, and creating data folders. Leave no local
commits, branches or stashes behind on the box; if one appears, export it to the
clone and delete it. `git push` and `gh pr create` fail on the box (no
credentials, and `gh` is not installed there).

## Custom commands
These slash commands are available in `.claude/commands/`:

| Command | Purpose |
|---------|---------|
| `/deploy` | Pull onto CT 100 and make the containers match, including the ones `up -d` leaves on stale config |
| `/preflight` | Check `.env`, required vars, networks and Tailscale before bringing a stack up |
| `/bootstrap-stack` | Bring every stack up in dependency order |
| `/new-service` | Scaffold a new Docker Compose stack |
| `/log-entry` | Write a dated entry to docs/setup-log.md |
| `/debug-container` | Diagnose a failing or unhealthy container |
| `/expose-service` | Add a service to the Cloudflare Tunnel config |

Rules that only matter for some tasks live in `.claude/skills/` rather than
here, so they load when the task needs them instead of in every session. Claude
picks them up from their descriptions; any other agent should open the file
when the task matches.

| Skill | Read it when |
|-------|--------------|
| [`alerting`](.claude/skills/alerting/SKILL.md) | Adding or changing an alert, probe, dashboard, textfile metric or scheduled job |
| [`dashboard-visuals`](.claude/skills/dashboard-visuals/SKILL.md) | Touching `docker/dashboard/`, an icon, a colour, or any visual choice |
| [`assistant-bot`](.claude/skills/assistant-bot/SKILL.md) | Touching `docker/assistant/` or the digest |
| [`home-assistant`](.claude/skills/home-assistant/SKILL.md) | Touching `docker/homeassistant/` or `docker/matterbridge/`, adding a smart-home device, automation or dashboard card, or any HA, Alexa or Echo question |
| [`media-stack`](.claude/skills/media-stack/SKILL.md) | Touching `docker/downloads/`, `docker/jellyfin/` or `docker/epg/`, or any download, queue, playback, casting or skip-credits question |

Subagents live in `.claude/agents/`. They run in their own context and hand back
a report:

| Agent | Use it |
|-------|--------|
| [`invariants-reviewer`](.claude/agents/invariants-reviewer.md) | Before pushing a change to `docker/`, `scripts/`, `grafana/` or Caddy config. Read-only: runs the fast CI checks, then checks the diff against the rules above and in the skills, and lists what the deploy will need beyond `git pull` |

`/deploy` detects which containers are serving a stale single-file bind mount
rather than naming them, because a hardcoded recreate list is a second copy of
something Docker already knows — and one was got wrong within a day of being
written, in a way that would have paged `#alerts` about the house having no DNS.

[`scripts/deploy-plan.sh`](scripts/deploy-plan.sh) applies the same reasoning to
the *treatment*: given the pulled range it prints which stacks need `--build`,
which need a Grafana restart, which need a recreate, and what needs a human.
Given no argument it asks Docker instead — each container's start time against
the mtime of the files it reads — which is the answer when the pull already
happened and nothing recorded where it started. It reports; it never deploys.
`deploy-plan.sh --machine <rev>` prints the same plan one action a line, which is
what auto-deploy acts on.

## Who runs the deploy

**Usually nobody: CT 100 deploys itself.**
[`scripts/auto-deploy.sh`](scripts/auto-deploy.sh) runs every 5 minutes from
cron, pulls what merged to `main`, deploys it from `deploy-plan.sh --machine`,
verifies with the same `verify_stack` repo-sync heals with
([`scripts/deploy-common.sh`](scripts/deploy-common.sh)), and posts the result
to Discord. It is pull-based: nothing reaches into the box. It never touches
`HL_NO_AUTOHEAL` stacks (`proxy`, `matterbridge`), a stopped stack, a stack
whose `.env` lacks a new `.env.example` key, a stack that joins an external
network nobody has created yet (its owning stack is not up), or the Proxmox
host. Those, and
any failure, come to Discord with the exact `/deploy` line. A failed commit
alerts once and is not retried; a revert PR is the rollback, except that a stack on
`HL_ROLLBACK_STACKS` (stateless: `clipreview epg mcp mcp-calendar`) is put back on
its last good version by itself. Pause it with
`touch /var/lib/homelab/auto-deploy.pause` or `HL_AUTOHEAL=no`. Design:
[`docs/design/tsd-auto-deploy.md`](docs/design/tsd-auto-deploy.md). So a PR's
`## Deploy` section says which stacks auto-deploy will pick up and what, if
anything, still needs `/deploy`.

**When it doesn't, Claude does, not me.**
CT 100 is connected to Claude as a Remote Control
device ("docker (homelab)", folder `/root/homelab`). When a merged change
needs more than auto-deploy will do (see above), or auto-deploy reported a
failure, the cloud session starts a Remote Control session there and runs
`/deploy` itself, then reports the result. Do not hand me
`ssh` + commands for CT 100; that is the job this connection exists for.

- [`.claude/settings.json`](.claude/settings.json) pre-approves the read-only
  checks and the `up -d` / `restart` / `deploy-plan.sh` steps `/deploy` uses, so
  the session on the box does not stop to ask for each one. `git push`, volume
  deletes and prunes are denied there outright.
- **Still mine to confirm:** a recreate of `proxy` (AdGuard + Caddy, see
  `/deploy` → Safety), which `settings.json` routes to an `ask`, and anything on
  the Proxmox host itself, which Remote Control on CT 100 cannot reach. The
  host patches itself instead: Debian security updates through
  unattended-upgrades and Tailscale through `--auto-update`, both set by
  Ansible (`proxmox_host` role).
- Remote Control asks me once per session before it starts. That one tap is the
  only confirmation an ordinary deploy should need.

## Agent fleet

Homelab's backlog is worked by agents under the fleet standard in
[`brignano/ai-tools` `fleet/README.md`](https://github.com/brignano/ai-tools/blob/main/fleet/README.md).
Issues are specs. Any open issue that isn't held (see "Ready by default" in the
standard) is ready for an agent. Every builder PR touching
`docker/`, `scripts/`, `grafana/` or Caddy runs `invariants-reviewer` first, and
"Who runs the deploy" above still governs what happens after merge. The Work page
(`docker/work`) shows the backlog live and refreshes itself every 2 minutes; there is no
Fleet board sync any more (#420, ai-tools#126).

## How to help me
- When adding a new service, follow the existing stack pattern: separate directory, `.env.example`, `127.0.0.1` port bindings by default (open to all interfaces + a Caddy `*.home` route only if it needs LAN/tailnet access), named volume, restart policy.
- When I describe a problem with a container, check `docker logs`, `docker inspect`, and the compose file before suggesting fixes.
- When writing setup log entries, use the template in `docs/setup-log.md` and today's date.
- Prefer `docker compose` (v2) over `docker-compose` (v1).
- Don't suggest exposing admin services (Portainer, Grafana, PostgreSQL) via Cloudflare Tunnel.

## Token usage rules

- Prefer reading only the smallest relevant files before proposing changes.
- Do not scan the whole repo unless explicitly asked.
- Summarize findings before making large edits.
- For broad repo questions, first inspect README.md, AGENTS.md, and docs/setup-log.md.
- Before starting a large task, produce a short plan and list the files likely needed.
- Avoid repeated full-file reads when a targeted grep/search is sufficient.