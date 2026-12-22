// Work — what is waiting on Anthony, what is being built, and what is next,
// across the fleet repos, read live from GitHub (homelab#386, #535). Read-only:
// the only call is POST /api/graphql, which Caddy forwards to api.github.com
// with a read-only token it holds. The browser never sees the token.
//
// The reads and the status rules live in data.js, the cards with an answer to
// copy in /platform/asks.js. Both load first.
'use strict';

const WORK_S = 120;            // one load is about seven GitHub searches
const TABS = [['you', 'Needs you'], ['doing', 'Being built'], ['next', 'Ready'], ['held', 'On hold']];
const IDLE = 30;               // days; the same as Fleet backlog health
const SIZE = { S: 'small', M: 'medium', L: 'large' };
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const OUT = '<span class="visually-hidden"> (opens in a new tab)</span>';

let items = null, readAt = 0, err = null, readOk = false, loading = false;
const opened = new Set();
// An item named in the address (search, Home, a bookmark). It is shown at once
// from the saved copy (seen), then again from the first good read, because it can
// have moved to another list since. A tap in between calls that off.
let reveal = null, seen = false, missing = false;

// ── The address ─────────────────────────────────────────────────────────────
// ?status=&q=&open= hold the view, so refresh, Back and bookmarks land on it.
// Older links also used ?repo= and #you: they still work.
const st = { tab: 'you', q: '' };
function readUrl() {
  const p = new URLSearchParams(location.search), h = decodeURIComponent(location.hash.slice(1));
  const tab = p.get('status') || h;
  st.tab = TABS.some(t => t[0] === tab) ? tab : 'you';
  st.q = p.get('q') || p.get('repo') || (h.startsWith('repo=') ? h.slice(5) : '');
  $('q').value = st.q;
  reveal = p.get('open'); seen = missing = false;
  if (reveal) opened.add(reveal);
}
function go(push) {
  const p = new URLSearchParams();
  if (st.tab !== 'you') p.set('status', st.tab);
  if (st.q.trim()) p.set('q', st.q.trim());
  const u = location.pathname + (p.toString() ? '?' + p : '');
  if (u !== location.pathname + location.search) history[push ? 'pushState' : 'replaceState'](null, '', u);
  render();
}

// ── Words ───────────────────────────────────────────────────────────────────
const clock = t => new Date(t).toLocaleString([], new Date(t).toDateString() === new Date().toDateString() ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
// Trusted only while it is recent: a phone reopened hours later starts from old.
const fresh = () => readOk && Date.now() - readAt < 5 * WORK_S * 1000;
const state = d => d.s === 'next' ? 'Ready' : d.pill[0];
function stands(d) {
  const by = (d.meta.find(m => /^(by|from) /.test(m)) || '').replace('[bot]', '');
  const word = {
    'Blocked': 'Blocked' + (by ? ' ' + by : ''), 'Paused': 'Paused', 'Lead': 'Someone who asked for a site', 'Bot': 'An update ' + by,
    'Proposed': d.meta.includes('release plan') ? 'A release plan' : by ? 'Suggested ' + by : 'Not decided yet',
    'Stalled': 'Stalled, ' + 'no activity for ' + d.u + (d.u === 1 ? ' day' : ' days'),
  }[state(d)] || state(d);
  const checks = d.meta.find(m => /^checks/.test(m));
  return word + (checks ? ', ' + checks : '');
}
const lower = s => s.replace(/^./, c => c.toLowerCase());
// In a list the state is the list's name, so a ready row only says it when found.
const note = (d, all) => [d.repo, d.s === 'next' && !all ? '' : lower(stands(d)), d.s === 'next' && d.p === 1 ? 'do first' : '', d.s === 'next' && SIZE[d.size] || '', d.u >= IDLE ? 'untouched for ' + d.u + ' days' : ''].filter(Boolean).join(', ');

// ── Drawing ─────────────────────────────────────────────────────────────────
// Redraw only on a change, and keep the keyboard where it was.
function put(id, html) {
  const el = $(id), was = document.activeElement, key = el.contains(was) && was.dataset.key;
  if (el.innerHTML === html) return;
  el.innerHTML = html;
  if (key) [...el.querySelectorAll('[data-key]')].find(x => x.dataset.key === key)?.focus({ preventScroll: true });
}
const CHEV = '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';
function row(d, all) {
  const on = opened.has(d.id);
  const btn = '<button type="button" data-open="' + esc(d.id) + '" data-key="row ' + esc(d.id) + '" aria-expanded="' + on + '"><b>' + esc(d.title) + '</b><small>' + esc(note(d, all)) + '</small>' + CHEV + '</button>';
  if (!on) return '<li>' + btn + '</li>';
  const what = WorkData.question(d.s === 'you' ? d : { last: null, body: d.body }).replace(' Look first.', '');
  return '<li>' + btn + '<div class="inside"><p>' + esc(what) + '</p>'
    + '<p class="soft">' + esc(d.id) + ', opened ' + esc(new Date(Date.now() - d.c * 86400000).toLocaleDateString([], { month: 'short', day: 'numeric' })) + '</p>'
    + (d.s === 'you' ? Asks.buttons(d)
      : '<div class="acts">' + (d.s === 'next' ? '<button type="button" class="btn btn-primary" data-key="go ' + esc(d.id) + '" data-copy="' + esc('build ' + d.id) + '">Copy to start it</button>' : '')
        + '<a class="btn btn-secondary" data-key="gh ' + esc(d.id) + '" href="' + esc(d.prUrl || d.url) + '" target="_blank" rel="noopener">Open on GitHub' + OUT + '</a></div>')
    + '</div></li>';
}
const words = () => st.q.toLowerCase().split(/\s+/).filter(Boolean);
// The project you name comes first, then titles, then the rest.
function found() {
  const w = words(), f = w.join(' ');
  const hay = d => (d.title + ' ' + d.id + ' ' + note(d, true) + ' ' + d.body).toLowerCase();
  const rank = d => d.repo.toLowerCase() === f || d.id.toLowerCase() === f ? 0 : w.every(x => d.title.toLowerCase().includes(x)) ? 1 : 2;
  const tab = d => TABS.findIndex(t => t[0] === d.s);
  return items.filter(d => w.every(x => hay(d).includes(x))).sort((a, b) => rank(a) - rank(b) || tab(a) - tab(b) || order(a, b));
}
const order = (a, b) => a.s === 'doing' && b.s === 'doing' ? a.uh - b.uh : a.p - b.p || b.c - a.c;

function render() {
  const old = items && !fresh();
  $('sub').textContent = !items ? (err ? 'Can’t read GitHub. ' + err : 'Reading GitHub…')
    : items.length + ' open across ' + new Set(items.map(d => d.repo)).size + ' projects.'
      + (old ? (err ? ' Can’t read GitHub, so this is from ' : ' Reading GitHub… This is from ') + clock(readAt) + '.' : '');
  $('page').hidden = !items;
  if (!items) return;
  const searching = words().length > 0, mine = Asks.mine(items);
  $('picks').hidden = searching;
  put('picks', TABS.map(([k, name]) => '<button type="button" data-tab="' + k + '" data-key="' + k + '" aria-pressed="' + (st.tab === k) + '"><b>' + items.filter(d => d.s === k).length + '</b>' + name + '</button>').join(''));
  const list = searching ? found() : st.tab === 'you' ? mine : items.filter(d => d.s === st.tab).sort(order);
  const cards = !searching && st.tab === 'you';
  $('list').className = cards ? 'asks' : 'list';
  $('list').hidden = !list.length;
  put('list', list.map(cards ? Asks.card : d => row(d, searching)).join(''));
  $('said').textContent = (missing ? missing + ' isn’t open any more. ' : '')
    + (searching ? (list.length ? list.length + ' found' : 'Nothing matches. Try a project name, like driftwood.')
    : cards ? (list.length ? 'Tap an answer to copy it, then paste it to Claude.' : fresh() ? 'You’re caught up.' : 'Nothing was waiting at ' + clock(readAt) + '.')
    : list.length ? '' : 'Nothing here.');
  $('said').hidden = !$('said').textContent;
  if (reveal && (readOk || !seen)) show();
}
// Brings the item named in the address into view.
function show() {
  const d = items.find(x => x.id === reveal);
  if (!d) { if (fresh()) { missing = reveal; reveal = null; render(); } return; }
  const id = reveal, again = seen;
  if (readOk) reveal = null; else seen = true;
  if (st.q) { st.q = ''; $('q').value = ''; }
  st.tab = d.s;
  go(false);
  const el = [...document.querySelectorAll('#list [data-open], #list .ask')].find(x => (x.dataset.open || x.dataset.id) === id);
  if (!el) return;
  el.scrollIntoView({ block: again ? 'nearest' : 'center' });
  el.focus({ preventScroll: true });
}

// ── Loading ─────────────────────────────────────────────────────────────────
const CACHE = 'work.cache.v1';  // Home and search read and write it too
const apply = c => { items = WorkData.classify(c.nodes); readAt = c.at; };
async function load() {
  if (loading) return;
  loading = true;
  try {
    const c = await WorkData.fetchWork();
    apply(c);
    err = null; readOk = true;
    try { localStorage.setItem(CACHE, JSON.stringify(c)); } catch (_) { /* no room: the next visit starts empty */ }
  } catch (e) { err = e.message; readOk = false; if (seen) reveal = null; }
  loading = false;
  render();
}

// ── Taps ────────────────────────────────────────────────────────────────────
$('picks').addEventListener('click', e => {
  const b = e.target.closest('[data-tab]');
  if (b) { st.tab = b.dataset.tab; missing = false; reveal = null; go(true); }
});
$('list').addEventListener('click', e => {
  const b = e.target.closest('[data-open]');
  if (!b) return;
  const id = b.dataset.open;
  reveal = null;
  if (opened.has(id)) opened.delete(id); else opened.add(id);
  render();
});
$('q').addEventListener('focus', () => { reveal = null; });
$('q').addEventListener('input', e => { st.q = e.target.value; missing = false; go(false); });
$('refresh').addEventListener('click', load);
window.addEventListener('popstate', () => { readUrl(); render(); });

(function start() {
  readUrl();
  try { const c = JSON.parse(localStorage.getItem(CACHE) || 'null'); if (c && c.nodes) apply(c); } catch (_) { /* an old copy in another shape */ }
  render();
  load();
  let asked = Date.now();
  const due = () => { if (document.hidden) return; render(); if (Date.now() - asked >= WORK_S * 1000 - 5000) { asked = Date.now(); load(); } };
  setInterval(due, 30000);
  document.addEventListener('visibilitychange', due);
})();
