// What needs Anthony, as cards with an answer to copy (homelab#531, #535), for
// Home and Work. An answer is copied, never sent: these pages can only read.
// Needs /work-data.js (or Work's data.js) first and a #toast on the page.
// Every [data-copy] button on the page copies its text.
'use strict';
(function () {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ready = it => it.pill[0] === 'Ready to merge';
  const link = it => it.askUrl || it.url;
  const answers = it => ready(it)
    ? [['Merge it', 'Merge it: ' + link(it)], ['Not yet', 'Don’t merge this yet: ' + link(it) + '. Ask me what should change.']]
    : [['Help me decide', 'Help me decide this: ' + link(it) + '. Explain it in plain words and recommend one answer.'], ['Not now', 'Not now: pause ' + link(it) + ' and take it off my list.']];
  // Ready to merge first, then by priority, then the oldest.
  const mine = items => items.filter(d => d.s === 'you').sort((a, b) => ready(b) - ready(a) || a.p - b.p || b.c - a.c);
  const buttons = it => '<div class="acts">'
    + answers(it).map(([label, text], i) => '<button type="button" class="btn ' + (i ? 'btn-secondary' : 'btn-primary') + '" data-key="' + esc(it.id + i) + '" data-copy="' + esc(text) + '">' + label + '</button>').join('')
    + '<a class="btn btn-ghost" data-key="' + esc(it.id) + '" href="' + esc(link(it)) + '" target="_blank" rel="noopener">Look first<span class="visually-hidden"> (opens in a new tab)</span></a></div>';
  const card = it => '<li class="ask" data-id="' + esc(it.id) + '" tabindex="-1"><small>' + esc(it.repo) + (ready(it) ? ', ready to merge' : '') + '</small><h3>' + esc(it.title) + '</h3><p>' + esc(WorkData.question(it)) + '</p>' + buttons(it) + '</li>';

  document.addEventListener('click', async e => {
    const c = e.target.closest('[data-copy]');
    if (!c) return;
    let ok = true;
    try { await navigator.clipboard.writeText(c.dataset.copy); } catch (_) { ok = false; }
    const t = document.getElementById('toast');
    t.textContent = ok ? 'Copied. Paste it into the Build project.' : 'Couldn’t copy. The text: ' + c.dataset.copy;
    t.hidden = false;
    clearTimeout(t.timer);
    t.timer = setTimeout(() => { t.hidden = true; }, ok ? 4000 : 12000);
  });

  globalThis.Asks = { mine, card, buttons };
})();
