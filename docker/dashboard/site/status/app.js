// Status — every service the blackbox exporter probes, as up, slow or down
// (homelab#461). Plain files; the only call is the read-only Prometheus route
// the Home page already uses (/api/prom/api/v1/query, GET). Names come from
// the tiles in /services.json where a probe matches one, else from the probe's
// own labels.
'use strict';

// A probe that answers but takes longer than this is "slow", not "up".
const SLOW_S = 1;
const POLL_MS = 30000;

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function prom(query) {
  const r = await fetch('/api/prom/api/v1/query?query=' + encodeURIComponent(query));
  if (!r.ok) throw new Error('Prometheus answered ' + r.status);
  const j = await r.json();
  return j.data.result;
}

let names = {};   // blackbox instance -> tile name
let rows = [], at = null, err = null;

function nameOf(m) {
  if (names[m.instance]) return names[m.instance];
  if (m.service) return m.service;
  if (m.probe) return m.probe + ' (DNS)';
  return String(m.instance || 'unknown').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
}
const ago = s => {
  if (s < 90) return Math.max(0, Math.round(s)) + ' s ago';
  if (s < 5400) return Math.round(s / 60) + ' min ago';
  return Math.round(s / 3600) + ' h ago';
};

async function load() {
  const [ok, dur, ts] = await Promise.all([prom('probe_success'), prom('probe_duration_seconds'), prom('timestamp(probe_success)')]);
  const key = m => m.job + '|' + m.instance + '|' + (m.probe || '');
  const d = new Map(dur.map(r => [key(r.metric), +r.value[1]]));
  const t = new Map(ts.map(r => [key(r.metric), +r.value[1]]));
  rows = ok.map(r => {
    const k = key(r.metric), s = d.get(k);
    const state = +r.value[1] !== 1 ? 'down' : s != null && s > SLOW_S ? 'slow' : 'up';
    return { name: nameOf(r.metric), state, s, checked: t.get(k) };
  });
  // Trouble first, then by name.
  const rank = { down: 0, slow: 1, up: 2 };
  rows.sort((a, b) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name));
  at = new Date(); err = null;
}

const PILL = { up: ['pill-success', 'Up'], slow: ['pill-attention', 'Slow'], down: ['pill-danger', 'Down'] };
function render() {
  const n = state => rows.filter(r => r.state === state).length;
  if (err && !rows.length) {
    $('sub').textContent = 'Could not read the checks';
    $('table').innerHTML = '<div class="state err" role="alert">' + esc(err.message) + '</div>';
    $('counts').innerHTML = '';
    return;
  }
  const up = n('up'), slow = n('slow'), down = n('down');
  $('sub').textContent = (up + slow) + ' of ' + rows.length + ' answering' + (at ? ' · read ' + at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '') + (err ? ' · could not refresh: ' + err.message : '');
  $('counts').innerHTML = [['up', 'Up', up], ['slow', 'Slow', slow], ['down', 'Down', down]]
    .map(([k, l, c]) => '<div class="count ' + k + '"><b>' + c + '</b><span>' + l + '</span></div>').join('');
  const now = Date.now() / 1000;
  $('table').innerHTML = '<div class="table-wrap"><table class="table"><caption class="visually-hidden">Every service the box checks</caption>' +
    '<thead><tr><th scope="col">Service</th><th scope="col">State</th><th scope="col" class="num">Response</th><th scope="col" class="num">Last checked</th></tr></thead><tbody>' +
    rows.map(r => {
      const [cls, word] = PILL[r.state];
      return '<tr><td>' + esc(r.name) + '</td><td><span class="pill ' + cls + '">' + word + '</span></td>' +
        '<td class="num">' + (r.state === 'down' || r.s == null ? '–' : Math.round(r.s * 1000) + ' ms') + '</td>' +
        '<td class="num">' + (r.checked ? esc(ago(now - r.checked)) : '–') + '</td></tr>';
    }).join('') + '</tbody></table></div>';
}

async function tick() {
  try { await load(); } catch (e) { err = e; }
  render();
}
document.addEventListener('click', e => { if (e.target.closest('#refresh')) tick(); });

(async function start() {
  try {
    const j = await (await fetch('/services.json')).json();
    for (const t of j.sections.flatMap(s => s.tiles)) if (t.probe) names[t.probe] = t.name;
  } catch (_) { /* labels only */ }
  tick();
  setInterval(() => { if (!document.hidden) tick(); }, POLL_MS);
})();
