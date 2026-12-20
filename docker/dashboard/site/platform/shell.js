// The platform shell's behaviour (homelab#461), shared by Home, Work, Ideas,
// Architecture and Status. The header, rail and Apps popover are static markup
// in each page (tests/shell.test.mjs keeps them identical); this file brings
// them to life and nothing else:
//   - marks the rail's current page from the URL
//   - remembers the rail's collapsed / expanded choice (not on a page that
//     collapses it by design, like Architecture)
//   - fills the Apps popover from /services.json: third-party apps, new tab
//   - prerenders a same-origin page on hover (speculation rules)
//   - applies the light/dark choice made on Home, so every page agrees
// Loaded with `defer blocking="render"` so the first paint is already right.
'use strict';
(function () {
  const root = document.documentElement;
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (_) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} },
  };

  // Light / dark: follows the device until Home's toggle is used.
  const theme = store.get('home.theme');
  if (theme) root.setAttribute('data-theme', theme);
  const isDark = () => (root.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';

  const shell = document.querySelector('.platform-shell');
  if (!shell) return;
  const nav = shell.querySelector('.app-sidebar');

  // The bar's real height, so the phone drop-downs sit right under it in a
  // browser without anchor positioning (Safari on iPhone).
  const bar = shell.querySelector('.site-header');
  const barHeight = () => root.style.setProperty('--platform-bar-h', bar.offsetHeight + 'px');
  barHeight();
  if ('ResizeObserver' in window) new ResizeObserver(barHeight).observe(bar);

  // Current page: the rail link whose path is the longest prefix of this one.
  const path = location.pathname.replace(/index\.html$/, '');
  const links = [...nav.querySelectorAll('a[href]')];
  const hrefPath = (a) => new URL(a.href).pathname;
  let best = null;
  for (const a of links) {
    const h = hrefPath(a);
    if ((h === '/' ? path === '/' : path.startsWith(h)) && (!best || h.length > hrefPath(best).length)) best = a;
  }
  for (const a of links) a.removeAttribute('aria-current');
  if (best) best.setAttribute('aria-current', 'page');

  // Collapse toggle. A page that ships collapsed keeps it that way and does
  // not touch the saved choice, unless it names its own key
  // (data-sidebar-key): then its default is collapsed but the toggle works
  // and is remembered for that page alone. Work does this so its lists get
  // the width for three across next to the repo table.
  const toggle = shell.querySelector('.app-sidebar-toggle');
  const own = shell.dataset.sidebarKey;
  const fixed = shell.dataset.sidebar === 'collapsed' && !own;
  const KEY = own ? `platform.sidebar.${own}` : 'platform.sidebar';
  const setSidebar = (next) => {
    shell.dataset.sidebar = next;
    toggle.setAttribute('aria-expanded', String(next === 'expanded'));
    toggle.setAttribute('aria-label', next === 'expanded' ? 'Collapse sidebar' : 'Expand sidebar');
  };
  setSidebar(fixed ? 'collapsed' : (store.get(KEY) || shell.dataset.sidebar));
  toggle.addEventListener('click', () => {
    const next = shell.dataset.sidebar === 'collapsed' ? 'expanded' : 'collapsed';
    setSidebar(next);
    if (!fixed) store.set(KEY, next);
  });

  // Prerender the page a visitor is about to open. Same-origin rail links and
  // anything marked .platform-card only; never an external app.
  if (HTMLScriptElement.supports && HTMLScriptElement.supports('speculationrules')) {
    const s = document.createElement('script');
    s.type = 'speculationrules';
    s.textContent = JSON.stringify({ prerender: [{
      where: { selector_matches: '.app-sidebar a:not([aria-current]), a.platform-card' },
      eagerness: 'moderate',
    }] });
    document.head.append(s);
  }

  // Apps: third-party, behind the grid button, each in a new tab. Their own
  // look is never touched; a tile is the app's icon (or two letters) and name.
  const appsBox = shell.querySelector('.platform-apps');
  const list = appsBox && appsBox.querySelector('ul');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let tiles = null;
  function drawApps() {
    if (!list || !tiles) return;
    list.innerHTML = tiles.map((t) => {
      const file = t.iconLight && !isDark() ? t.iconLight : t.icon;
      const mark = t.inkIcon || !file
        ? esc(t.name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase())
        : '<img alt="" src="/icons/' + esc(file) + '">';
      return '<li><a class="platform-app" href="' + esc(t.href.replace('{domain}', location.hostname)) + '" target="_blank" rel="noopener">' +
        '<span class="platform-app-icon" aria-hidden="true">' + mark + '</span>' +
        '<span class="platform-app-name">' + esc(t.name) + '</span>' +
        '<span class="visually-hidden"> (opens in a new tab)</span></a></li>';
    }).join('');
  }
  if (list) {
    fetch('/services.json').then((r) => r.json()).then((j) => {
      // Everything on the box that is not one of the five pages.
      tiles = j.sections.flatMap((s) => s.tiles).filter((t) => !/^https:\/\/\{domain\}(\/|$)/.test(t.href));
      drawApps();
    }).catch(() => { list.innerHTML = '<li>The app list did not load.</li>'; });
    appsBox.addEventListener('toggle', (e) => { if (e.newState === 'open') drawApps(); });
  }
})();
