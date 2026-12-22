// Home — the landing page at the bare homelab domain (homelab#395, #461).
//
// Three questions, in order: is everything working, what needs Anthony, and
// where is the app he came for. Plain files served by Caddy, no container.
// Everything is read on this same origin (docker/proxy/Caddyfile):
//   platform/health.js              the verdict and blocks, shared with Status
//   /api/graphql + /work-data.js    the Work page's own reads and status rules
//   /api/ledger.json                the Ideas page's ledger
//   /services.json                  the app list
// The box's own numbers live on Status.
'use strict';

const HEALTH_S = 60;
const WORK_S = 300;            // GitHub (Work, Ideas): a few calls each time
const ASKS_SHOWN = 5;
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// The Work and Ideas pages keep their last load here too: one copy, shared.
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (_) { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} },
};
const OUT = '<span class="visually-hidden"> (opens in a new tab)</span>';

let health = null, healthErr = null, services = null;
let work = null, workErr = null, workAt = 0, ideas = null;
let workOk = false;             // the last read of GitHub worked
// Trusted only while it is recent: a phone reopened hours later starts from old.
const fresh = () => workOk && Date.now() - workAt < 2 * WORK_S * 1000;
const clock = t => new Date(t).toLocaleString([], new Date(t).toDateString() === new Date().toDateString() ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// Redraw only on a change, and keep the keyboard where it was.
function put(id, html) {
  const el = $(id), was = document.activeElement, key = el.contains(was) && was.dataset.key;
  if (el.innerHTML === html) return;
  el.innerHTML = html;
  if (key) [...el.querySelectorAll('[data-key]')].find(x => x.dataset.key === key)?.focus({ preventScroll: true });
}

// ── What needs him ──────────────────────────────────────────────────────────
const clean = t => String(t || '').replace(/<[^>]*>/g, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim();
function sentence(t) {
  const s = clean(t), m = s.match(/^(.{20,220}?[.?!])(\s|$)/);
  return m ? m[1] : s.length > 200 ? s.slice(0, 200).replace(/\s\S*$/, '') + '…' : s;
}
const answers = it => it.pill[0] === 'Ready to merge'
  ? [['Merge it', 'Merge it: ' + it.link], ['Not yet', 'Don’t merge this yet: ' + it.link + '. Ask me what should change.']]
  : [['Help me decide', 'Help me decide this: ' + it.link + '. Explain it in plain words and recommend one answer.'], ['Not now', 'Not now: pause ' + it.link + ' and take it off my list.']];
function renderYou() {
  const list = work ? work.filter(d => d.s === 'you').sort((a, b) => (b.pill[0] === 'Ready to merge') - (a.pill[0] === 'Ready to merge') || a.p - b.p || b.c - a.c) : [];
  $('yousum').hidden = false;
  // An empty list only means something when it was just read.
  $('yousum').textContent = !work ? (workErr ? 'Can’t read GitHub, so this list is missing. ' + workErr : 'Reading GitHub…')
    : fresh() ? (list.length ? 'Tap an answer to copy it, then paste it to Claude.' : 'You’re caught up.')
    : (workErr ? 'Can’t read GitHub. ' : 'Reading GitHub… ') + (list.length ? 'This list is from ' + clock(workAt) + '.' : 'Nothing was waiting at ' + clock(workAt) + '.');
  put('you', list.slice(0, ASKS_SHOWN).map(it => {
    it.link = it.askUrl || it.url;
    return '<li class="ask"><small>' + esc(it.repo) + (it.pill[0] === 'Ready to merge' ? ', ready to merge' : '') + '</small><h3>' + esc(it.title) + '</h3><p>' + esc(WorkData.question(it)) + '</p><div class="acts">'
      + answers(it).map(([label, text], i) => '<button type="button" class="btn ' + (i ? 'btn-secondary' : 'btn-primary') + '" data-key="' + esc(it.id + i) + '" data-copy="' + esc(text) + '">' + label + '</button>').join('')
      + '<a class="btn btn-ghost" data-key="' + esc(it.id) + '" href="' + esc(it.link) + '" target="_blank" rel="noopener">Look first' + OUT + '</a></div></li>';
  }).join('') + (list.length > ASKS_SHOWN ? '<li><a class="btn" href="/work/?status=you">All ' + list.length + ' in Work</a></li>' : ''));
}

// ── The rest ────────────────────────────────────────────────────────────────
const verdict = t => { if ($('verdict').textContent !== t) $('verdict').textContent = t; };
function renderHero() {
  put('rack', Health.rack(health));
  const from = health ? 'The blocks are from ' + clock(health.at * 1000) + '. ' : '';
  if (healthErr) {
    verdict('Can’t read the checks.');
    put('sub', from + 'Your apps may be fine: this page just can’t see them.');
  } else if (health && Health.old(health)) { verdict('Checking…'); put('sub', from); }
  if (!health || healthErr || Health.old(health)) return;
  verdict(Health.headline(health));
  const n = work && fresh() ? work.filter(d => d.s === 'you').length : null;
  const wrong = !health.internet || Health.bad(health).length || Health.lateJobs(health).length;
  const o = health.offsite;
  put('sub', [wrong ? '<a href="/status/">See what to do</a>.' : '',
    n == null ? '' : n ? (n === 1 ? 'One thing needs' : n + ' things need') + ' you.' : 'Nothing needs you.',
    !wrong && o && o.state === 'up' ? 'Last offsite backup: ' + esc(Health.when(o.at)) + '.' : ''].filter(Boolean).join(' '));
}
// He once read app tiles here as a repeat of the bar's Apps button (2026-12-20),
// then approved them in the one-site preview (2026-12-22).
function renderApps() {
  $('appsec').hidden = !services;
  if (!services) return;
  const state = new Map(health ? health.apps.map(a => [a.name, a.state]) : []);
  const pic = t => t.iconLight ? '<img class="lt" src="/icons/' + esc(t.iconLight) + '" alt=""><img class="dk" src="/icons/' + esc(t.icon) + '" alt="">' : '<img src="/icons/' + esc(t.icon) + '" alt="">';
  put('apps', services.sections.flatMap(s => s.tiles).filter(t => t.href.includes('{domain}')).map(t => {
    const s = state.get(t.name);
    return '<li><a' + (s === 'down' ? ' class="down"' : '') + ' data-key="' + esc(t.name) + '" href="' + esc(t.href.replace('{domain}', location.hostname)) + '" target="_blank" rel="noopener">' + pic(t) + '<span>' + esc(t.name) + '</span>' + (s === 'down' ? '<em>Down</em>' : s === 'nap' ? '<em>Asleep</em>' : '') + OUT + '</a></li>';
  }).join(''));
}
const row = (href, title, note) => '<li><a class="go" data-key="' + esc(href) + '" href="' + esc(href) + '"><b>' + esc(title) + '</b><small>' + esc(note) + '</small></a></li>';
function renderDoing() {
  const list = (work || []).filter(d => d.s === 'doing').sort((a, b) => a.uh - b.uh);
  $('doingsec').hidden = !list.length;
  $('doingall').textContent = 'All ' + list.length;
  put('doing', list.slice(0, 3).map(d => row('/work/?open=' + encodeURIComponent(d.id), d.title, d.repo + ', ' + d.pill[0].toLowerCase())).join(''));
}
// Same rule as the Ideas page: scored Go, not archived. The ones already being
// built are left out, because they have moved.
function renderIdeas() {
  const all = (ideas || []).filter(d => d.tone === 'good' && d.stage !== 'archive');
  const list = all.filter(d => !d.repo && d.stage !== 'building');
  $('gosec').hidden = !list.length;
  $('goall').textContent = 'All ' + all.length;
  put('go', list.slice(0, 3).map(d => row('/ideas/?open=' + d.i, d.title || 'Untitled', sentence(d.summary) || 'No description yet')).join(''));
}
function render() {
  // One section failing must never stop the rest of the page.
  for (const f of [renderHero, renderYou, renderApps, renderDoing, renderIdeas]) {
    try { f(); } catch (e) { console.error(f.name, e); }
  }
}

// ── Loading ─────────────────────────────────────────────────────────────────
const setWork = c => { work = WorkData.classify(c.nodes); workAt = c.at; };
const setIdeas = raw => { ideas = (Array.isArray(raw) ? raw : (raw && raw.ideas) || []).map((d, i) => ({ ...d, i, stage: String(d.stage || 'inbox').toLowerCase() })); };
async function loadHealth() {
  try { health = await Health.read(); healthErr = null; } catch (e) { healthErr = e; }
  render();
}
async function loadWork() {
  try { const c = await WorkData.fetchWork(); setWork(c); workErr = null; workOk = true; store.set('work.cache.v1', c); } catch (e) { workErr = e.message; workOk = false; }
  render();
}
async function loadIdeas() {
  try {
    const r = await fetch('/api/ledger.json', { headers: { Accept: 'application/json' }, cache: 'no-store' });
    if (!r.ok) throw new Error('ledger answered ' + r.status);
    const data = await r.json();
    setIdeas(data);
    store.set('ideas.cache.v1', { at: Date.now(), data });
  } catch (_) { /* keep the last copy, or leave the section out */ }
  render();
}

$('you').addEventListener('click', async e => {
  const c = e.target.closest('[data-copy]');
  if (!c) return;
  let ok = true;
  try { await navigator.clipboard.writeText(c.dataset.copy); } catch (_) { ok = false; }
  const t = $('toast');
  t.textContent = ok ? 'Copied. Paste it into the Build project.' : 'Couldn’t copy. The text: ' + c.dataset.copy;
  t.hidden = false;
  clearTimeout(t.timer);
  t.timer = setTimeout(() => { t.hidden = true; }, ok ? 4000 : 12000);
});

(function start() {
  const w = store.get('work.cache.v1'), i = store.get('ideas.cache.v1');
  try { if (w && w.nodes) setWork(w); if (i && i.data) setIdeas(i.data); } catch (_) { /* an old copy in another shape */ }
  render();
  fetch('/services.json').then(r => r.json()).then(j => { services = j; render(); }).catch(() => {});
  let asked = 0;
  const work5 = () => { asked = Date.now(); loadWork(); loadIdeas(); };
  const due = () => { if (document.hidden) return; render(); loadHealth(); if (Date.now() - asked >= WORK_S * 1000 - 5000) work5(); };
  due();
  setInterval(due, HEALTH_S * 1000);
  document.addEventListener('visibilitychange', due);
})();
