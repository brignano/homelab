// The platform shell's behaviour (homelab#461), shared by Home, Work, Ideas,
// Architecture and Status. The header, rail and Apps popover are static markup
// in each page (tests/shell.test.mjs keeps them identical); this file brings
// them to life and nothing else:
//   - marks the rail's current page from the URL
//   - remembers the rail's collapsed / expanded choice, one for all pages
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

  // Collapse toggle: one choice for the whole platform, open on a first
  // visit, remembered from whichever page it was made on (homelab#481). No
  // page has its own default, so moving between pages never moves the rail.
  const toggle = shell.querySelector('.app-sidebar-toggle');
  const KEY = 'platform.sidebar';
  const setSidebar = (next) => {
    shell.dataset.sidebar = next;
    toggle.setAttribute('aria-expanded', String(next === 'expanded'));
    toggle.setAttribute('aria-label', next === 'expanded' ? 'Collapse sidebar' : 'Expand sidebar');
  };
  const saved = () => (store.get(KEY) === 'collapsed' ? 'collapsed' : 'expanded');
  setSidebar(saved());
  try { localStorage.removeItem('platform.sidebar.work'); } catch (_) {}
  toggle.addEventListener('click', () => {
    const next = shell.dataset.sidebar === 'collapsed' ? 'expanded' : 'collapsed';
    setSidebar(next);
    store.set(KEY, next);
  });
  // A page read the choice when it loaded, which can be long before it is
  // shown: prerendered on hover, kept for Back/Forward, or open in another
  // tab. Read it again at each of those moments.
  const resync = () => setSidebar(saved());
  document.addEventListener('prerenderingchange', resync);
  addEventListener('pageshow', (e) => { if (e.persisted) resync(); });
  addEventListener('storage', (e) => { if (e.key === KEY) resync(); });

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
  // A mark drawn in one ink (inkIcon, brignano.svg) is inlined with its hex
  // fills swapped for currentColor, so it follows the page's theme like the
  // Home tile does. Two letters stand in until it loads, or if it can't.
  const ink = {};
  function inkIcon(file) {
    if (ink[file] !== undefined) return;
    ink[file] = '';
    fetch('/icons/' + file).then((r) => r.text()).then((t) => {
      ink[file] = t.slice(t.indexOf('<svg'))
        .replace(/(stroke|fill)="#[0-9a-fA-F]{3,8}"/g, '$1="currentColor"')
        .replace('<svg', '<svg aria-hidden="true"');
      drawApps();
    }).catch(() => {});
  }
  function drawApps() {
    if (!list || !tiles) return;
    list.innerHTML = tiles.map((t) => {
      const file = t.iconLight && !isDark() ? t.iconLight : t.icon;
      if (t.inkIcon && file) inkIcon(file);
      const mark = t.inkIcon && ink[file] ? ink[file]
        : t.inkIcon || !file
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
