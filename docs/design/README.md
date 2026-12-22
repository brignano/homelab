# Design specs (TSDs)

Technical Spec Documents for the homelab — one `tsd-*.md` per design.

**Convention:**
- This folder holds **all** TSDs regardless of lifecycle. The `Status:` field at the top of each doc tracks maturity (draft → parked → approved → shipped). Files are **not** moved when shipped — a TSD stays the permanent design record (rationale + rejected alternatives).
- Operational/reference documentation (how the system works *now* — `setup-log.md`, strategy, runbooks) lives in `docs/`, not here.
- These are homelab-specific specs. Greenfield product/app/business ideas live in the separate `ideas` repo.

| TSD | Status |
|-----|--------|
| [`tsd-proxy-memorable-names.md`](tsd-proxy-memorable-names.md) | ✅ approved / shipped — names via Caddy (the `*.home` names and AdGuard were removed 2026-12-22, #510) |
| [`tsd-on-demand-desktops.md`](tsd-on-demand-desktops.md) | on-demand Kali webtop via Sablier |
| [`tsd-backups-and-monitoring.md`](tsd-backups-and-monitoring.md) | 🚧 Phases 0–1 running — nightly vzdump of CT 100 to the 2 TB drive since 2026-10-11; offsite (restic → B2) nightly since 2026-10-26. Steps: [`runbook-backups.md`](../runbook-backups.md) |
| [`tsd-jellyfin.md`](tsd-jellyfin.md) | ✅ deployed 2026-10-11, GPU transcoding verified — Jellyfin in CT 100 with iGPU (VA-API) transcoding, library on the 5 TB drive (`backup=0`), LAN + tailnet only |
| [`tsd-media-downloads.md`](tsd-media-downloads.md) | 🚧 built, not deployed — qBittorrent inside a Proton VPN (gluetun) namespace, Sonarr/Radarr/Prowlarr hardlinking into Jellyfin's library |
| [`tsd-photo-library.md`](tsd-photo-library.md) | 🚧 Phase 1 built — local read-only mirror of iCloud Photos + a cleanup that proposes deletions into review albums |
| [`tsd-self-healing-remediation.md`](tsd-self-healing-remediation.md) | 🚧 first remediations shipped — verified nightly restarts, scheduled disk reclaim, backup-drive watchdog; hung containers, threshold cleanup and rollback in #252–#254 |
| [`tsd-real-domain-private-tls.md`](tsd-real-domain-private-tls.md) | ✅ approved / shipped — real domain + real certs via DNS-01, still unreachable from the internet |
| [`tsd-alerting-off-box.md`](tsd-alerting-off-box.md) | ✅ approved / shipped — alerting that survives the box going down (Discord webhook + Healthchecks dead man's switch) |
| [`tsd-local-llm-discord-jobs.md`](tsd-local-llm-discord-jobs.md) | ⛔ retired — the local model went 2026-11-23 (#406), the digest and its bot 2026-12-22 (#506) |
| [`tsd-ai-homelab-assistant.md`](tsd-ai-homelab-assistant.md) | 🗄 shelved — open-ended telemetry querying; its canned-summary half shipped in `tsd-local-llm-discord-jobs.md` |
| [`tsd-personal-assistant.md`](tsd-personal-assistant.md) | ⛔ retired for Claude Duet — act lane (`#ask`) 2026-11-23 (#366), digest 2026-12-22 (#506) |
| [`tsd-dependency-updates.md`](tsd-dependency-updates.md) | ✅ approved / shipped — image staleness watchdog, auto-pull split by blast radius, Renovate on `proxy` |
| [`tsd-quiet-alerts.md`](tsd-quiet-alerts.md) | ✅ approved 2026-12-22 — six urgent alerts in their own channel, the rest daily, the nightly report only when something changed (#512) |
| [`tsd-auto-deploy.md`](tsd-auto-deploy.md) | 🚧 built — deploy to CT 100 within ~10 min of a merge, pull-based (#335) |
| [`tsd-secure-gateway.md`](tsd-secure-gateway.md) | built — one secure gateway for every public endpoint (Access + tunnel + origin checks) (#360, #362; runbook `docs/runbook-gateway.md`) |
| [`tsd-alexa-assist.md`](tsd-alexa-assist.md) | accepted 2026-11-09 — ask Home Assistant's Claude-powered Assist through a private Alexa skill; first endpoint on the secure gateway (#363, needs #362) |
