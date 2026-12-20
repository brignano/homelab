// Architecture — the nightly Driftwood map in a full-height frame (homelab#461).
// The map itself is /architecture/view/ (scripts/fleet-map.sh writes it; Caddy
// serves its `current` folder there). Before the first night's run there is
// nothing to show, so ask first and say so plainly instead of framing a 404.
'use strict';
fetch('/architecture/view/', { method: 'HEAD', cache: 'no-store' })
  .then(r => { if (!r.ok) throw new Error(String(r.status)); document.getElementById('map').hidden = false; })
  .catch(() => { document.getElementById('empty').hidden = false; });
