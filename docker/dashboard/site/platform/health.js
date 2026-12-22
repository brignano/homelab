// The box's health, read once for Home and Status so the two never disagree
// (homelab#526). A classic script like work-data.js: everything hangs off the
// global `Health`. The only calls are the read-only Prometheus route
// (/api/prom/api/v1/query, GET) and /services.json for the apps' names.
//
//   Health.read()        -> { sites, apps, jobs, offsite, internet, at }
//   Health.headline(h)   -> the page's one sentence
//   Health.rack(h)       -> the three rows of blocks, one block per thing
//
// Every item is { name, state, note }. State is one of up, slow, nap (off on
// purpose), late (a job that missed its time), down, unknown.
'use strict';

globalThis.Health = (() => {
  const SLOW_S = 1;    // answers, but takes longer than this: slow
  const H = 3600, D = 24 * H;
  // The jobs that leave a timestamp: name, metric, how old it may get, and for
  // some a success metric. Every job "A job stopped running" alerts on
  // (rules.yml, hl-job-stale) is here with the alert's own limit; the tests
  // keep the two equal. Offsite backup and Photo sync have alerts of
  // their own, or none, so their limits are set here.
  const JOBS = [
    ['Auto-deploy', 'homelab_auto_deploy_timestamp_seconds', H / 2],
    ['Offsite backup', 'homelab_offsite_timestamp_seconds', 30 * H, 'homelab_offsite_success'],
    ['Photo sync', 'homelab_photos_timestamp_seconds', 2 * D, 'homelab_photos_success'],
    ['Photo previews', 'homelab_photos_previews_timestamp_seconds', 3 * D, 'homelab_photos_previews_success'],
    ['Repo sync', 'homelab_repo_sync_timestamp_seconds', 26 * H, 'homelab_repo_sync_success'],
    ['TV guide', 'homelab_epg_guide_timestamp_seconds', 30 * H],
    ['TV channel list', 'homelab_epg_playlist_timestamp_seconds', 30 * H],
    ['Drive health', 'homelab_smart_check_timestamp_seconds', 36 * H],
    ['Drive temperature', 'homelab_drive_temp_check_timestamp_seconds', H],
    ['Drive watchdog', 'homelab_drive_watchdog_timestamp_seconds', H / 2],
    ['Disk guard', 'homelab_disk_guard_timestamp_seconds', 45 * 60],
  ];
  // Repo sync stamps every run. Offsite and the photo jobs keep the time of the
  // last run that worked, and have none until there is one.
  const STAMPS_FAILURES = new Set(['Repo sync']);
  // Probes that are not a tile on the home page.
  const NAMES = {
    'http://prometheus:9090/-/healthy': 'Prometheus', 'http://loki:3100/ready': 'Logs', 'http://caddy/health': 'Front door',
    gluetun: 'Download VPN', flaresolverr: 'FlareSolverr', 'home-assistant via caddy': 'Home Assistant, by its address', homelab: 'This site, by its address',
  };
  const QUERY = {
    ok: 'probe_success', secs: 'probe_duration_seconds',
    off: 'homelab_container_running{required="no"} == 0',
    // The name is carried as a label: a plain regex match keeps it in __name__.
    jobs: '{__name__=~"' + JOBS.flatMap((j) => [j[1], j[3]]).filter(Boolean).join('|') + '"}',
    running: 'container_last_seen{name!=""} > time() - 120',
  };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  async function prom(query) {
    const r = await fetch('/api/prom/api/v1/query?query=' + encodeURIComponent(query), { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('Prometheus answered ' + r.status);
    return (await r.json()).data.result.map((x) => ({ m: x.metric, v: +x.value[1] }));
  }
  // "today, 3:31 AM", "4 min ago", "Dec 20".
  function when(sec, now = Date.now() / 1000) {
    const age = Math.max(0, now - sec), at = new Date(sec * 1000), today = new Date(now * 1000);
    if (age < 90) return 'just now';
    if (age < 5400) return Math.round(age / 60) + ' min ago';
    const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    if (at.toDateString() === today.toDateString()) return 'today, ' + time;
    if (at.toDateString() === new Date(now * 1000 - 864e5).toDateString()) return 'yesterday, ' + time;
    return at.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  // Pure, so the tests can feed it: raw query results in, lists out.
  function shape(raw, services, now = Date.now() / 1000) {
    const tiles = services ? services.sections.flatMap((s) => s.tiles) : [];
    const tileName = Object.fromEntries(tiles.filter((t) => t.probe).map((t) => [t.probe, t.name]));
    const key = (m) => m.job + '|' + m.instance;
    const secs = new Map(raw.secs.map((r) => [key(r.m), r.v]));
    const off = new Set(raw.off.map((r) => r.m.container));
    const item = (r) => {
      const s = secs.get(key(r.m));
      const state = r.v !== 1 ? (off.has(r.m.service) ? 'nap' : 'down') : s > SLOW_S ? 'slow' : 'up';
      return {
        name: tileName[r.m.instance] || NAMES[r.m.instance] || NAMES[r.m.service] || r.m.service || String(r.m.instance).replace(/^https?:\/\//, '').replace(/[:/].*$/, ''),
        state, probe: r.m.instance,
        note: state === 'nap' ? 'Asleep' : state === 'down' ? 'Down' : s == null ? '' : Math.round(s * 1000) + ' ms',
      };
    };
    const byName = (a, b) => a.name.localeCompare(b.name);
    const dns = raw.ok.filter((r) => /dns/.test(r.m.job));
    const sites = raw.ok.filter((r) => r.m.job === 'blackbox-public').map(item).map((x) => ({ ...x, href: x.probe })).sort(byName);
    // Home Assistant down is one thing down, not two: its probe through Caddy
    // can only fail with it. The alert drops it the same way.
    const haDown = raw.ok.some((r) => r.m.job === 'blackbox' && r.m.service === 'home-assistant' && r.v !== 1);
    const apps = raw.ok.filter((r) => r.m.job !== 'blackbox-public' && !/dns/.test(r.m.job) && !(haDown && r.m.job === 'blackbox-ha-caddy')).map(item);
    // Desktops that wake when opened have no probe: asleep is their normal.
    for (const t of tiles.filter((x) => x.container)) {
      const run = raw.running.some((r) => r.m.name === t.container);
      apps.push({ name: t.name, state: run ? 'up' : 'nap', note: run ? 'Running' : 'Asleep' });
    }
    apps.sort(byName);
    const metric = Object.fromEntries(raw.jobs.map((r) => [r.m.__name__, r.v]));
    // A job with no metric at all is not set up here, so it is left out rather
    // than called late. A failed one may have no time (see above).
    const jobs = JOBS.filter(([, ts, , ok]) => metric[ts] > 0 || (ok && metric[ok] === 0)).map(([name, ts, max, ok]) => {
      const at = metric[ts] > 0 ? metric[ts] : null, failed = ok && metric[ok] === 0, late = !failed && now - at > max;
      const note = failed ? (!at ? 'Failed, no record of a good run' : STAMPS_FAILURES.has(name) ? 'Failed ' + when(at, now) : 'Failed, last worked ' + when(at, now)) : (late ? 'Late, last ran ' : '') + when(at, now);
      return { name, state: failed ? 'down' : late ? 'late' : 'up', at, note };
    });
    return { sites, apps, jobs, offsite: jobs.find((j) => j.name === 'Offsite backup') || null, internet: !dns.length || dns.some((r) => r.v === 1), at: now };
  }

  let services = null;
  async function read() {
    const keys = Object.keys(QUERY);
    const [svc, ...res] = await Promise.allSettled([services || fetch('/services.json').then((r) => r.json()), ...keys.map((k) => prom(QUERY[k]))]);
    if (svc.status === 'fulfilled') services = svc.value;
    // Response times only add detail. Without any of the others the page could
    // say all is well when it isn't, or call a sleeping app down.
    const lost = res.find((r, i) => r.status === 'rejected' && keys[i] !== 'secs');
    if (lost) throw lost.reason;
    if (!res[0].value.length) throw new Error('Prometheus has no checks yet');
    return shape(Object.fromEntries(keys.map((k, i) => [k, res[i].value || []])), services);
  }

  const bad = (h) => [...h.sites, ...h.apps].filter((x) => x.state === 'down');
  const lateJobs = (h) => h.jobs.filter((x) => x.state === 'down' || x.state === 'late');
  function headline(h) {
    if (!h.internet) return 'The internet is down.';
    const d = bad(h), l = lateJobs(h);
    // Short enough for a headline: driftwood.brignano.io is "driftwood" here.
    if (d.length === 1) return d[0].name.replace(/^([^.]+)\.brignano\.io$/, '$1') + ' is down.';
    if (d.length) return d.length + ' things are down.';
    if (l.length === 1) return l[0].name + (l[0].state === 'late' ? ' is late.' : ' failed.');
    if (l.length) return l.length + ' jobs need a look.';
    return 'Everything is working.';
  }
  // "9 up", "8 up, 1 slow", "14 up, 1 asleep", "1 of 9 down".
  function count(list, kind) {
    const n = (s) => list.filter((x) => x.state === s).length;
    const off = n('down') + n('late');
    if (kind === 'jobs') return off ? off + ' of ' + list.length + (off === 1 ? ' needs a look' : ' need a look') : list.length + ' on time';
    return n('down') ? n('down') + ' of ' + list.length + ' down' : [n('up') + ' up', n('slow') ? n('slow') + ' slow' : '', n('nap') ? n('nap') + ' asleep' : ''].filter(Boolean).join(', ');
  }
  const GROUPS = [['sites', 'Public sites'], ['apps', 'Apps at home'], ['jobs', 'Regular jobs']];
  function rack(h) {
    return GROUPS.map(([k, title]) => {
      const list = h ? h[k] : [], trouble = list.some((x) => x.state === 'down' || x.state === 'late');
      return '<a class="unit" href="/status/#' + k + '"><span><b>' + title + '</b><span' + (trouble ? ' class="bad"' : '') + '>' + (h ? count(list, k) : '…') + '</span></span>'
        + '<span class="blocks" aria-hidden="true">' + (h ? list.map((x) => '<i class="' + x.state + '" title="' + esc(x.name + (x.note ? ', ' + x.note : '')) + '"></i>').join('') : '<i class="unknown"></i>') + '</span></a>';
    }).join('');
  }
  // A phone reopened hours later still shows its last reading: too old to trust.
  const old = (h) => Date.now() / 1000 - h.at > 180;
  return { read, old, shape, headline, rack, count, bad, lateJobs, when, GROUPS, JOBS };
})();
