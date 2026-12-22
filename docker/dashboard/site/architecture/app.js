// Architecture — the nightly Driftwood site in a full-height frame (homelab#461).
// The site itself is /architecture/view/ (scripts/fleet-map.sh writes it; Caddy
// serves its `current` folder there). It is the same origin, so this page can:
//   - remember which page of it you are on (#homelab/), for reload and sharing;
//   - let its full-screen pictures cover the whole window, not only the frame;
//   - follow the Light/Dark/System choice in the bar;
//   - open links to other sites in a new tab, since most refuse to be framed.
'use strict';
(() => {
  const VIEW = '/architecture/view/';
  const map = document.getElementById('map');
  const main = document.getElementById('main');

  // Only a plain page inside the map: "homelab/", "explore.html", "homelab/explore.html".
  const PAGE = /^(?:[a-z0-9][a-z0-9.-]*\/)?(?:[a-z0-9-]+\.html)?$/i;
  const wanted = () => { const h = location.hash.slice(1); return PAGE.test(h) ? h : ''; };

  const syncTheme = () => {
    const root = map.contentDocument && map.contentDocument.documentElement;
    const choice = document.documentElement.getAttribute('data-theme');
    if (!root) return;
    if (choice) root.setAttribute('data-theme', choice);
    else root.removeAttribute('data-theme');
  };
  document.addEventListener('platform:themechange', syncTheme);

  map.addEventListener('load', () => {
    const doc = map.contentDocument;
    syncTheme();
    const at = map.contentWindow.location.pathname;
    if (!doc || !at.startsWith(VIEW)) return;
    const page = at.slice(VIEW.length).replace(/(^|\/)index\.html$/, '$1');
    history.replaceState(null, '', page ? '#' + page : location.pathname);

    // The bar above already says Architecture.
    const style = doc.createElement('style');
    style.textContent = 'header.top .brand{display:none}';
    doc.head.append(style);

    doc.addEventListener('click', (e) => {
      const a = e.target.closest && e.target.closest('a[href]');
      if (a && /^https?:$/.test(a.protocol) && a.host !== location.host) { a.target = '_blank'; a.rel = 'noopener'; }
    }, true);

    main.classList.remove('is-full');
    const dialogs = [...doc.querySelectorAll('dialog')];
    const watch = new MutationObserver(() => main.classList.toggle('is-full', dialogs.some((d) => d.open)));
    for (const d of dialogs) watch.observe(d, { attributes: true, attributeFilter: ['open'] });
  });

  addEventListener('hashchange', () => { map.contentWindow.location.replace(VIEW + wanted()); });

  // Before the first night's run there is nothing to show, so ask first and
  // say so plainly instead of framing a 404.
  fetch(VIEW, { method: 'HEAD', cache: 'no-store' })
    .then((r) => {
      if (!r.ok) throw new Error(String(r.status));
      map.src = VIEW + wanted();
      map.hidden = false;
    })
    .catch(() => { document.getElementById('empty').hidden = false; });
})();
