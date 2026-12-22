// Search on every page (homelab#523): work, ideas, apps and pages in one box.
// Opens from the bar or with "/" (or Ctrl/Cmd K). Read-only: it makes the same
// two calls Work and Ideas make, only once the box is opened, and shows each
// page's last saved copy until the fresh one arrives.
'use strict';
(function () {
  const dlg = document.getElementById('platform-search');
  const opener = document.getElementById('platform-find');
  if (!dlg || !opener) return;
  const q = document.getElementById('platform-q');
  const box = document.getElementById('platform-hits');
  const said = document.getElementById('platform-search-said');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const cached = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (_) { return null; } };
  const WORK_STATE = { you: 'Needs you', doing: 'Being built', next: 'Ready', held: 'On hold' };
  const STAGE = { inbox: 'New', proposals: 'Written up', accepted: 'Written up', building: 'Building', archive: 'Archive' };
  const FRESH_MS = 2 * 60 * 1000;

  const data = { pages: [], apps: [], work: null, ideas: null };
  const failed = new Set();
  let loadedAt = 0, active = 0, picked = null;

  const setWork = (c) => {
    const rows = globalThis.WorkData.classify(c.nodes);
    data.work = rows.map((d) => ({
      name: d.title, note: d.repo + ' · ' + WORK_STATE[d.s], href: '/work/?open=' + encodeURIComponent(d.id),
      hay: d.title + ' ' + d.id + ' ' + d.body, you: d.s === 'you',
    }));
  };
  // Position in the file is the id the Ideas page opens by.
  const setIdeas = (raw) => {
    const list = Array.isArray(raw) ? raw : (raw && raw.ideas) || [];
    data.ideas = list.map((d, i) => {
      const stage = d.repo && d.stage !== 'archive' ? 'building' : d.stage;
      return { name: d.title || 'Untitled', note: 'Idea · ' + (STAGE[stage] || 'New'), href: '/ideas/?open=' + i, hay: [d.title, d.summary, d.verdict, d.cls, d.repo].join(' '), old: stage === 'archive' };
    });
  };

  async function load() {
    if (Date.now() - loadedAt < FRESH_MS) return;
    loadedAt = Date.now();
    failed.clear();
    data.pages = [...document.querySelectorAll('.app-sidebar a[href]')].map((a) => ({
      name: a.querySelector('.app-sidebar-label').textContent, note: a.querySelector('.platform-hint').textContent, href: a.getAttribute('href'),
    }));
    const fresh = {};
    const step = (key, run) => run().then(() => { fresh[key] = true; }, () => { failed.add(key); loadedAt = 0; }).then(draw);
    await Promise.all([
      step('apps', async () => {
        const j = await (await fetch('/services.json')).json();
        data.apps = j.sections.flatMap((s) => s.tiles).filter((t) => !/^https:\/\/\{domain\}(\/|$)/.test(t.href))
          .map((t) => ({ name: t.name, note: t.desc || 'App', href: t.href.replace('{domain}', location.hostname), out: true, hay: t.name + ' ' + (t.desc || '') }));
      }),
      step('work', async () => {
        if (!globalThis.WorkData) await import('/work-data.js');
        const old = cached('work.cache.v1');
        if (!data.work && old && old.nodes) { setWork(old); draw(); }
        setWork(await globalThis.WorkData.fetchWork());
      }),
      step('ideas', async () => {
        const old = cached('ideas.cache.v1');
        if (!data.ideas && old && old.data) { setIdeas(old.data); draw(); }
        const r = await fetch('/api/ledger.json', { headers: { Accept: 'application/json' }, cache: 'no-store' });
        if (!r.ok) throw new Error(String(r.status));
        setIdeas(await r.json());
      }),
    ]);
  }

  const words = () => q.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = (x, w) => { const h = (x.hay || x.name + ' ' + x.note).toLowerCase(); return w.every((t) => h.includes(t)); };
  // A name that starts with the words, then one that holds them, then the rest.
  const rank = (x, f) => { const n = x.name.toLowerCase(); return (n.startsWith(f) ? 0 : n.includes(f) ? 1 : 2) + (x.old ? 3 : 0); };
  const marked = (name, w) => {
    if (!w.length) return esc(name);
    const re = new RegExp('(' + w.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
    return name.split(re).map((part, i) => (i % 2 ? '<mark>' + esc(part) + '</mark>' : esc(part))).join('');
  };

  function draw() {
    const w = words(), f = w.join(' ');
    const find = (list, max) => (list || []).filter((x) => matches(x, w)).sort((a, b) => rank(a, f) - rank(b, f)).slice(0, max);
    const groups = w.length
      ? [['Work', find(data.work, 8)], ['Ideas', find(data.ideas, 6)], ['Apps', find(data.apps, 5)], ['Pages', find(data.pages, 5)]]
      : [['Needs you', (data.work || []).filter((x) => x.you).slice(0, 5)], ['Pages', data.pages], ['Apps', data.apps.slice(0, 4)]];
    let i = 0;
    let html = groups.filter((g) => g[1].length).map(([title, list]) =>
      '<div role="group" aria-label="' + title + '"><p class="platform-hits-title" aria-hidden="true">' + title + '</p>' + list.map((x) =>
        '<a class="platform-hit" role="option" tabindex="-1" id="platform-hit-' + (i++) + '" href="' + esc(x.href) + '"' + (x.out ? ' target="_blank" rel="noopener"' : '') + '><b>' + marked(x.name, w) + '</b><small>' + esc(x.note) + (x.out ? '<span class="visually-hidden"> (opens in a new tab)</span>' : '') + '</small></a>').join('') + '</div>').join('');
    const waiting = ['work', 'ideas'].filter((k) => !data[k] && !failed.has(k));
    if (waiting.length) html += '<p class="platform-hits-note">Reading ' + waiting.join(' and ') + '…</p>';
    else if (!i) html = '<p class="platform-hits-note">Nothing matches. Try one word, like a project name.</p>';
    if (failed.size) html += '<p class="platform-hits-note">Couldn’t read ' + [...failed].join(' and ') + ' just now. Close and open search to try again.</p>';
    // Lists arrive one by one and push each other down: stay on the result the
    // arrows picked, not on its old position.
    box.innerHTML = html;
    const at = picked ? hits().findIndex((el) => el.getAttribute('href') === picked) : -1;
    if (at < 0) picked = null;
    active = Math.max(at, 0);
    show();
    if (picked) hits()[active].scrollIntoView({ block: 'nearest' });
    if (dlg.open && w.length && !waiting.length) said.textContent = i === 1 ? '1 result' : i + ' results';
  }
  const hits = () => [...box.querySelectorAll('.platform-hit')];
  function show() {
    hits().forEach((el, i) => el.setAttribute('aria-selected', String(i === active)));
    if (hits().length) q.setAttribute('aria-activedescendant', 'platform-hit-' + active);
    else q.removeAttribute('aria-activedescendant');
  }

  function open() {
    if (dlg.open) return;
    q.value = '';
    picked = null;
    dlg.showModal();
    q.focus();
    draw();
    load();
  }
  opener.addEventListener('click', open);
  document.getElementById('platform-search-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  // Following a result on the page you're already on keeps the page: close.
  box.addEventListener('click', (e) => { if (e.target.closest('.platform-hit')) dlg.close(); });
  q.addEventListener('input', () => { picked = null; draw(); box.scrollTop = 0; });
  q.addEventListener('keydown', (e) => {
    const list = hits();
    if (e.isComposing) return;
    // A search field spends the first Escape on clearing itself.
    if (e.key === 'Escape') { e.preventDefault(); dlg.close(); return; }
    if (!list.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
      picked = list[active].getAttribute('href');
      show();
      list[active].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') { e.preventDefault(); list[active].click(); }
  });
  document.addEventListener('keydown', (e) => {
    const typing = e.target.closest && e.target.closest('input, textarea, select, [contenteditable]');
    if ((e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) || (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); open(); }
  });
})();
