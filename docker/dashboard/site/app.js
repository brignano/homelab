// Home page — the landing page at the bare homelab domain (homelab#395), the
// first page of the platform shell (homelab#461).
//
// Plain files served by Caddy; no container. Every number comes from four
// read-only routes on this same origin (docker/proxy/Caddyfile):
//   /api/prom/api/v1/query(_range)  Prometheus: node-exporter, cAdvisor,
//                                   blackbox probes, media-usage.sh
//   /api/graphql + /work-data.js    the Work page's own GitHub reads and
//                                   status rules, so the totals match it
//   /api/ledger.json                the Ideas page's ledger, for its count
//   /api/home.json                  Healthchecks project
// and the tile list in services.json beside this file.
'use strict';

const DOMAIN = location.hostname;
const GRAFANA = 'https://stats.' + DOMAIN;
const REFRESH_S = 30;          // box stats and probes
const WORK_REFRESH_S = 300;    // GitHub (Work, Ideas): a few calls, so not every 30 s
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (_) { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} },
};

// ── Theme: follows the device until the toggle is used ──────────────────────
(function theme() {
  const saved = store.get('home.theme');
  if (saved) document.documentElement.setAttribute('data-theme', saved);
  $('theme').addEventListener('click', () => {
    const r = document.documentElement;
    const dark = r.getAttribute('data-theme') ? r.getAttribute('data-theme') === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    r.setAttribute('data-theme', dark ? 'light' : 'dark');
    store.set('home.theme', dark ? 'light' : 'dark');
    renderTiles();
  });
})();
const isDark = () => {
  const t = document.documentElement.getAttribute('data-theme');
  return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
};

// ── Formatting ──────────────────────────────────────────────────────────────
function bytes(n, digits) {
  if (n == null || !isFinite(n)) return ['–', ''];
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (Math.abs(n) >= 1000 && i < u.length - 1) { n /= 1000; i++; }
  const d = digits != null ? digits : (n >= 100 ? 0 : n >= 10 ? 1 : 1);
  return [n.toFixed(d).replace(/\.0$/, ''), u[i]];
}
const b = (n, d) => bytes(n, d).join(' ');
const pct = n => n == null || !isFinite(n) ? '–' : Math.round(n);
function duration(s) {
  if (s == null || !isFinite(s) || s <= 0) return null;
  const d = s / 86400;
  if (d >= 14) return 'about ' + Math.round(d / 7) + ' weeks';
  if (d >= 2) return 'about ' + Math.round(d) + ' days';
  return 'about ' + Math.max(1, Math.round(s / 3600)) + ' hours';
}
const clock = t => t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// ── Prometheus ──────────────────────────────────────────────────────────────
async function prom(query) {
  const r = await fetch('/api/prom/api/v1/query?query=' + encodeURIComponent(query));
  if (!r.ok) throw new Error('Prometheus answered ' + r.status);
  const j = await r.json();
  return j.data.result.map(x => ({ m: x.metric, v: +x.value[1] }));
}
async function promRange(query, seconds, step) {
  const end = Math.floor(Date.now() / 1000);
  const r = await fetch('/api/prom/api/v1/query_range?query=' + encodeURIComponent(query) + '&start=' + (end - seconds) + '&end=' + end + '&step=' + step);
  if (!r.ok) throw new Error('Prometheus answered ' + r.status);
  const j = await r.json();
  const s = j.data.result[0];
  return s ? s.values.map(v => +v[1]) : [];
}
const one = rows => rows && rows.length ? rows[0].v : null;

const NET = 'job="node",device!~"lo|veth.*|docker.*|br-.*|tailscale.*"';
// AMD's CPU sensor (k10temp) is the PCI function 00:18.3, which is how the
// chip label names it here; the others cover Intel and generic boards.
const CPU_CHIP = 'chip=~".*(00:18_3|k10temp|coretemp|cpu|acpitz).*"';
// The same series the Capacity dashboard reads. Inside CT 100 node-exporter
// sees its own `/` (the container disk) and not the media drive, which is
// reported by the Proxmox host's exporter at /mnt/media.
const ROOT_FS = 'host="docker-lxc",mountpoint="/"';
const MEDIA_FS = 'host="proxmox",mountpoint="/mnt/media"';
const Q = {
  cpu: '100 * (1 - avg(rate(node_cpu_seconds_total{job="node",mode="idle"}[5m])))',
  cores: 'count(node_cpu_seconds_total{job="node",mode="idle"})',
  load1: 'node_load1{job="node"}',
  load5: 'node_load5{job="node"}',
  load15: 'node_load15{job="node"}',
  topCpu: 'topk(3, sum by (name) (rate(container_cpu_usage_seconds_total{name!=""}[5m])) * 100)',
  memTotal: 'node_memory_MemTotal_bytes{job="node"}',
  memAvail: 'node_memory_MemAvailable_bytes{job="node"}',
  memCache: 'node_memory_Cached_bytes{job="node"} + node_memory_Buffers_bytes{job="node"}',
  swap: 'node_memory_SwapTotal_bytes{job="node"} - node_memory_SwapFree_bytes{job="node"}',
  topMem: 'topk(3, sum by (name) (container_memory_working_set_bytes{name!=""}))',
  fsSize: 'max by (mountpoint) (node_filesystem_size_bytes{' + ROOT_FS + '} or node_filesystem_size_bytes{' + MEDIA_FS + '})',
  fsAvail: 'max by (mountpoint) (node_filesystem_avail_bytes{' + ROOT_FS + '} or node_filesystem_avail_bytes{' + MEDIA_FS + '})',
  fsGrow: 'max by (mountpoint) (-deriv(node_filesystem_avail_bytes{' + ROOT_FS + '}[3d]) or -deriv(node_filesystem_avail_bytes{' + MEDIA_FS + '}[3d]))',
  folders: 'homelab_media_folder_bytes',
  tempCpu: 'max(node_hwmon_temp_celsius{' + CPU_CHIP + '}) or max(node_hwmon_temp_celsius)',
  tempSsd: 'max(node_hwmon_temp_celsius{chip=~".*nvme.*"})',
  tempPeak: 'max_over_time((max(node_hwmon_temp_celsius{' + CPU_CHIP + '}) or max(node_hwmon_temp_celsius))[24h:5m])',
  rx: 'sum(rate(node_network_receive_bytes_total{' + NET + '}[5m]))',
  tx: 'sum(rate(node_network_transmit_bytes_total{' + NET + '}[5m]))',
  rxDay: 'sum(increase(node_network_receive_bytes_total{' + NET + '}[24h]))',
  txDay: 'sum(increase(node_network_transmit_bytes_total{' + NET + '}[24h]))',
  vpn: 'probe_success{service="gluetun"}',
  uptime: 'time() - node_boot_time_seconds{job="node"}',
  containers: 'count(count by (name) (container_last_seen{name!=""} > time() - 120))',
  probeOk: 'probe_success',
  probeMs: 'probe_duration_seconds',
  running: 'container_last_seen{name!=""} > time() - 120',
  // Claude Code sessions (homelab#466). A session is open while its
  // claude_code_session_count series is fresh; its state is the newest hook
  // event (value = unix time of that event). Same rules as the Grafana board.
  cLatest: 'topk by (session_id) (1, last_over_time(claude_code_session_state[30d])) and on(session_id) claude_code_session_count',
  cRepo: 'max by (session_id, vcs_repository_name) (claude_code_session_count)',
};
const CLAUDE_BOARD = GRAFANA + '/d/claude-code-sessions';
const STALL_S = 2 * 86400;

// ── State ───────────────────────────────────────────────────────────────────
let SERVICES = null, CONF = {}, M = {}, SPARK = { cpu: [], net: [] }, open = store.get('home.open');
let lastOk = null, lastErr = null;

async function loadBox() {
  const keys = Object.keys(Q);
  const res = await Promise.allSettled(keys.map(k => prom(Q[k])));
  const next = {};
  let failed = 0;
  keys.forEach((k, i) => { if (res[i].status === 'fulfilled') next[k] = res[i].value; else { next[k] = []; failed++; } });
  if (failed === keys.length) { lastErr = res[0].reason; return; }
  M = next;
  lastOk = new Date(); lastErr = null;
  const [cpu, net] = await Promise.allSettled([
    promRange(Q.cpu, 3600, 120),
    promRange('sum(rate(node_network_receive_bytes_total{' + NET + '}[5m]))', 3600, 120),
  ]);
  if (cpu.status === 'fulfilled') SPARK.cpu = cpu.value;
  if (net.status === 'fulfilled') SPARK.net = net.value;
}

// ── Box stats ───────────────────────────────────────────────────────────────
function fs() {
  const out = { sys: {}, media: {} };
  for (const [k, field] of [['fsSize', 'size'], ['fsAvail', 'avail'], ['fsGrow', 'grow']]) {
    for (const r of M[k] || []) out[/media$/.test(r.m.mountpoint) ? 'media' : 'sys'][field] = r.v;
  }
  return out;
}
function spark(vals, cls) {
  if (vals.length < 2) return '<svg class="spark ' + cls + '" viewBox="0 0 100 28" aria-hidden="true"></svg>';
  const max = Math.max(...vals, 1e-9), min = Math.min(...vals);
  const span = max - min || max || 1;
  const pts = vals.map((v, i) => (i / (vals.length - 1) * 100).toFixed(1) + ' ' + (26 - (v - min) / span * 24).toFixed(1));
  return '<svg class="spark ' + cls + '" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true"><path d="M' + pts.join(' L') + '"/></svg>';
}
const bar = (p, warnAt, badAt) => '<div class="bar"><i class="' + (p >= badAt ? 'bad' : p >= warnAt ? 'warn' : '') + '" style="width:' + Math.max(2, Math.min(100, p || 0)) + '%"></i></div>';

function libraryFolders() {
  // Children of the media drive, with the Jellyfin folder opened up into its
  // own folders, biggest first. Paths come from media-usage.sh (du, 2 deep).
  const rows = (M.folders || []).map(r => ({ path: r.m.path, v: r.v }));
  if (!rows.length) return [];
  const depth = p => p.split('/').filter(Boolean).length;
  const top = Math.min(...rows.map(r => depth(r.path)));
  const kids = p => rows.filter(r => depth(r.path) === depth(p) + 1 && r.path.startsWith(p + '/'));
  const out = [];
  for (const r of rows.filter(x => depth(x.path) === top)) {
    const k = /jellyfin|library/i.test(r.path) ? kids(r.path) : [];
    if (k.length) out.push(...k); else out.push(r);
  }
  const NAME = [[/movie|film/i, 'Movies'], [/^(tv|shows?|series)$/i, 'Shows'], [/download/i, 'Downloading'], [/photo|icloud/i, 'Photos'], [/home|video|clip/i, 'Home videos'], [/music/i, 'Music'], [/record/i, 'Recordings']];
  return out.map(r => {
    const base = r.path.split('/').pop();
    const hit = NAME.find(([re]) => re.test(base));
    return { name: hit ? hit[1] : base, v: r.v };
  }).sort((x, y) => y.v - x.v).slice(0, 6);
}

function stats() {
  const f = fs();
  const memT = one(M.memTotal), memA = one(M.memAvail), memU = memT != null && memA != null ? memT - memA : null;
  const sysP = f.sys.size ? (1 - f.sys.avail / f.sys.size) * 100 : null;
  const medP = f.media.size ? (1 - f.media.avail / f.media.size) * 100 : null;
  const t = one(M.tempCpu);
  const rx = one(M.rx);
  const [rxN, rxU] = bytes(rx, 1);
  const memV = bytes(memU, 1), memTV = bytes(memT, 0);
  return [
    { id: 'cpu', k: 'CPU', v: pct(one(M.cpu)) + '<small>%</small>', viz: spark(SPARK.cpu, 'teal') },
    { id: 'mem', k: 'Memory', v: memV[0] + '<small> / ' + memTV.join(' ') + '</small>', viz: bar(memT ? memU / memT * 100 : 0, 85, 95) },
    { id: 'sys', k: 'System disk', v: pct(sysP) + '<small>%</small>', viz: bar(sysP, 80, 92) },
    { id: 'media', k: 'Media drive', v: pct(medP) + '<small>%</small>', viz: bar(medP, 80, 92) },
    { id: 'temp', k: 'Temperature', v: (t == null ? '–' : Math.round(t)) + '<small>°C</small>', viz: bar(t, 75, 88) },
    { id: 'net', k: 'Network', v: rxN + '<small> ' + (rxU ? rxU + '/s' : '') + '</small>', viz: spark(SPARK.net, 'violet') },
  ];
}

function details(id) {
  const f = fs();
  const g = (uid) => GRAFANA + '/d/' + uid;
  const rows = (list, fmt) => list.map(r => ({ name: r.m.name || r.name, v: r.v, label: fmt(r.v) }));
  switch (id) {
    case 'cpu': {
      const load = ['load1', 'load5', 'load15'].map(k => one(M[k])).filter(v => v != null).map(v => v.toFixed(2));
      return { t: 'CPU', link: g('homelab-capacity'), kv: [['Now', pct(one(M.cpu)) + '%'], ['Load (1 / 5 / 15 min)', load.length ? load.join(' · ') : '–'], ['Cores', one(M.cores) || '–']],
        top: 'Busiest apps', rows: rows(M.topCpu || [], v => (v < 1 ? v.toFixed(1) : Math.round(v)) + '%') };
    }
    case 'mem': {
      const T = one(M.memTotal), A = one(M.memAvail);
      return { t: 'Memory', link: g('homelab-capacity'), kv: [['Used', b(T - A)], ['Cache', b(one(M.memCache))], ['Free', b(A)], ['Swap used', b(one(M.swap))]],
        top: 'Biggest apps', rows: rows(M.topMem || [], v => b(v)) };
    }
    case 'sys': {
      const s = f.sys, grow = s.grow > 0 ? b(s.grow * 604800) + ' a week' : 'not growing';
      return { t: 'System disk', link: g('homelab-capacity'), kv: [['Size', b(s.size)], ['Used', b(s.size - s.avail)], ['Free', b(s.avail)], ['Growing', grow]] };
    }
    case 'media': {
      const s = f.media, full = s.grow > 0 ? duration(s.avail / s.grow) : null;
      const lib = libraryFolders();
      return { t: 'Media drive', link: g('homelab-capacity'), kv: [['Size', b(s.size)], ['Used', b(s.size - s.avail)], ['Free', b(s.avail)], ['Full in', full ? full + ' at this pace' : 'not filling up']],
        top: "What's on it", rows: lib.map(r => ({ name: r.name, v: r.v, label: b(r.v) })), none: 'Measured once a day; the first count appears after scripts/media-usage.sh runs.' };
    }
    case 'temp': {
      const c = one(M.tempCpu), s = one(M.tempSsd), p = one(M.tempPeak);
      const deg = v => v == null ? '–' : Math.round(v) + '°C';
      return { t: 'Temperature', link: g('homelab-capacity'), kv: [['CPU', deg(c)], ['SSD', deg(s)], ['Hottest in 24 h', deg(p)]], none: c == null ? 'No temperature sensor is reporting to Prometheus.' : '' };
    }
    case 'net': {
      const vpn = one(M.vpn);
      return { t: 'Network', link: g('homelab-capacity'), kv: [['Down', b(one(M.rx)) + '/s'], ['Up', b(one(M.tx)) + '/s'], ['Last 24 h', b(one(M.rxDay)) + ' down · ' + b(one(M.txDay)) + ' up'], ['VPN for downloads', vpn == null ? 'Not set up' : vpn ? 'Connected' : 'Down']] };
    }
  }
  return null;
}

function renderStats() {
  $('stats').innerHTML = stats().map(s => '<button type="button" class="stat" data-d="' + s.id + '" aria-expanded="' + (open === s.id) + '" aria-controls="detail"><span class="k">' + s.k + '</span><span class="v">' + s.v + '</span>' + s.viz + '</button>').join('');
  const det = $('detail');
  const d = open && details(open);
  if (!d) { det.hidden = true; return; }
  let h = '<h3>' + esc(d.t) + '<a class="more" href="' + esc(d.link) + '">Open in Grafana →</a></h3><div class="kv">' + d.kv.map(([k, v]) => '<div><span>' + esc(k) + '</span><b>' + esc(v) + '</b></div>').join('') + '</div>';
  if (d.top) {
    if (d.rows && d.rows.length) {
      const max = Math.max(...d.rows.map(r => r.v));
      h += '<div class="top3"><span>' + esc(d.top) + '</span>' + d.rows.map(r => '<div class="r"><span>' + esc(r.name) + '</span>' + bar(r.v / max * 100, 101, 101) + '<em>' + esc(r.label) + '</em></div>').join('') + '</div>';
    } else if (d.none) h += '<div class="empty">' + esc(d.none) + '</div>';
  } else if (d.none) h += '<div class="empty">' + esc(d.none) + '</div>';
  det.innerHTML = h;
  det.hidden = false;
}
$('stats').addEventListener('click', e => {
  const c = e.target.closest('.stat');
  if (!c) return;
  open = open === c.dataset.d ? null : c.dataset.d;
  store.set('home.open', open);
  renderStats();
  const again = document.querySelector('.stat[data-d="' + c.dataset.d + '"]');
  if (again) again.focus();
});

// ── Top numbers (option D: three numbers, a health bar under services up) ──
function probeName(m) {
  const t = tiles().find(x => x.probe === m.instance);
  if (t) return t.name;
  if (m.service) return m.service;
  if (m.probe) return m.probe + ' (DNS)';
  return String(m.instance || 'unknown').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
}
function renderHero() {
  const up = one(M.uptime);
  $('uptime').textContent = up == null ? '–' : up >= 172800 ? Math.floor(up / 86400) + ' d' : Math.floor(up / 3600) + ' h';
  const n = one(M.containers);
  $('ctrs').textContent = n == null ? '–' : String(n);

  // Every probe Prometheus has, the same rows the Status page lists, so these
  // numbers and the Status card never disagree.
  const known = M.probeOk || [];
  const h = $('health');
  if (!known.length) { $('upn').textContent = '–'; $('upnote').textContent = lastErr ? 'No data' : 'Checking'; return; }
  const ok = known.filter(r => r.v === 1).length;
  const frac = ok / known.length;
  const down = known.filter(r => r.v !== 1).map(r => probeName(r.m));
  $('upn').innerHTML = ok + '<small>/' + known.length + '</small>';
  $('upbar').style.width = (frac * 100).toFixed(1) + '%';
  $('upnote').textContent = !down.length ? 'All up' : down.length <= 2 ? down.join(', ') + ' down' : down.length + ' down';
  h.classList.toggle('warn', frac < 1 && frac >= .8);
  h.classList.toggle('bad', frac < .8);
}

// ── Tiles ───────────────────────────────────────────────────────────────────
const tiles = () => SERVICES ? SERVICES.sections.flatMap(s => s.tiles) : [];
function probeOf(t) {
  const okRow = (M.probeOk || []).find(r => r.m.instance === t.probe);
  const msRow = (M.probeMs || []).find(r => r.m.instance === t.probe);
  return { ok: okRow ? okRow.v === 1 : null, ms: msRow ? Math.round(msRow.v * 1000) : null };
}
const href = h => h.replace('{domain}', DOMAIN).replace('{healthchecks}', CONF.healthchecks || '');
const INK = {};
async function inkIcon(file) {
  // A mark drawn in one ink (brignano.svg) is inlined and recoloured with the
  // text colour, so it shows on a dark tile and a light one alike.
  if (INK[file] !== undefined) return;
  INK[file] = '';
  try {
    const t = await (await fetch('/icons/' + file)).text();
    const svg = t.slice(t.indexOf('<svg'));
    INK[file] = svg.replace(/stroke="#[0-9a-fA-F]{3,8}"/g, 'stroke="currentColor"').replace(/fill="#[0-9a-fA-F]{3,8}"/g, 'fill="currentColor"').replace('<svg', '<svg aria-hidden="true"');
    renderTiles();
  } catch (_) {}
}
function icon(t) {
  if (t.inkIcon) { inkIcon(t.icon); if (INK[t.icon]) return INK[t.icon]; }
  const file = t.iconLight && !isDark() ? t.iconLight : t.icon;
  return '<img alt="" src="/icons/' + esc(file) + '" loading="lazy">';
}
function status(t) {
  if (t.container) {
    const run = (M.running || []).some(r => r.m.name === t.container);
    return '<span class="st"><span class="pill' + (run ? ' up' : '') + '">' + (run ? 'Running' : M.running ? 'Asleep' : '…') + '</span></span>';
  }
  if (!t.probe) return '';
  const p = probeOf(t);
  if (p.ok == null) return '<span class="st"><span class="pill">' + (lastOk ? 'No check' : '…') + '</span></span>';
  return '<span class="st"><span class="pill ' + (p.ok ? 'up' : 'down') + '">' + (p.ok ? 'Up' : 'Down') + '</span>' + (p.ok && p.ms != null ? '<span class="ms">' + p.ms + ' ms</span>' : '') + '</span>';
}
function renderTiles() {
  if (!SERVICES) return;
  // A featured section (Things I built) shows as big cards near the top; the
  // rest follow below.
  const built = SERVICES.sections.filter(s => s.featured).flatMap(s => s.tiles);
  $('builtsec').hidden = !built.length;
  $('built').innerHTML = built.map(t =>
    '<a class="feat" href="' + esc(href(t.href)) + '"><span class="ic">' + icon(t) + '</span>' + status(t) + '<span class="n">' + esc(t.name) + '</span><span class="d">' + esc(t.desc) + '</span></a>'
  ).join('');
  // Third-party apps live only behind the bar's grid button (Anthony,
  // 2026-12-20: tiles here too read as a duplicate). Status lists them all.
  const links = (SERVICES.links || []).filter(l => !/\{healthchecks\}/.test(l.href) || CONF.healthchecks);
  $('links').innerHTML = links.map(l => '<a href="' + esc(href(l.href)) + '">' + esc(l.name) + '</a>').join('');
}

// ── Section summaries ───────────────────────────────────────────────────────
// One short card per page of the platform, each linking into it. Work's totals
// are counted by Work's own code (work-data.js) so they match its page; Ideas
// is one read of the ledger; Status counts the same probes its page lists.
let work = store.get('home.work.v1'), workErr = null, ideas = store.get('home.ideas.v1');
function card(key, n, d, href) {
  const a = $('s-' + key);
  if (!a) return;
  $('s-' + key + '-n').textContent = n;
  $('s-' + key + '-d').textContent = d;
  if (href) a.setAttribute('href', href);
}
function renderSections() {
  if (work) {
    const c = work.counts;
    card('work', c.you || 0, 'waiting on you · ' + (c.doing || 0) + ' in progress · ' + (c.next || 0) + ' up next', c.you ? '/work/#you' : '/work/');
  } else card('work', '–', workErr ? 'Open Work' : 'Open issues and PRs');
  if (ideas) card('ideas', ideas.live, 'in play · ' + ideas.building + ' being built');
  else card('ideas', '–', 'Open the ideas ledger');
  const probes = M.probeOk || [];
  if (probes.length) {
    const up = probes.filter(r => r.v === 1).length;
    card('status', up + ' of ' + probes.length, up === probes.length ? 'services up' : (probes.length - up) + ' down');
  } else card('status', '–', 'Every service, up or down');
}
async function loadWork() {
  if (typeof fetchWork !== 'function') { workErr = 'The Work page code did not load.'; return renderSections(); }
  try {
    const c = await fetchWork();
    const counts = {};
    for (const it of classify(c.nodes)) counts[it.s] = (counts[it.s] || 0) + 1;
    work = { at: Date.now(), counts };
    workErr = null;
    store.set('home.work.v1', work);
  } catch (e) { workErr = e.message; }
  renderSections();
}
// Same rules as the Ideas page: an idea that names a repo is being built, and
// the archive is out of play.
async function loadIdeas() {
  try {
    const r = await fetch('/api/ledger.json', { headers: { Accept: 'application/json' }, cache: 'no-store' });
    if (!r.ok) throw new Error('ledger answered ' + r.status);
    const j = await r.json();
    const list = Array.isArray(j) ? j : (j && j.ideas) || [];
    const live = list.filter(d => String(d.stage || 'inbox').toLowerCase() !== 'archive');
    ideas = { at: Date.now(), live: live.length, building: live.filter(d => d.repo || String(d.stage).toLowerCase() === 'building').length };
    store.set('home.ideas.v1', ideas);
  } catch (_) { /* keep the last count, or the link line */ }
  renderSections();
}

// ── Claude sessions ─────────────────────────────────────────────────────────
// Not `ago`: work-data.js (loaded first, same global scope) already has one.
function sessionAge(s) {
  if (s < 90) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 2 * 86400) return Math.round(s / 3600) + ' h ago';
  return Math.round(s / 86400) + ' days';
}
function renderClaude() {
  // A phone can hold an older cached index.html without this section.
  if (!$('claudesec')) return;
  $('claudelink').setAttribute('href', CLAUDE_BOARD);
  if (!lastOk) return;
  const now = Date.now() / 1000;
  const repo = {};
  for (const r of M.cRepo || []) if (r.m.vcs_repository_name) repo[r.m.session_id] = r.m.vcs_repository_name;
  const rows = (M.cLatest || []).filter(r => r.m.state !== 'ended').map(r => {
    const age = Math.max(0, now - r.v);
    const kind = age >= STALL_S ? 'stall' : r.m.state === 'working' ? 'work' : 'wait';
    return { id: r.m.session_id, kind, age, device: r.m.device || '', ccr: r.m.ccr_session_id || '' };
  }).sort((x, y) => x.age - y.age);
  const n = k => rows.filter(r => r.kind === k).length;
  $('c-work').textContent = n('work');
  $('c-wait').textContent = n('wait');
  $('c-stall').textContent = n('stall');
  const PILL = { work: ['', 'Working'], wait: ['wait', 'Waiting on you'], stall: ['', 'Stalled'] };
  const where = r => r.device === 'cloud' ? 'Cloud thread' : r.device === 'mac' ? 'Mac' : r.device === 'pc' ? 'PC' : (r.device || 'Session');
  $('sess').innerHTML = rows.length ? rows.slice(0, 3).map(r => {
    const href = /^[A-Za-z0-9_-]+$/.test(r.ccr) ? 'https://claude.ai/code/' + r.ccr : CLAUDE_BOARD;
    const name = repo[r.id] || where(r);
    return '<li><a href="' + esc(href) + '" target="_blank" rel="noopener"><span class="n">' + esc(name) + '</span>'
      + '<span class="d">' + esc((repo[r.id] ? where(r) + ' · ' : '') + sessionAge(r.age)) + '</span>'
      + '<span class="pill ' + PILL[r.kind][0] + '">' + PILL[r.kind][1] + '</span></a></li>';
  }).join('') : '<li><span class="empty">Nothing running right now.</span></li>';
}

// ── Loop ────────────────────────────────────────────────────────────────────
function renderAll() {
  // One section failing must never stop the rest of the page or the refresh loop.
  for (const f of [renderHero, renderStats, renderTiles, renderSections, renderClaude]) {
    try { f(); } catch (e) { console.error(f.name, e); }
  }
  $('foot').textContent = lastErr && !lastOk ? 'Could not reach Prometheus: ' + lastErr.message
    : lastOk ? 'Updated ' + clock(lastOk) + ' · refreshes every ' + REFRESH_S + ' seconds' + (lastErr ? ' · last refresh failed' : '') : 'Loading…';
}
async function tick() {
  try { await loadBox(); } catch (e) { lastErr = e; }
  renderAll();
}

(async function start() {
  renderSections();
  const [svc, conf] = await Promise.allSettled([fetch('/services.json').then(r => r.json()), fetch('/api/home.json').then(r => r.json())]);
  if (svc.status === 'fulfilled') SERVICES = svc.value;
  if (conf.status === 'fulfilled') CONF = conf.value || {};
  renderAll();
  tick();
  setInterval(() => { if (!document.hidden) tick(); }, REFRESH_S * 1000);
  if (!work || Date.now() - work.at > WORK_REFRESH_S * 1000) loadWork();
  if (!ideas || Date.now() - ideas.at > WORK_REFRESH_S * 1000) loadIdeas();
  setInterval(() => { if (!document.hidden) { loadWork(); loadIdeas(); } }, WORK_REFRESH_S * 1000);
})();
