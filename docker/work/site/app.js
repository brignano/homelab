// Work — open issues and PRs across the fleet repos, read live from GitHub on
// every load (homelab#386). Read-only: the only call is POST /api/graphql,
// which Caddy forwards to api.github.com with a read-only token it holds. The
// browser never sees the token.
//
// Status follows the fleet standard's table ("Status, priority and blocked" in
// brignano/ai-tools fleet/README.md), computed from labels here instead of by
// the fleet-board Action. Which repos count comes from ai-tools fleet/board.yml
// at load, so a repo added there shows up with no change to this page.
'use strict';
// The GitHub reads and the status rules live in data.js, loaded first.

const SEC = { you: 'Waiting on you', doing: 'In progress', next: 'Up next', held: 'Blocked or held' };
const COUNT_LABEL = { you: 'Waiting on you', doing: 'In progress', next: 'Ready', held: 'Blocked or held' };
// The one-line counts on a phone use the repo table's short words.
const COUNT_SHORT = { you: 'you', doing: 'doing', next: 'ready', held: 'held' };
const SORTS = { fleet: 'Fleet order', prio: 'Priority', new: 'Newest', old: 'Oldest', upd: 'Recently updated', idle: 'Longest idle' };

// Optional repo -> Claude project URL map for Start's "Open project" link.
// Lives in config.json beside this file; a missing file or repo falls back to
// claude.ai/code.
let PROJECTS = {};

let items = [], done = [], boardRepos = [], loadedAt = null;
// The view lives in the URL (?repo=&group=&sort=&status=&open=), so refresh,
// Back/Forward and bookmarks all land on the same view. Defaults are left out.
const DEFAULTS = { repo: 'All', group: 'status', sort: 'fleet', status: null, open: null };
let st = { ...DEFAULTS, q: '' };
// An item named in the address (search, a bookmark) is brought into view once.
let reveal = null;
function readUrl() {
  const p = new URLSearchParams(location.search);
  // Older links: the home page's totals use #you, #doing, #next, #held and the
  // Ideas page uses #repo=<name>. They still work and are rewritten as a query.
  const h = decodeURIComponent(location.hash.slice(1));
  if (['you', 'doing', 'next', 'held'].includes(h)) { p.set('status', h); p.delete('repo'); }
  if (h.startsWith('repo=')) { p.set('repo', h.slice(5)); p.delete('status'); }
  const pick = (k, ok, d) => (ok.includes(p.get(k)) ? p.get(k) : d);
  Object.assign(st, {
    repo: p.get('repo') || DEFAULTS.repo,
    group: pick('group', ['status', 'repo'], DEFAULTS.group),
    sort: pick('sort', Object.keys(SORTS), DEFAULTS.sort),
    status: pick('status', ['you', 'doing', 'next', 'held'], null),
    open: p.get('open') || null,
    showAll: false,
  });
  reveal = st.open;
}
function urlFor() {
  const p = new URLSearchParams();
  for (const k of Object.keys(DEFAULTS)) if (st[k] && st[k] !== DEFAULTS[k]) p.set(k, st[k]);
  const qs = p.toString();
  return location.pathname + (qs ? '?' + qs : '');
}
// push = true for a real change of view (Back returns to the one before);
// false for expanding a row, which only rewrites the current entry.
function nav(push = true) {
  const u = urlFor();
  if (u !== location.pathname + location.search + location.hash) history[push ? 'pushState' : 'replaceState'](null, '', u);
  render();
}
readUrl();
if (location.hash) history.replaceState(null, '', urlFor());
window.addEventListener('popstate', () => { readUrl(); render(); });
const save = () => {};

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// The last good load is kept in this browser and drawn at once on the next
// visit, then replaced when GitHub answers (about 2-3 s). It is this viewer's
// copy of what the token already shows them; nothing is cached server-side.
const CACHE = 'work.cache.v1';
let updating = false;

function apply(c) {
  boardRepos = c.repos;
  items = classify(c.nodes);
  done = c.done;
  loadedAt = new Date(c.at);
  render();
}

async function load() {
  updating = true;
  let shown = false;
  if (!loadedAt) {
    try { const c = JSON.parse(localStorage.getItem(CACHE) || 'null'); if (c && c.nodes) { apply(c); shown = true; } } catch (_) {}
  }
  if (!shown && !loadedAt) $('sub').textContent = 'Reading GitHub…';
  else render();
  try {
    const c = await fetchWork();
    updating = false;
    apply(c);
    try { localStorage.setItem(CACHE, JSON.stringify(c)); } catch (_) {}
  } catch (e) {
    updating = false;
    if (loadedAt) { render(); $('sub').textContent += ' · could not refresh: ' + e.message; return; }
    $('sub').textContent = 'Could not read GitHub';
    $('lists').innerHTML = '<div class="state err" role="alert">' + esc(e.message) + '</div>';
  }
}


// ── Rendering ───────────────────────────────────────────────────────────────

const SZ = { S: 0, M: 1 };
function sorter(a, b) {
  switch (st.sort) {
    case 'prio': return a.p - b.p || b.c - a.c;
    case 'new': return a.c - b.c;
    case 'old': return b.c - a.c;
    case 'upd': return a.uh - b.uh;
    case 'idle': return b.uh - a.uh;
    default: return a.p - b.p || (SZ[a.size] ?? 2) - (SZ[b.size] ?? 2) || b.c - a.c;
  }
}
// Waiting on you: PRs ready to merge first, whatever the sort.
const youSort = (a, b) => (a.pill && a.pill[0] === 'Ready to merge' ? 0 : 1) - (b.pill && b.pill[0] === 'Ready to merge' ? 0 : 1) || sorter(a, b);

// Bot bodies (Dependabot, Renovate) are HTML mixed into Markdown. Drop the
// collapsed <details> release notes, turn <code> into backticks, strip every
// other tag, and decode the few entities GitHub emits. The result is plain
// text that md() then escapes, so nothing from a body is ever rendered as markup.
function plain(text) {
  if (!/<[a-z!\/]/i.test(text)) return text;
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<details[\s\S]*?<\/details>/gi, '')
    .replace(/<details[\s\S]*$/i, '')
    .replace(/<\/?code>/gi, '`')
    .replace(/<\/(p|li|ul|ol|h\d|blockquote|summary)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n');
}

// A small Markdown subset: paragraphs, bullet lists, `code`. Everything is
// escaped first, so a body can never inject markup.
function md(text) {
  text = plain(text);
  const blocks = [];
  let list = null, para = [];
  const inline = s => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  const flush = () => { if (para.length) { blocks.push('<p>' + inline(para.join(' ')) + '</p>'); para = []; } if (list) { blocks.push('<ul>' + list.map(li => '<li>' + inline(li) + '</li>').join('') + '</ul>'); list = null; } };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const li = line.match(/^[-*]\s+(?:\[[ xX]\]\s+)?(.*)$/);
    if (!line || /^<!--/.test(line)) { flush(); continue; }
    if (li) { if (para.length) { blocks.push('<p>' + inline(para.join(' ')) + '</p>'); para = []; } (list = list || []).push(li[1]); continue; }
    if (list) flush();
    para.push(line.replace(/^#+\s*/, ''));
  }
  flush();
  return blocks.join('');
}

function details(d) {
  const prob = section(d.body, 'Problem');
  const ac = section(d.body, 'Acceptance criteria');
  let html = '';
  if (prob || ac) {
    if (prob) html += '<div><h3>Problem</h3>' + md(prob) + '</div>';
    if (ac) html += '<div><h3>Acceptance criteria</h3>' + md(ac) + '</div>';
  } else if (d.body.trim()) {
    const first = plain(d.body).split(/\n\s*\n/).filter(p => p.trim() && !/^<!--/.test(p.trim())).slice(0, 2).join('\n\n');
    const short = plain(first).trim();
    html += '<div><h3>Description</h3>' + md(short.length > 500 ? short.slice(0, 500).replace(/\s+\S*$/, '') + ' …' : short) + '</div>';
  } else {
    html += '<div><p class="q">No description.</p></div>';
  }
  if (d.last) {
    const who = d.last.author ? d.last.author.login : 'someone';
    const lt = d.last.bodyText.replace(/\s+/g, ' ').trim();
    html += '<div><h3>Last comment · ' + esc(who) + ' · ' + esc(ago(days(d.last.createdAt))) + (days(d.last.createdAt) ? ' ago' : '') + '</h3><p class="q">' + esc(lt.length > 400 ? lt.slice(0, 400) + '…' : lt) + '</p></div>';
  }
  if (d.labels.length) html += '<div class="labels">' + d.labels.map(l => '<span>' + esc(l) + '</span>').join('') + '</div>';
  html += '<div class="acts"><a class="btn" href="' + esc(d.url) + '" target="_blank" rel="noopener">Open on GitHub</a>' +
    (d.prUrl ? '<a class="btn" href="' + esc(d.prUrl) + '" target="_blank" rel="noopener">Open PR</a>' : '') +
    (d.s === 'next' ? '<button class="start" type="button" data-ref="' + esc(d.id) + '">Start</button>' : '') + '</div>';
  return '<div class="det">' + html + '</div>';
}

function row(d, showStatus) {
  const open = st.open === d.id;
  const right = d.s === 'next' ? '<button class="start" type="button" data-ref="' + esc(d.id) + '">Start</button>'
    : '<span class="pill ' + (d.pill ? d.pill[1] : '') + '">' + esc(d.pill ? d.pill[0] : '') + '</span>';
  // On a phone only the ref and age show (.x is hidden there); tap the row
  // for the rest.
  const meta = [
    [showStatus ? SEC[d.s] : '', 'x'], [d.id, ''], [d.kind === 'PR' ? '' : (d.p < 4 ? 'p' + d.p : 'no priority') + (d.size ? ' · ' + d.size : ''), 'x'],
    ...d.meta.map(m => [m, 'x']), ['opened ' + ago(d.c), ''],
  ].filter(m => m[0]).map(([m, c]) => '<span' + (c ? ' class="' + c + '"' : '') + '>' + esc(m) + '</span>').join('') + (d.u >= IDLE_DAYS ? '<span class="stale">idle ' + d.u + 'd</span>' : '');
  return '<div class="row" data-id="' + esc(d.id) + '" aria-expanded="' + open + '">' +
    '<button class="t" type="button">' + (d.kind === 'PR' ? '<span class="k">PR</span>' : '') + esc(d.title) + '<span class="chev" aria-hidden="true">' + (open ? '−' : '+') + '</span></button>' +
    right + (d.ask ? '<div class="ask">' + esc(d.ask) + '</div>' : '') + '<div class="meta">' + meta + '</div>' + (open ? details(d) : '') + '</div>';
}

function block(title, list, cls, showStatus, cap) {
  const shown = cap && !st.showAll ? list.slice(0, cap) : list;
  const more = cap && list.length > cap ? '<button class="more" type="button" id="showall">' + (st.showAll ? 'Show top ' + cap : 'Show all ' + list.length) + '</button>' : '';
  return '<section><h2>' + esc(title) + ' <span class="n">' + list.length + '</span></h2><div class="list ' + (cls || '') + '">' +
    (shown.length ? shown.map(d => row(d, showStatus)).join('') : '<div class="empty">Nothing here.</div>') + more + '</div></section>';
}

function counts(r) {
  const z = items.filter(d => r === 'All' || d.repo === r);
  const c = s => z.filter(d => d.s === s).length;
  return { you: c('you'), doing: c('doing'), next: c('next'), held: c('held'), n: z.length };
}

// Time alone for today; a cached load from an earlier day also says the date,
// so a failed refresh never passes off old data as current.
function stamp(d) {
  const t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? t : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' + t;
}

function render() {
  if (!loadedAt) return;
  const active = [...new Set(items.map(d => d.repo))].sort((a, b) => { const x = counts(a), y = counts(b); return y.you - x.you || y.doing - x.doing || y.n - x.n || a.localeCompare(b); });
  const quiet = boardRepos.filter(r => !active.includes(r)).sort();
  if (st.repo !== 'All' && !boardRepos.includes(st.repo)) st.repo = 'All';
  const vis = items.filter(d => st.repo === 'All' || d.repo === st.repo);

  $('sub').textContent = boardRepos.length + ' repos · ' + (updating ? 'showing ' : 'read from GitHub at ') + stamp(loadedAt) + (updating ? ', updating…' : '');

  $('counts').innerHTML = ['you', 'doing', 'next', 'held'].map(s => '<button type="button" class="count' + (s === 'you' ? ' you' : '') + '" data-s="' + s + '" aria-pressed="' + (st.status === s) + '"><b>' + vis.filter(d => d.s === s).length + '</b><span><span class="long">' + COUNT_LABEL[s] + '</span><span class="short">' + COUNT_SHORT[s] + '</span></span></button>').join('');
  const f = $('filt'); f.hidden = !st.status;
  if (st.status) f.innerHTML = 'Only ' + esc(COUNT_LABEL[st.status]) + ' <button type="button" id="clearf" aria-label="Show every status">×</button>';

  // Repo menu (phone) and repo table (desktop): busiest first, quiet ones apart.
  const q = st.q.toLowerCase(), match = r => !q || r.toLowerCase().includes(q);
  const sub = r => { const c = counts(r); return [c.you ? '<span class="y">' + c.you + ' you</span>' : '', c.doing ? c.doing + ' doing' : '', c.next ? c.next + ' next' : '', c.held ? c.held + ' held' : ''].filter(Boolean).join(' · '); };
  $('repoitems').innerHTML =
    '<button type="button" role="menuitemradio" data-r="All" aria-checked="' + (st.repo === 'All') + '"><b>All repos</b><small>' + items.length + ' open across ' + active.length + ' repos</small></button>' +
    active.filter(match).map(r => '<button type="button" role="menuitemradio" data-r="' + esc(r) + '" aria-checked="' + (st.repo === r) + '"><b>' + esc(r) + '</b><small>' + sub(r) + '</small></button>').join('') +
    (quiet.filter(match).length ? '<div class="sep">Nothing open</div>' + quiet.filter(match).map(r => '<button type="button" class="quiet" role="menuitemradio" data-r="' + esc(r) + '" aria-checked="' + (st.repo === r) + '"><b>' + esc(r) + '</b></button>').join('') : '');
  $('repolbl').textContent = st.repo === 'All' ? 'All repos' : st.repo;
  const td = (v, y) => '<td class="' + (v ? (y ? 'you' : '') : 'z') + '">' + v + '</td>';
  const tr = r => { const c = counts(r); return '<tr data-r="' + esc(r) + '" class="' + (st.repo === r ? 'sel' : '') + '" tabindex="0"><td>' + esc(r) + '</td>' + td(c.you, 1) + td(c.doing) + td(c.next) + td(c.held) + '</tr>'; };
  const sq = ($('sidesearch').value || '').toLowerCase();
  $('repotab').innerHTML = tr('All') + active.filter(r => !sq || r.toLowerCase().includes(sq)).map(tr).join('');
  $('sidefoot').textContent = 'Busiest first.' + (quiet.length ? ' ' + quiet.length + ' repo' + (quiet.length > 1 ? 's' : '') + ' with nothing open ' + (quiet.length > 1 ? 'are' : 'is') + ' hidden.' : '') + ' life, people and ideas are never shown.';

  let h = '';
  if (st.group === 'status') {
    const g = s => vis.filter(d => d.s === s).sort(s === 'you' ? youSort : sorter);
    if (st.status) h += block(COUNT_LABEL[st.status], g(st.status), st.status === 'you' ? 'you' : '');
    else h += block(SEC.you, g('you'), 'you') + '<div class="grid3">' + block(SEC.doing, g('doing')) + block(SEC.next, g('next'), '', false, 5) + block(SEC.held, g('held')) + '</div>';
  } else {
    const v2 = vis.filter(d => !st.status || d.s === st.status);
    const repos = active.filter(r => v2.some(d => d.repo === r));
    h += repos.length ? '<div class="reposec">' + repos.map(r => block(r, v2.filter(d => d.repo === r).sort(sorter), '', true)).join('') + '</div>' : '<div class="state">Nothing open here.</div>';
  }
  $('lists').innerHTML = h;
  if (reveal && items.some(d => d.id === reveal)) {
    const el = document.querySelector('.row[data-id="' + CSS.escape(reveal) + '"]');
    if (!el && !st.showAll) { st.showAll = true; render(); return; }
    reveal = null;
    if (el) el.scrollIntoView({ block: 'center' });
  }

  const idle = vis.filter(d => d.u >= IDLE_DAYS).length;
  const stalled = vis.filter(d => d.stalled).length;
  const noPrio = vis.filter(d => d.kind === 'Issue' && d.p === 4).length;
  const p1 = active.filter(r => items.filter(d => d.repo === r && d.kind === 'Issue' && d.p === 1).length > 2);
  const tidy = [
    idle ? '<button type="button" class="lnk" data-sort="idle">' + idle + ' idle ' + IDLE_DAYS + '+ days</button>' : '',
    stalled ? '<button type="button" class="lnk" data-s="doing">' + stalled + ' claimed but stalled</button>' : '',
    noPrio ? '<span>' + noPrio + ' with no priority</span>' : '',
    ...p1.map(r => '<button type="button" class="lnk" data-r="' + esc(r) + '">' + esc(r) + ' has ' + items.filter(d => d.repo === r && d.p === 1).length + ' p1s (limit 2)</button>'),
  ].filter(Boolean);
  $('tidy').innerHTML = tidy.length ? '<span>Tidy-up:</span>' + tidy.join('') : '';

  const dv = done.filter(x => st.repo === 'All' || x.repository.name === st.repo);
  $('donebox').hidden = !dv.length;
  $('donesum').textContent = 'Done this week · ' + dv.length;
  $('done').innerHTML = dv.map(x => '<a class="row" href="' + esc(x.url) + '" target="_blank" rel="noopener"><span class="t">' + (x.__typename === 'PullRequest' ? '<span class="k">PR</span>' : '') + esc(x.title) + '</span><span class="pill ok">' + (x.merged ? 'Merged' : 'Done') + '</span><div class="meta"><span>' + esc(x.repository.name + '#' + x.number) + '</span><span>' + esc(ago(days(x.closedAt))) + (days(x.closedAt) ? ' ago' : '') + '</span></div></a>').join('');

  document.querySelectorAll('#group button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === st.group));
  document.querySelectorAll('#sortmenu button').forEach(b => b.setAttribute('aria-checked', b.dataset.v === st.sort));
  $('sortlbl').textContent = SORTS[st.sort] || SORTS.fleet;
  save();
}

// ── Interaction ─────────────────────────────────────────────────────────────

function closeMenus() {
  for (const [m, b] of [['sortmenu', 'sortbtn'], ['repomenu', 'repobtn']]) { $(m).hidden = true; $(b).setAttribute('aria-expanded', 'false'); }
}
function toggleMenu(m, b, focus) {
  const opening = $(m).hidden;
  closeMenus();
  if (opening) { $(m).hidden = false; $(b).setAttribute('aria-expanded', 'true'); const el = focus(); if (el) el.focus(); }
}

document.addEventListener('click', e => {
  const t = e.target;
  // The tidy-up links sit under the list they change: start at its top.
  if (t.closest('#tidy button')) document.querySelector('.app-main').scrollTop = 0;
  const start = t.closest('.start');
  if (start) {
    const ref = start.dataset.ref, cmd = 'build ' + ref, repo = ref.split('#')[0];
    try { navigator.clipboard.writeText(cmd).catch(() => {}); } catch (_) {}
    $('tcmd').textContent = cmd; $('tproj').textContent = repo;
    $('topen').href = PROJECTS[repo] || 'https://claude.ai/code';
    const toast = $('toast'); toast.hidden = false; clearTimeout(window.__toast); window.__toast = setTimeout(() => { toast.hidden = true; }, 5000);
    return;
  }
  if (t.closest('#sortbtn')) return toggleMenu('sortmenu', 'sortbtn', () => $('sortmenu').querySelector('[aria-checked=true]'));
  if (t.closest('#repobtn')) return toggleMenu('repomenu', 'repobtn', () => $('reposearch'));
  const si = t.closest('#sortmenu [data-v]');
  if (si) { st.sort = si.dataset.v; closeMenus(); return nav(); }
  const ri = t.closest('#repomenu [data-r]');
  if (ri) { st.repo = ri.dataset.r; st.showAll = false; closeMenus(); return nav(); }
  if (!t.closest('.menu')) closeMenus();
  if (t.closest('#clearf')) { st.status = null; return nav(); }
  if (t.closest('#showall')) { st.showAll = !st.showAll; return render(); }
  const cs = t.closest('.count, .lnk[data-s]');
  if (cs) { st.status = cs.classList.contains('lnk') ? cs.dataset.s : (st.status === cs.dataset.s ? null : cs.dataset.s); return nav(); }
  const ls = t.closest('.lnk[data-sort]');
  if (ls) { st.sort = ls.dataset.sort; st.status = null; return nav(); }
  const rr = t.closest('#repotab [data-r], .lnk[data-r]');
  if (rr) { st.repo = rr.dataset.r; st.showAll = false; return nav(); }
  const g = t.closest('#group button');
  if (g) { st.group = g.dataset.v; return nav(); }
  if (t.closest('.det')) return;
  const r = t.closest('#lists .row');
  if (r) { st.open = st.open === r.dataset.id ? null : r.dataset.id; nav(false); }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeMenus();
  const tr = e.target.closest && e.target.closest('#repotab tr');
  if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); st.repo = tr.dataset.r; nav(); }
});
$('reposearch').addEventListener('input', e => { st.q = e.target.value; render(); });
$('sidesearch').addEventListener('input', () => render());
$('refresh').addEventListener('click', () => load());

fetch('config.json').then(r => r.ok ? r.json() : {}).then(c => { PROJECTS = (c && c.projects) || {}; }).catch(() => {});
load();

// Stay current while the page is open: every 2 minutes while the tab is
// visible, and straight away when you come back to it. All from the browser, so
// nothing runs on a schedule and no Claude tokens or Actions minutes are spent.
// (GitHub search allows 30 requests a minute; one load makes about 7.)
const POLL_MS = 120000;
function refreshIfDue() {
  if (document.hidden || updating) return;
  if (!loadedAt || Date.now() - loadedAt.getTime() >= POLL_MS - 5000) load();
}
setInterval(refreshIfDue, POLL_MS);
document.addEventListener('visibilitychange', refreshIfDue);

// On a phone the filters sit behind one Filter button (homelab#461); from
// 960px of room they always show and the button is hidden.
$('filterbtn').addEventListener('click', e => {
  const open = $('toolbar').classList.toggle('open');
  e.currentTarget.setAttribute('aria-expanded', String(open));
});
