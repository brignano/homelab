// What needs Anthony, as cards with an answer to press (homelab#531, #535,
// #538), for Home and Work. A press goes straight to Claude: POST
// /api/ask/<answer>/<repo>/<number>, where Caddy holds the key and writes the
// message, so a press can only name an answer and an item. Only when the server
// says it has no key do the same buttons copy the answer instead; a press made
// before that is known, or on a list from earlier, checks first and then sends. Merging is never sent:
// that button copies the words and opens the PR's own thread.
// Needs /work-data.js (or Work's data.js) first and a #toast on the page.
// Every [data-copy] on the page copies its text. The page redraws on 'asks'.
'use strict';
(function () {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const UNDO_S = 5, SENT = 'asks.sent.v1', DAY = 86400000;
  const ready = it => !!it.pill && it.pill[0] === 'Ready to merge';
  const link = it => it.askUrl || it.url;
  const key = it => { const m = link(it).match(/([^/]+)\/(?:issues|pull)\/(\d+)/); return m[1] + '/' + m[2]; };
  // Ready to merge first, then by priority, then the oldest.
  const mine = items => items.filter(d => d.s === 'you').sort((a, b) => ready(b) - ready(a) || a.p - b.p || b.c - a.c);

  // ── What was pressed ──────────────────────────────────────────────────────
  let on = null;                // the server has the key: true, false, or not known yet
  const now = {};               // key → { how, label, words, step: 'check' | 'wait' | 'send' | 'no', why, timer }
  // What went out, kept a day in this browser and shared by every open tab:
  // key → { how, label, words, at, step: 'out' | 'in', url }. It's written before
  // the send, so a page that closes mid-send never offers the same yes again.
  let book = {}, full = false;  // full: storage refused a write, so this page's memory is all there is
  const read = () => {
    if (!full) try { book = JSON.parse(localStorage.getItem(SENT) || '{}') || {}; } catch (_) { /* private window: this page's own memory */ }
    for (const k of Object.keys(book)) if (!(Date.now() - book[k].at < DAY)) delete book[k];
    return book;
  };
  const note = (k, rec) => {
    read();
    if (rec) book[k] = rec; else delete book[k];
    try { localStorage.setItem(SENT, JSON.stringify(book)); full = false; } catch (_) { full = true; }
  };
  const redraw = () => document.dispatchEvent(new Event('asks'));

  // [what the server is told, the button, the words when it's copied instead]
  const EXPLAIN = it => ['explain', 'Explain it to me', 'Help me decide this: ' + link(it) + '. Explain it in plain words and recommend one answer.'];
  const START = it => ['start', 'Start it', 'build ' + it.id];
  const LATER = it => ['later', 'Not now', 'Not now: pause ' + link(it) + ' and take it off my list.'];
  function answers(it, why) {
    if (it.s !== 'you') return [START(it)];
    if (ready(it)) return [EXPLAIN(it)];
    // A yes to a pull request is a merge, so it is never offered here.
    const pr = /\/pull\//.test(link(it));
    if (why.answers.length) return [...why.answers.map((a, i) => ['answer-' + (i + 1), a, 'My answer on ' + link(it) + ' is: ' + a + '.']), EXPLAIN(it)];
    if (why.yes && !pr) return [['start', 'Yes, start it', 'Yes, start it: ' + link(it)], LATER(it), EXPLAIN(it)];
    return [EXPLAIN(it), LATER(it)];
  }
  const btn = (k, [how, label, words], first) => '<button type="button" class="btn ' + (first ? 'btn-primary' : 'btn-secondary') + '" data-key="' + esc(k + how) + '" data-ask="' + esc(k) + '" data-how="' + how + '" data-label="' + esc(label) + '" data-copy="' + esc(words) + '">' + esc(label) + '</button>';
  const said = (k, head, body, act) => '<div class="after"><p role="status"><b>' + esc(head) + '</b>' + esc(body) + '</p>' + act + '</div>';
  const small = (k, does, label) => '<button type="button" class="btn btn-secondary" data-key="' + esc(k + 'after') + '" data-ask="' + esc(k) + '" data-does="' + does + '">' + label + '</button>';

  function buttons(it) {
    const k = key(it), n = now[k], s = read()[k];
    if (n && n.step === 'check') return said(k, 'Checking “' + n.label + '”', 'Making sure this card is up to date first.', small(k, 'undo', 'Undo'));
    if (n && n.step === 'wait') return said(k, 'Sending “' + n.label + '”', 'You have ' + UNDO_S + ' seconds to take it back.', small(k, 'undo', 'Undo'));
    if (n && n.step === 'send') return said(k, 'Sending “' + n.label + '”', '', '');
    // A record means it went out after all, from another tab.
    if (n && !(s && s.step)) return said(k, 'Not sent: “' + n.label + '”', n.why, '<div class="acts">' + small(k, 'again', 'Try again') + '<button type="button" class="btn btn-secondary" data-key="' + esc(k + 'copy') + '" data-copy="' + esc(n.words) + '">Copy it instead</button></div>');
    // Changed on GitHub since the press: whatever it asks now is a new question.
    if (s && it.at < s.at + 60000) {
      if (s.step !== 'in') return said(k, 'Probably sent: “' + s.label + '”', 'No reply came back. Look in the Build project before you try again.', '<div class="acts">' + small(k, 'again', 'Try again') + small(k, 'reset', 'Answer again').replace('after"', 'reset"') + '</div>');
      return said(k, 'Claude has it: “' + s.label + '”', 'The answer comes back in the Build project.', '<div class="acts">'
        + (s.url ? '<a class="btn btn-secondary" data-key="' + esc(k + 'after') + '" href="' + esc(s.url) + '" target="_blank" rel="noopener">Open it in Claude<span class="visually-hidden"> (opens in a new tab)</span></a>' : '')
        + small(k, 'reset', 'Answer again').replace('after"', 'reset"') + '</div>');
    }
    const merge = ready(it) && it.s === 'you';
    const words = 'Merge it: ' + link(it);
    return '<div class="acts">'
      + (!merge ? '' : it.thread ? '<a class="btn btn-primary" data-key="' + esc(k + 'merge') + '" data-copy="' + esc(words) + '" href="' + esc(it.thread) + '" target="_blank" rel="noopener">Merge it in Claude<span class="visually-hidden"> (opens in a new tab)</span></a>'
        : '<button type="button" class="btn btn-primary" data-key="' + esc(k + 'merge') + '" data-copy="' + esc(words) + '">Copy “Merge it”</button>')
      + answers(it, WorkData.explain(it)).map((a, i) => btn(k, a, !merge && !i)).join('') + '</div>';
  }
  const out = it => '<a data-key="' + esc(it.id) + '" href="' + esc(link(it)) + '" target="_blank" rel="noopener">see it on GitHub<span class="visually-hidden"> (opens in a new tab)</span></a>';
  function card(it) {
    const w = WorkData.explain(it), line = (t, d) => d ? '<div><dt>' + t + '</dt><dd>' + esc(d) + '</dd></div>' : '';
    return '<li class="ask" data-id="' + esc(it.id) + '" tabindex="-1"><small>' + esc(it.repo) + (ready(it) ? ', ready to merge' : '') + ' · ' + out(it) + '</small><h3>' + esc(it.title) + '</h3>'
      + (w.what && (w.why || w.yes) ? '<dl>' + line('What it is', w.what) + line('Why it matters', w.why) + line(w.answers.length ? 'What happens' : 'If you say yes', w.yes) + '</dl>' : '<p>' + esc(WorkData.question(it)) + '</p>')
      + buttons(it) + '</li>';
  }

  // ── Sending ───────────────────────────────────────────────────────────────
  const focus = k => [...document.querySelectorAll('[data-key]')].find(x => x.dataset.key === k)?.focus({ preventScroll: true });
  async function send(k) {
    const n = now[k];
    if (!n || n.step !== 'wait') return;
    clearTimeout(n.timer);
    // Another tab answered this one in the meantime.
    if (read()[k]) { delete now[k]; redraw(); return; }
    n.step = 'send';
    const rec = { how: n.how, label: n.label, words: n.words, at: Date.now(), step: 'out', url: '' };
    note(k, rec);
    redraw();
    try {
      // keepalive: a press still goes out when he leaves the page right after it.
      const r = await fetch('/api/ask/' + n.how + '/' + k, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', keepalive: true, signal: AbortSignal.timeout(30000) });
      if (r.ok) {
        const url = String((await r.json().catch(() => ({}))).claude_code_session_url || '');
        note(k, { ...rec, step: 'in', url: url.startsWith('https://claude.ai/') ? url : '' });
        delete now[k];
      } else if (r.status < 500) {
        note(k, null);
        n.step = 'no';
        n.why = r.status === 429 ? 'Claude takes 30 presses an hour. Try again later.' : r.status === 400 ? 'The server doesn’t know this project yet.' : 'Claude refused the server’s key.';
      } else delete now[k];     // it may have arrived: the record says so
    } catch (_) { delete now[k]; }
    redraw();
  }
  const waiting = () => Object.keys(now).filter(k => now[k].step === 'wait');
  document.addEventListener('visibilitychange', () => { if (document.hidden) waiting().forEach(send); });
  window.addEventListener('pagehide', () => waiting().forEach(send));

  // Is the key there? Asked again whenever the page comes back, because a page
  // left open on a phone outlives a restart of the server (homelab#544).
  let asking = null;
  const check = () => asking = asking || fetch('/api/ask/ready', { cache: 'no-store', signal: AbortSignal.timeout(10000) })
    .then(r => { const was = on; if (r.status === 204) on = true; else if (r.status === 404) on = false; if (on !== was) redraw(); })
    .catch(() => {}).finally(() => { asking = null; });

  // Send it, with the seconds to take it back unless he pressed Try again.
  function go(k, n, at, straight) {
    note(k, null);
    now[k] = { how: n.how, label: n.label, words: n.words, at, step: 'wait' };
    // Gone to another app while it checked: nothing to undo from, so it goes out.
    if (straight || document.hidden) { send(k); return; }
    now[k].timer = setTimeout(() => send(k), UNDO_S * 1000);
    redraw();
    focus(k + 'after');
  }
  const find = k => (Asks.items() || []).find(it => key(it) === k);
  // The same button could mean another answer by now: the card has to be as it
  // was when he pressed.
  const same = (k, n, at) => { const it = find(k); return !!it && it.at === at && answers(it, WorkData.explain(it)).some(a => a[0] === n.how && a[1] === n.label); };
  const stamp = k => { const r = read()[k]; return r ? r.at + r.step : ''; };
  async function press(k, n, straight) {
    const at = n.at || find(k)?.at, was = stamp(k);
    // Explaining changes nothing, so it doesn't wait for GitHub's list.
    const sure = () => n.how === 'explain' || Asks.fresh();
    if (!on || !sure()) {
      const mine = now[k] = { how: n.how, label: n.label, words: n.words, at, step: 'check' };
      redraw();
      focus(k + 'after');
      await Promise.race([Promise.all([on || check(), sure() || Asks.read()]), new Promise(r => setTimeout(r, 20000))]);
      if (now[k] !== mine) return;      // taken back
      // Another tab answered it in the meantime.
      if (stamp(k) !== was) { delete now[k]; redraw(); return; }
      const no = !on ? 'The server can’t send answers right now.' : !sure() ? 'GitHub can’t be read, so this card may be out of date.' : '';
      if (no) {
        mine.step = 'no'; mine.why = no;
        if (was) { delete now[k]; tell(no, 4000); }
        redraw();
        return;
      }
    }
    if (!same(k, n, at)) {
      delete now[k];
      redraw();
      tell('This changed since you last looked, so nothing was sent. Read it again first.', 8000);
      return;
    }
    go(k, n, at, straight);
  }

  function tell(text, ms) {
    const t = document.getElementById('toast');
    t.textContent = text;
    t.hidden = false;
    clearTimeout(t.timer);
    t.timer = setTimeout(() => { t.hidden = true; }, ms);
  }
  async function copy(text) {
    let ok = true;
    try { await navigator.clipboard.writeText(text); } catch (_) { ok = false; }
    tell(ok ? 'Copied. Paste it into the Build project.' : 'Couldn’t copy. The text: ' + text, ok ? 4000 : 12000);
  }
  document.addEventListener('click', e => {
    const c = e.target.closest('[data-copy], [data-does]');
    if (!c) return;
    const k = c.dataset.ask, does = c.dataset.does;
    if (does === 'undo') { clearTimeout(now[k].timer); const back = now[k].how; delete now[k]; redraw(); focus(k + back); return; }
    if (does === 'reset') { note(k, null); redraw(); return; }
    if (does === 'again') {
      const mine = now[k], rec = read()[k], r = mine || rec;
      if (!r || (mine && rec) || (rec && rec.step === 'in')) { delete now[k]; redraw(); return; }
      press(k, { ...r, at: mine && mine.at }, true);
      return;
    }
    if (!k || on === false) { copy(c.dataset.copy); if (k) check(); return; }
    press(k, { how: c.dataset.how, label: c.dataset.label, words: c.dataset.copy });
  });
  check();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  window.addEventListener('pageshow', e => { if (e.persisted) check(); });

  // Another tab pressed something.
  window.addEventListener('storage', e => { if (e.key === SENT || e.key === null) redraw(); });

  const hint = () => on !== false ? 'Your answer goes straight to Claude.' : 'Tap an answer to copy it, then paste it to Claude.';
  // Each page says what it lists, whether that was just read, and how to read it again.
  globalThis.Asks = { mine, card, buttons, hint, items: () => [], fresh: () => false, read: async () => {} };
})();
