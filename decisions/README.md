# Decisions (ADRs)

One screen per decision: what was decided, why, and what it replaced. The full
reasoning and the rejected alternatives live in the linked TSD in
[`docs/design/`](../docs/design/).

| ADR | Decision | TSD | Issue |
|---|---|---|---|
| [0001](0001-auto-deploy.md) | Deploy to CT 100 automatically after a merge, pull-based | [`tsd-auto-deploy.md`](../docs/design/tsd-auto-deploy.md) | #335 |
| [0002](0002-secure-gateway.md) | Expose endpoints only through one gateway: Access, tunnel, origin token checks | [`tsd-secure-gateway.md`](../docs/design/tsd-secure-gateway.md) | #360 |
| [0003](0003-alexa-assist.md) | Ask Home Assistant's Claude-powered Assist through a private Alexa skill, via the secure gateway | [`tsd-alexa-assist.md`](../docs/design/tsd-alexa-assist.md) | #363 |
| [0004](0004-sift-clip-review.md) | Brand the photo and clip review as Sift; one bar, a Filter sheet and select menus from the design system | [wireframe](https://claude.ai/artifact/T7ybSu1pAR4RkjL5qQDYzb) | #477 |
| [0005](0005-fewer-reports.md) | Fewer reports: no daily digest, warnings repeat daily, one script that runs without asking | in the ADR | #506 |
| [0006](0006-urgent-and-quiet-alerts.md) | Six urgent alerts in their own channel, the rest quiet, fewer rules | [spec](../docs/design/tsd-quiet-alerts.md) | #512 |
| [0007](0007-one-homelab-site.md) | One homelab site: the Homelab theme, five pages as tabs or a rail, one search on every page | [wireframe](https://claude.ai/artifact/JnHDn8Es4khxocPtdv8b3E) | #521, #523 |
| [0008](0008-no-architecture-page.md) | No Architecture page here: the public site has the drawings, Status has one picture of the homelab (no longer: 0009) | in the ADR | #528 |
| [0009](0009-no-bottom-menu.md) | No bottom menu on phones, no homelab picture on Status, the icon wears the theme | in the ADR | #533 |
| [0010](0010-sift-wears-the-theme.md) | Sift has no colors of its own: the Homelab theme, and its own mark in ink and lime | in the ADR | #537 |
| [0011](0011-answer-from-the-work-page.md) | A press on the Work page goes straight to Claude through a one-task key; merging never does | [preview](https://claude.ai/artifact/QQmCT73LE62cSEiQaW1Wem) | #538 |
