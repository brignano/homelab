// Ideas — every idea in the ledger, read live from GitHub, and a way to sort
// the new ones one at a time (homelab#535). The only call is GET
// /api/ledger.json, which Caddy answers by reading one JSON file from the
// ledger's repo with a read-only token it holds. The browser never sees the
// token, the repo name or the path, so sorting ends in text to paste to Claude.
//
// ledger.json is an array of ideas (or { "ideas": [...] }): docker/ideas/README.md.
'use strict';

const LEDGER_S = 300;
const TABS = [['inbox', 'New'], ['go', 'Ready to move'], ['proposals', 'Written up'], ['building', 'Building'], ['archive', 'Archive']];
const PROOF = { E0: 'just an idea', E1: 'researched', E2: 'someone wants it', E3: 'someone committed', E4: 'proven' };
const PICKS = [['Keep', 'Keep, to work on next'], ['Park', 'Park, for later'], ['Archive', 'Archive']];
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const OUT = '<span class="visually-hidden"> (opens in a new tab)</span>';

let ideas = null, readAt = 0, err = null, readOk = false, loading = false;
const opened = new Set();
// An idea named in the address, by its place in the file. A saved copy can have
// something else in that place, so it waits for the read, or for it to fail.
let reveal = null, missing = false;

// ── The address ─────────────────────────────────────────────────────────────
// ?stage=&q=&open=&sort= hold the view. Older links used ?count=.
const st = { tab: 'inbox', q: '', sort: false };
function readUrl() {
  const p = new URLSearchParams(location.search), tab = p.get('stage') || p.get('count');
  st.tab = TABS.some(t => t[0] === tab) ? tab : 'inbox';
  st.q = p.get('q') || '';
  st.sort = p.get('sort') === '1';
  $('q').value = st.q;
  missing = false;
  reveal = p.get('open') === null ? null : Number(p.get('open'));
}
function go(push) {
  const p = new URLSearchParams();
  if (st.tab !== 'inbox') p.set('stage', st.tab);
  if (st.q.trim()) p.set('q', st.q.trim());
  if (st.sort) p.set('sort', '1');
  const u = location.pathname + (p.toString() ? '?' + p : '');
  if (u !== location.pathname + location.search) history[push ? 'pushState' : 'replaceState'](null, '', u);
  render();
}

// ── The ledger ──────────────────────────────────────────────────────────────
function normalise(raw) {
  const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.ideas) ? raw.ideas : null);
  if (!list) throw new Error('ledger.json is not a list of ideas');
  // The position in the file is the id that search and Home open by.
  return list.map((d, id) => {
    const repo = /^[A-Za-z0-9._-]+$/.test(d.repo || '') ? d.repo : '';
    let stage = String(d.stage || 'inbox').toLowerCase();
    if (stage === 'accepted') stage = 'proposals';
    // An idea that names a repo is being built, whatever its stage says.
    if (repo && stage !== 'archive') stage = 'building';
    if (!TABS.some(t => t[0] === stage && stage !== 'go')) stage = 'inbox';
    return {
      id, repo, stage, title: d.title || 'Untitled', summary: d.summary || '', verdict: d.verdict || '',
      kind: String(d.cls || d.kind || '').replace(/^\S+\s(?=[A-Z])/u, '').trim() || 'Unclassified',
      proof: PROOF[d.ev] || 'not scored', go: d.tone === 'good' && (stage === 'inbox' || stage === 'proposals'),
      url: /^https:\/\/github\.com\//.test(d.url || '') ? d.url : '',
    };
  });
}
const inTab = k => ideas.filter(d => k === 'go' ? d.go : d.stage === k);

// ── What was picked ─────────────────────────────────────────────────────────
// Kept in this browser, in the order it was picked, until the ledger moves the
// idea out of New. By title: a position changes when the file does.
const PICKED = 'ideas.sort.v1';
let picked = [];
try { const p = JSON.parse(localStorage.getItem(PICKED) || '[]'); if (Array.isArray(p)) picked = p.filter(x => Array.isArray(x) && PICKS.some(k => k[0] === x[1])); } catch (_) { /* start again */ }
const savePicks = () => { try { localStorage.setItem(PICKED, JSON.stringify(picked)); } catch (_) { /* this visit only */ } };
const pickOf = d => (picked.find(p => p[0] === d.title) || [])[1];

// ── Drawing ─────────────────────────────────────────────────────────────────
const clock = t => new Date(t).toLocaleString([], new Date(t).toDateString() === new Date().toDateString() ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const fresh = () => readOk && Date.now() - readAt < 3 * LEDGER_S * 1000;
// Redraw only on a change, and keep the keyboard where it was.
function put(id, html) {
  const el = $(id), was = document.activeElement, key = el.contains(was) && was.dataset.key;
  if (el.innerHTML === html) return;
  el.innerHTML = html;
  if (key) [...el.querySelectorAll('[data-key]')].find(x => x.dataset.key === key)?.focus({ preventScroll: true });
}
const CHEV = '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';
const stands = d => d.verdict ? '<p><b>Where it stands:</b> ' + esc(d.verdict) + '</p>' : '';
function row(d) {
  const on = opened.has(d.id), name = (TABS.find(t => t[0] === d.stage) || [])[1];
  const btn = '<button type="button" data-open="' + d.id + '" data-key="row ' + d.id + '" aria-expanded="' + on + '"><b>' + esc(d.title) + '</b><small class="' + (on ? '' : 'clip') + '">'
    + esc(on || !d.summary ? d.kind + ', ' + d.proof : d.summary) + '</small>' + CHEV + '</button>';
  if (!on) return '<li>' + btn + '</li>';
  return '<li>' + btn + '<div class="inside"><p>' + esc(d.summary || 'No description yet.') + '</p>' + stands(d)
    + '<p class="soft">' + esc(d.go ? 'Ready to move' : name) + (d.repo ? ', in ' + esc(d.repo) : '') + '</p>'
    + (d.url || d.repo ? '<div class="acts">' + (d.repo ? '<a class="btn btn-secondary" data-key="work ' + d.id + '" href="/work/?q=' + encodeURIComponent(d.repo) + '">See its work</a>' : '')
      + (d.url ? '<a class="btn btn-secondary" data-key="gh ' + d.id + '" href="' + esc(d.url) + '" target="_blank" rel="noopener">Open on GitHub' + OUT + '</a>' : '') + '</div>' : '') + '</div></li>';
}
function renderSort(from) {
  const list = inTab('inbox'), left = list.filter(d => !pickOf(d)), done = list.length - left.length, d = left[0];
  $('sorttitle').textContent = d ? 'Sort new ideas' : list.length ? 'All sorted.' : from ? 'Nothing was new then.' : 'Nothing new to sort.';
  $('sortsum').textContent = (d ? done + 1 + ' of ' + list.length + (from ? '.' : '') : list.length ? 'Copy this and paste it to Claude, who files them.' : '') + from;
  $('sortbar').hidden = !d;
  $('sortbar').firstElementChild.style.width = done / list.length * 100 + '%';
  if (d) {
    put('sortbody', '<div class="one"><small>' + esc(d.kind) + '</small><h2 id="onetitle" tabindex="-1">' + esc(d.title) + '</h2><p>' + esc(d.summary || 'No description yet.') + '</p>' + stands(d) + '</div>'
      + '<div class="three">' + PICKS.map(([k], i) => '<button type="button" class="btn ' + (i ? 'btn-secondary' : 'btn-primary') + '" data-pick="' + k + '">' + k + '</button>').join('') + '</div>'
      + '<p class="soft">Keep it to work on next, park it for later, or archive it.</p>'
      + (done ? '<button type="button" class="btn btn-ghost" data-undo>Undo ' + esc((picked.filter(p => list.some(x => x.title === p[0])).pop() || [])[1].toLowerCase()) + '</button>' : ''));
    return;
  }
  const text = 'Sort the ideas inbox:\n' + PICKS.map(([k, head]) => [head, list.filter(x => pickOf(x) === k)]).filter(g => g[1].length)
    .map(([head, g]) => '\n' + head + ':\n' + g.map(x => '- ' + x.title).join('\n') + '\n').join('');
  put('sortbody', !list.length ? '' : '<ul class="list">' + list.map(x => '<li class="was"><b>' + esc(x.title) + '</b><span>' + pickOf(x) + '</span></li>').join('') + '</ul>'
    + '<div class="acts"><button type="button" class="btn btn-primary" data-copy="' + esc(text.trim()) + '">Copy for Claude</button><button type="button" class="btn btn-secondary" data-undo>Undo the last one</button><button type="button" class="btn btn-ghost" data-restart>Start again</button></div>');
}
function render() {
  const old = ideas && !fresh(), n = ideas ? inTab('archive').length : 0;
  const from = old ? (err ? ' Can’t read the ledger, so this is from ' : ' Reading the ledger… This is from ') + clock(readAt) + '.' : '';
  $('sub').textContent = !ideas ? (err ? 'Can’t read the ledger. ' + err : 'Reading the ledger…') : ideas.length - n + ' in play, ' + n + ' archived.' + from;
  $('browse').hidden = st.sort && !!ideas;
  $('sort').hidden = !st.sort || !ideas;
  $('page').hidden = !ideas;
  $('tosort').hidden = !ideas || !inTab('inbox').length;
  if (!ideas) return;
  if (st.sort) { renderSort(from); return; }
  const all = inTab('inbox'), left = all.filter(d => !pickOf(d)).length;
  $('tosort').textContent = !left ? 'See what you picked' : left < all.length ? 'Keep sorting, ' + left + ' left' : 'Sort ' + left + (left === 1 ? ' new idea' : ' new ideas');
  const w = st.q.toLowerCase().split(/\s+/).filter(Boolean);
  $('picks').hidden = w.length > 0;
  put('picks', TABS.map(([k, name]) => '<button type="button" data-tab="' + k + '" data-key="' + k + '" aria-pressed="' + (st.tab === k) + '"><b>' + inTab(k).length + '</b>' + name + '</button>').join(''));
  const title = d => w.every(x => d.title.toLowerCase().includes(x));
  const list = !w.length ? inTab(st.tab)
    : ideas.filter(d => { const h = [d.title, d.summary, d.verdict, d.kind, d.repo].join(' ').toLowerCase(); return w.every(x => h.includes(x)); })
      .sort((a, b) => (a.stage === 'archive') - (b.stage === 'archive') || title(b) - title(a));
  $('list').hidden = !list.length;
  put('list', list.map(row).join(''));
  $('said').textContent = (missing ? 'That idea isn’t in the ledger any more. ' : '') + (w.length ? (list.length ? list.length + ' found, archive included' : 'No idea matches that.') : list.length ? '' : 'Nothing here.');
  $('said').hidden = !$('said').textContent;
  if (reveal !== null && (readOk || err)) show();
}
// Brings the idea named in the address into view, once.
function show() {
  const id = reveal, d = ideas[id];
  // An old copy can't say it is gone: keep looking until a good read.
  if (!d && !readOk) return;
  reveal = null;
  if (!d) { missing = true; render(); return; }
  opened.add(id);
  st.q = ''; $('q').value = '';
  if (!(st.tab === 'go' && d.go)) st.tab = d.stage;
  go(false);
  const el = document.querySelector('#list [data-open="' + id + '"]');
  el.scrollIntoView({ block: 'center' });
  el.focus({ preventScroll: true });
}

// ── Loading ─────────────────────────────────────────────────────────────────
const CACHE = 'ideas.cache.v1';  // Home and search read and write it too
const apply = c => { ideas = normalise(c.data); readAt = c.at; };
async function fetchLedger() {
  const r = await fetch('/api/ledger.json', { headers: { Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(20000) })
    .catch(e => { throw new Error(e.name === 'TimeoutError' ? 'GitHub took too long.' : 'No connection.'); });
  if (r.status === 401 || r.status === 403) throw new Error('GitHub refused the token. Set READ_GITHUB_TOKEN in docker/proxy/.env (docker/ideas/README.md).');
  if (r.status === 404) throw new Error('No ledger.json yet. Set IDEAS_LEDGER_REPO in docker/proxy/.env, and have the ledger build write ledger.json (docker/ideas/README.md).');
  if (!r.ok) throw new Error('GitHub answered ' + r.status + '.');
  return { data: await r.json(), at: Date.now() };
}
async function load() {
  if (loading) return;
  loading = true;
  try {
    const c = await fetchLedger();
    apply(c);
    err = null; readOk = true;
    try { localStorage.setItem(CACHE, JSON.stringify(c)); } catch (_) { /* no room: the next visit starts empty */ }
  } catch (e) { err = e.message; readOk = false; }
  loading = false;
  render();
}

// ── Taps ────────────────────────────────────────────────────────────────────
const top0 = () => { document.querySelector('.app-main').scrollTop = 0; };
$('picks').addEventListener('click', e => {
  const b = e.target.closest('[data-tab]');
  if (b) { st.tab = b.dataset.tab; missing = false; reveal = null; go(true); }
});
$('list').addEventListener('click', e => {
  const b = e.target.closest('[data-open]');
  if (!b) return;
  const id = Number(b.dataset.open);
  reveal = null;
  if (opened.has(id)) opened.delete(id); else opened.add(id);
  render();
});
$('q').addEventListener('focus', () => { reveal = null; });
$('q').addEventListener('input', e => { st.q = e.target.value; missing = false; go(false); });
$('refresh').addEventListener('click', load);
$('tosort').addEventListener('click', () => { st.sort = true; missing = false; reveal = null; go(true); top0(); $('sorttitle').focus({ preventScroll: true }); });
$('back').addEventListener('click', () => { st.sort = false; go(true); top0(); $('tosort').focus({ preventScroll: true }); });
$('sortbody').addEventListener('click', e => {
  const b = e.target.closest('[data-pick], [data-undo], [data-restart]');
  if (!b) return;
  const inbox = inTab('inbox');
  // Forget picks for ideas that have moved on, so Undo is always about this list.
  picked = picked.filter(p => inbox.some(d => d.title === p[0]));
  if (b.dataset.pick) picked.push([inbox.find(d => !pickOf(d)).title, b.dataset.pick]);
  else if ('undo' in b.dataset) picked.pop();
  else picked = [];
  savePicks();
  render();
  top0();
  ($('onetitle') || $('sorttitle')).focus({ preventScroll: true });
});
window.addEventListener('popstate', () => { readUrl(); render(); });

(function start() {
  readUrl();
  try { const c = JSON.parse(localStorage.getItem(CACHE) || 'null'); if (c && c.data) apply(c); } catch (_) { /* an old copy in another shape */ }
  render();
  load();
  let asked = Date.now();
  const due = () => { if (document.hidden) return; render(); if (Date.now() - asked >= LEDGER_S * 1000 - 5000) { asked = Date.now(); load(); } };
  setInterval(due, 30000);
  document.addEventListener('visibilitychange', due);
})();
