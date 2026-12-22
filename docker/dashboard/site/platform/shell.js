// The platform shell's behaviour (homelab#461), shared by Home, Work, Ideas,
// Architecture and Status. The header, rail, search box and Apps popover are
// static markup in each page (tests/shell.test.mjs keeps them identical); this
// file brings them to life and nothing else:
//   - marks the rail's current page from the URL
//   - remembers the rail's collapsed / expanded choice, one for all pages
//   - fills the Apps popover from /services.json: third-party apps, new tab
//   - prerenders a same-origin page on hover (speculation rules)
//   - (search is its own file, platform/search.js)
//   - the theme menu in the bar: Light, Dark or System, one choice for all
//     pages, applied before first paint (homelab#486)
// Loaded with `defer blocking="render"` so the first paint is already right.
'use strict';
(function () {
  const root = document.documentElement;
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (_) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} },
  };

  // Theme: Light, Dark or System (the default). System stores nothing and
  // leaves <html> without data-theme, so the tokens follow the device. The
  // key predates the menu (Home's old toggle), so an earlier choice carries.
  const THEME_KEY = 'home.theme';
  const themeChoice = () => { const t = store.get(THEME_KEY); return t === 'light' || t === 'dark' ? t : 'system'; };
  const applyTheme = () => {
    const t = themeChoice();
    if (t === 'system') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', t);
  };
  applyTheme();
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
  const resync = () => { setSidebar(saved()); resyncTheme(); }; // theme too
  document.addEventListener('prerenderingchange', resync);
  addEventListener('pageshow', (e) => { if (e.persisted) resync(); });
  addEventListener('storage', (e) => { if (e.key === KEY) setSidebar(saved()); if (e.key === THEME_KEY) resyncTheme(); });

  // The theme menu (homelab#486): the same markup on all five pages, a
  // design .popover holding a .menu of menuitemradio. role="menu" promises
  // arrow keys, Home/End and focus moving into the menu on open, so this
  // does all three. The button's icon is the choice, not the resolved theme:
  // the screen means "following your device".
  const themeBtn = shell.querySelector('.platform-theme-button');
  const themeBox = shell.querySelector('.platform-theme');
  const LABEL = { light: 'Light', dark: 'Dark', system: 'System' };
  function resyncTheme() {
    applyTheme();
    const t = themeChoice();
    if (themeBtn) {
      for (const svg of themeBtn.querySelectorAll('[data-theme-icon]')) svg.toggleAttribute('hidden', svg.dataset.themeIcon !== t);
      themeBtn.setAttribute('aria-label', 'Theme: ' + LABEL[t]);
      themeBtn.title = 'Theme: ' + LABEL[t];
    }
    if (themeBox) for (const b of themeBox.querySelectorAll('[data-theme-choice]')) b.setAttribute('aria-checked', String(b.dataset.themeChoice === t));
    // Anything drawn for one theme (Home's tiles, the Apps marks) redraws.
    drawApps();
    document.dispatchEvent(new CustomEvent('platform:themechange', { detail: { choice: t, dark: isDark() } }));
  }
  if (themeBtn && themeBox) {
    const items = () => [...themeBox.querySelectorAll('[role="menuitemradio"]')];
    themeBox.addEventListener('toggle', (e) => {
      const open = e.newState === 'open';
      themeBtn.setAttribute('aria-expanded', String(open));
      if (open) (themeBox.querySelector('[aria-checked="true"]') || items()[0]).focus();
    });
    themeBox.addEventListener('click', (e) => {
      const b = e.target.closest('[data-theme-choice]');
      if (!b) return;
      const t = b.dataset.themeChoice;
      if (t === 'system') { try { localStorage.removeItem(THEME_KEY); } catch (_) {} }
      else store.set(THEME_KEY, t);
      resyncTheme();
      themeBox.hidePopover();
      themeBtn.focus();
    });
    themeBox.addEventListener('keydown', (e) => {
      const list = items();
      const at = list.indexOf(document.activeElement);
      const go = (i) => { e.preventDefault(); list[(i + list.length) % list.length].focus(); };
      if (e.key === 'ArrowDown') go(at + 1);
      else if (e.key === 'ArrowUp') go(at - 1);
      else if (e.key === 'Home') go(0);
      else if (e.key === 'End') go(list.length - 1);
      else if (e.key === 'Tab') themeBox.hidePopover();
    });
  }
  // Following the device: a switch there redraws what depends on it.
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (themeChoice() === 'system') resyncTheme(); });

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

  // Last, once everything it redraws exists: the bar shows the stored choice.
  resyncTheme();
})();
