// Status — does everything work, and if not, what broke (homelab#461, #526).
// The checks come from platform/health.js; this page adds the box's own
// numbers and the Claude Code sessions. Plain files, and every call is the
// read-only Prometheus route (/api/prom/api/v1/query and query_range, GET).
'use strict';

const REFRESH_S = 30;
const DOMAIN = location.hostname;
const GRAFANA = 'https://stats.' + DOMAIN;
const CLAUDE_BOARD = GRAFANA + '/d/claude-code-sessions';
const STALL_S = 2 * 86400;
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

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

// ── The box's numbers ───────────────────────────────────────────────────────
async function prom(query) {
  const r = await fetch('/api/prom/api/v1/query?query=' + encodeURIComponent(query), { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error('Prometheus answered ' + r.status);
  return (await r.json()).data.result.map(x => ({ m: x.metric, v: +x.value[1] }));
}
async function promRange(query, seconds, step) {
  const end = Math.floor(Date.now() / 1000);
  const r = await fetch('/api/prom/api/v1/query_range?query=' + encodeURIComponent(query) + '&start=' + (end - seconds) + '&end=' + end + '&step=' + step, { signal: AbortSignal.timeout(15000) });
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
  // Claude Code sessions (homelab#466): the newest fleet-plugin hook event per
  // session (value = unix time of that event). Cloud threads can't send Claude
  // Code's own telemetry (the cloud strips OTEL_*), so hook events are all there is.
  cLatest: 'topk by (session_id) (1, last_over_time(claude_code_session_state[30d]))',
};

let M = {}, SPARK = { cpu: [], net: [] };
async function loadBox() {
  const keys = Object.keys(Q);
  const [cpu, traffic, ...res] = await Promise.allSettled([
    promRange(Q.cpu, 3600, 120), promRange(Q.rx, 3600, 120), ...keys.map(k => prom(Q[k])),
  ]);
  M = Object.fromEntries(keys.map((k, i) => [k, res[i].status === 'fulfilled' ? res[i].value : []]));
  SPARK = { cpu: cpu.value || [], net: traffic.value || [] };
}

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

// ── What's open ─────────────────────────────────────────────────────────────
// Groups and cards stay open through a refresh. /status/#jobs opens Jobs.
const opened = new Set();
const CHEV = '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';
const panel = d => '<div class="kv">' + d.kv.map(([k, v]) => '<div><span>' + esc(k) + '</span><b>' + esc(v) + '</b></div>').join('') + '</div>'
  + (d.rows && d.rows.length ? '<div class="top3"><span>' + esc(d.top) + '</span>' + d.rows.map(r => '<div class="r"><span>' + esc(r.name) + '</span>' + bar(r.v / Math.max(...d.rows.map(x => x.v)) * 100, 101, 101) + '<em>' + esc(r.label) + '</em></div>').join('') + '</div>' : d.none ? '<p class="soft">' + esc(d.none) + '</p>' : '')
  + '<a class="more" href="' + esc(d.link) + '" target="_blank" rel="noopener">Charts in Grafana<span class="visually-hidden"> (opens in a new tab)</span></a>';
// One openable row: a button, then its panel.
const fold = (id, title, sub, extra, body) => '<li id="g-' + id + '"><button type="button" data-open="' + id + '" aria-expanded="' + opened.has(id) + '"><b>' + title + '</b><small>' + esc(sub) + '</small>' + CHEV + (extra || '') + '</button>' + (opened.has(id) ? '<div class="inside">' + body() + '</div>' : '') + '</li>';
// Redraws replace the markup, so keep the keyboard where it was.
function put(id, html) {
  const el = $(id), was = document.activeElement, key = el.contains(was) && was.dataset.open;
  if (el.innerHTML === html) return;
  el.innerHTML = html;
  if (key) el.querySelector('[data-open="' + key + '"]')?.focus({ preventScroll: true });
}

// ── Rendering ───────────────────────────────────────────────────────────────
let health = null, err = null, since = {};
const say = n => n.replace(/^today/, 'Today').replace(/^yesterday/, 'Yesterday');

const downFor = s => s < 5400 ? Math.max(1, Math.round(s / 60)) + ' min' : s < 2 * 86400 ? Math.round(s / 3600) + ' hours' : Math.round(s / 86400) + ' days';
// What to try, in the words of someone who has to do it.
function advice(x) {
  if (x.kind === 'job') return x.state === 'late' ? 'It hasn’t finished in the time it normally takes. Ask Claude to look at its log.' : 'Its last run failed. Ask Claude to look at its log.';
  if (x.href) return 'Your other sites answer, so it’s probably this site’s last deploy.';
  return 'The server restarts an app that stops answering. If it’s still down in ten minutes, ask Claude to look.';
}
function renderTrouble() {
  const h = health;
  const list = !h ? [] : !h.internet ? [{ name: 'Your internet connection', state: 'down', text: 'The server can’t reach the internet, so the public sites can’t be checked from here. Apps at home still work.' }]
    : [...Health.bad(h), ...Health.lateJobs(h).map(j => ({ ...j, kind: 'job' }))];
  const many = h && Health.bad(h).filter(x => x.href).length > 1;
  $('trouble').hidden = !list.length;
  put('troublelist', list.map(x => {
    const text = x.text || (many && x.href ? 'More than one site is down, so it’s probably the host or the network, not this site.' : advice(x));
    const ask = x.kind === 'job' ? 'The homelab job "' + x.name + '" ' + (x.state === 'late' ? 'is late' : 'failed') + '. Find out why and fix it.' : x.name + ' is down. Find out why and fix it.';
    const mins = since[x.probe] ? 'Down for ' + downFor(since[x.probe]) : x.note;
    return '<li class="ask bad"><small>' + esc(say(mins || 'Down')) + '</small><h3>' + esc(x.name) + (x.kind === 'job' ? '' : ' isn’t answering') + '</h3><p>' + esc(text) + '</p><div class="acts">'
      + '<button type="button" class="btn btn-primary" data-copy="' + esc(ask) + '">Copy for Claude</button>'
      + (x.href ? '<a class="btn" href="' + esc(x.href) + '" target="_blank" rel="noopener">Open the site<span class="visually-hidden"> (opens in a new tab)</span></a>' : '') + '</div></li>';
  }).join(''));
}
function renderRunning() {
  const rank = { down: 0, late: 1, slow: 2, up: 3, nap: 4 };
  put('running', Health.GROUPS.map(([k, title]) => {
    const list = health[k];
    return fold(k, title, Health.count(list, k), '', () => '<ul class="svc">' + [...list].sort((a, b) => rank[a.state] - rank[b.state]).map(x =>
      '<li class="' + x.state + '"><span>' + esc(x.name) + '</span><em>' + esc((x.state === 'slow' ? 'Slow, ' : '') + say(x.note)) + '</em></li>').join('') + '</ul>');
  }).join(''));
}
function renderBackups() {
  const o = health.offsite;
  const rows = [
    ['Offsite copy', o ? say(o.state === 'up' ? Health.when(o.at) : o.note) : 'Not set up yet', o ? { up: 'Good', late: 'Late', down: 'Failed' }[o.state] : 'Off', o && o.state !== 'up'],
    ['Full server', 'Every night. The result isn’t recorded here yet.', '', false],
  ];
  put('backups', rows.map(([t, sub, word, bad]) => '<li class="kv2"><b>' + t + '</b><small>' + esc(sub) + '</small>' + (word ? '<em' + (bad ? ' class="bad"' : '') + '>' + word + '</em>' : '') + '</li>').join(''));
}
function renderSpace() {
  const f = fs();
  put('space', [['sys', 'Server', f.sys], ['media', 'Media drive', f.media]].map(([id, name, s]) => {
    const used = s.size ? (1 - s.avail / s.size) * 100 : null, full = s.grow > 0 ? duration(s.avail / s.grow) : null;
    // Past two years "full in" is noise, not a plan.
    const sub = used == null ? 'No reading right now' : b(s.avail) + ' free' + (full && s.avail / s.grow < 2 * 365 * 86400 ? ', full in ' + full : '');
    return fold(id, name, sub, bar(used, 80, 92), () => panel(details(id)));
  }).join(''));
}
function renderStats() {
  const memT = one(M.memTotal), memA = one(M.memAvail), memU = memT != null && memA != null ? memT - memA : null;
  const t = one(M.tempCpu), [rxN, rxU] = bytes(one(M.rx), 1), mem = bytes(memU, 1);
  const cards = [
    ['cpu', 'CPU', pct(one(M.cpu)) + '<small>%</small>', spark(SPARK.cpu, '')],
    ['mem', 'Memory', mem[0] + '<small> of ' + b(memT, 0) + '</small>', bar(memT ? memU / memT * 100 : 0, 85, 95)],
    ['temp', 'Temperature', (t == null ? '–' : Math.round(t)) + '<small>°C</small>', bar(t, 75, 88)],
    ['net', 'Downloading', rxN + '<small> ' + (rxU ? rxU + '/s' : '') + '</small>', spark(SPARK.net, '')],
  ];
  put('stats', cards.map(([id, k, v, viz]) => '<button type="button" class="stat" data-open="' + id + '" aria-expanded="' + opened.has(id) + '" aria-controls="detail"><span class="k">' + k + '</span><span class="v">' + v + '</span>' + viz + '</button>').join(''));
  const on = cards.find(c => opened.has(c[0]));
  $('detail').hidden = !on;
  put('detail', on ? '<h3>' + on[1] + '</h3>' + panel(details(on[0])) : '');
}

// ── How it fits together (homelab#528) ──────────────────────────────────────
// Drawn from the same two lists the rest of the page reads, services.json and
// the checks, so it can't show an app that isn't here or miss one that is.
let SERVICES = null;
function renderMap() {
  $('map').hidden = !SERVICES;
  if (!SERVICES) return;
  const state = new Map(health.apps.map(a => [a.name, a]));
  const pic = t => t.iconLight ? '<img class="lt" src="/icons/' + esc(t.iconLight) + '" alt=""><img class="dk" src="/icons/' + esc(t.icon) + '" alt="">' : t.icon ? '<img src="/icons/' + esc(t.icon) + '" alt="">' : '';
  const chip = t => {
    const s = (state.get(t.name) || {}).state;
    return '<li class="chip ' + (s || '') + '">' + pic(t) + '<span>' + esc(t.name) + (s === 'down' ? '<em>, down</em>' : s === 'nap' ? '<em>, asleep</em>' : '') + '</span></li>';
  };
  const box = (title, sub, list, cls) => '<div class="node ' + (cls || '') + '"><b>' + esc(title) + '</b>' + (sub ? '<small>' + esc(sub) + '</small>' : '') + (list && list.length ? '<ul>' + list.map(chip).join('') + '</ul>' : '') + '</div>';
  const home = SERVICES.sections.map(s => ({ name: s.name, tiles: s.tiles.filter(t => t.href.includes('{domain}')) })).filter(s => s.tiles.length);
  const shown = new Set(home.flatMap(s => s.tiles.map(t => t.name)).concat('Front door', 'Home Assistant, by its address', 'This site, by its address'));
  const f = fs(), size = d => d.size ? b(d.size, 0) + ', ' + b(d.avail) + ' free' : '';
  const door = (state.get('Front door') || {}).state;
  put('fit', [
    box('You', 'Phone, computers and TVs, at home or through Tailscale'),
    box('Front door' + (door === 'down' ? ', down' : ''), DOMAIN + ' and every address under it', [], door),
    '<div class="row">' + home.map(s => box(s.name, '', s.tiles)).join('') + '</div>',
    box('Behind the scenes', '', health.apps.filter(a => !shown.has(a.name)).map(a => ({ name: a.name }))),
    '<div class="row two-up">' + box('Server', size(f.sys)) + box('Media drive', size(f.media)) + '</div>',
  ].join('<i class="down-line" aria-hidden="true"></i>'));
}

// ── Claude sessions (homelab#466) ───────────────────────────────────────────
function sessionAge(s) {
  if (s < 90) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 2 * 86400) return Math.round(s / 3600) + ' h ago';
  return Math.round(s / 86400) + ' days';
}
function renderClaude() {
  const now = Date.now() / 1000;
  const rows = (M.cLatest || []).filter(r => r.m.state !== 'ended').map(r => {
    const age = Math.max(0, now - r.v);
    return { kind: age >= STALL_S ? 'stall' : r.m.state === 'working' ? 'work' : 'wait', age, device: r.m.device || '', ccr: r.m.ccr_session_id || '' };
  }).sort((x, y) => x.age - y.age);
  const n = k => rows.filter(r => r.kind === k).length;
  $('claudesum').textContent = rows.length ? [n('work') + ' working', n('wait') + ' waiting on you', n('stall') ? n('stall') + ' quiet for 2 days' : ''].filter(Boolean).join(', ') : 'Nothing running right now';
  const where = r => ({ cloud: 'Cloud thread', mac: 'Mac', pc: 'PC' }[r.device] || r.device || 'Session');
  $('sess').hidden = !rows.length;
  put('sess', rows.slice(0, 3).map(r => {
    const href = /^[A-Za-z0-9_-]+$/.test(r.ccr) ? 'https://claude.ai/code/' + r.ccr : CLAUDE_BOARD;
    return '<li class="kv2"><a href="' + esc(href) + '" target="_blank" rel="noopener">' + esc(where(r)) + '<span class="visually-hidden"> (opens in a new tab)</span></a><small>' + esc(sessionAge(r.age)) + '</small><em>' + { work: 'Working', wait: 'Waiting on you', stall: 'Quiet' }[r.kind] + '</em></li>';
  }).join(''));
}

// Only on a change: the headline is read out by screen readers.
const verdict = t => { if ($('verdict').textContent !== t) $('verdict').textContent = t; };
function render() {
  // An old "Everything is working." would hide that nobody is looking.
  if (health && err) {
    verdict('Can’t read the checks.');
    $('sub').textContent = 'This page is from ' + new Date(health.at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + '. Your apps may be fine: this page just can’t see them.';
  } else if (health && Health.old(health)) {
    verdict('Checking…');
    $('sub').textContent = 'This page is from ' + new Date(health.at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + '.';
  } else if (health) {
    verdict(Health.headline(health));
    $('sub').textContent = 'Checked ' + new Date(health.at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + ', again every ' + REFRESH_S + ' seconds.';
  } else if (err) {
    verdict('Can’t read the checks.');
    $('sub').textContent = err.message + '. Your apps may be fine: this page just can’t see them.';
  }
  put('rack', Health.rack(health));
  $('body').hidden = !health;
  if (!health) return;
  // One section failing must never stop the rest of the page.
  for (const f of [renderTrouble, renderRunning, renderBackups, renderSpace, renderStats, renderMap, renderClaude]) {
    try { f(); } catch (e) { console.error(f.name, e); }
  }
}

async function tick() {
  const [h] = await Promise.allSettled([Health.read(), loadBox()]);
  if (h.status === 'fulfilled') { health = h.value; err = null; } else err = h.reason;
  render();
  await loadSince();
}
// How long a thing has been down: only asked while something is.
async function loadSince() {
  const down = health && !err ? Health.bad(health).filter(x => x.probe) : [];
  since = Object.fromEntries(Object.entries(since).filter(([k]) => down.some(x => x.probe === k)));
  if (!down.length) return;
  try {
    const rows = await prom('time() - max by (instance) (max_over_time((timestamp(probe_success == 1))[1d:1m])) and on (instance) probe_success == 0');
    for (const r of rows) since[r.m.instance] = r.v;
    renderTrouble();
  } catch (_) { /* the page still says it's down */ }
}

$('refresh').addEventListener('click', tick);

// ── Taps ────────────────────────────────────────────────────────────────────
const CARDS = ['cpu', 'mem', 'temp', 'net'];
$('body').addEventListener('click', async e => {
  const o = e.target.closest('[data-open]'), c = e.target.closest('[data-copy]');
  if (o) {
    const id = o.dataset.open, was = opened.has(id);
    if (CARDS.includes(id)) CARDS.forEach(x => opened.delete(x));   // one card at a time
    if (was) opened.delete(id); else opened.add(id);
    render();
    if (!was) reveal(id);
  } else if (c) {
    let ok = true;
    try { await navigator.clipboard.writeText(c.dataset.copy); } catch (_) { ok = false; }
    const t = $('toast');
    t.textContent = ok ? 'Copied. Paste it into the Build project.' : 'Couldn’t copy. The text: ' + c.dataset.copy;
    t.hidden = false;
    clearTimeout(t.timer);
    t.timer = setTimeout(() => { t.hidden = true; }, ok ? 4000 : 12000);
  }
});
// A panel can open under the bottom tabs: scroll just enough to show it, and
// never so far that the row that was tapped leaves the screen.
function reveal(id) {
  const row = document.querySelector('#body [data-open="' + id + '"]');
  const panel = CARDS.includes(id) ? $('detail') : row.nextElementSibling;
  const view = document.querySelector('.app-main').getBoundingClientRect();
  const by = Math.min(panel.getBoundingClientRect().bottom + 16 - view.bottom, row.getBoundingClientRect().top - 16 - view.top);
  if (by > 0) document.querySelector('.app-main').scrollBy({ top: by, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
function openHash() {
  const id = location.hash.slice(1);
  if (id === 'map') { $('map').scrollIntoView({ block: 'start' }); return; }
  if (!Health.GROUPS.some(g => g[0] === id)) return;
  opened.add(id);
  render();
  $('g-' + id)?.scrollIntoView({ block: 'start' });
}
window.addEventListener('hashchange', openHash);
// The same block row tapped twice doesn't change the hash.
$('rack').addEventListener('click', e => { const a = e.target.closest('a'); if (a && a.hash === location.hash) { e.preventDefault(); openHash(); } });

(async function start() {
  render();
  const list = fetch('/services.json').then(r => r.json()).then(j => { SERVICES = j; }).catch(() => {});
  await Promise.all([tick(), list]);
  render();
  openHash();
  setInterval(() => { if (!document.hidden) tick(); }, REFRESH_S * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); tick(); } });
  try {
    const s = SERVICES || {}, conf = await fetch('/api/home.json').then(r => r.json()).catch(() => ({}));
    $('links').innerHTML = [{ name: 'Grafana', href: GRAFANA }].concat((s.links || []).filter(l => !/\{healthchecks\}/.test(l.href) || conf.healthchecks))
      .map(l => '<a class="btn" href="' + esc(l.href.replace('{healthchecks}', conf.healthchecks || '')) + '" target="_blank" rel="noopener">' + esc(l.name) + '<span class="visually-hidden"> (opens in a new tab)</span></a>').join('');
  } catch (_) { /* the links are extra */ }
})();
