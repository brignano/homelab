// The four first-party pages share one platform shell (homelab#461). It is
// static markup in each page, so nothing but this test notices when one page's
// copy drifts from the others.
//
//   node --test docker/dashboard/tests/shell.test.mjs
//
// No dependencies: Node's own runner and regular expressions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const D = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PAGES = {
  '/': 'dashboard/site/index.html',
  '/work/': 'work/site/index.html',
  '/ideas/': 'ideas/site/index.html',
  '/status/': 'dashboard/site/status/index.html',
};
const html = Object.fromEntries(Object.entries(PAGES).map(([url, f]) => [url, readFileSync(join(D, f), 'utf8')]));
const block = (s, re) => { const m = s.match(re); assert.ok(m, 'block not found: ' + re); return m[0]; };

test('the rail is identical on all four pages and lists all four', () => {
  const navs = Object.entries(html).map(([url, s]) => [url, block(s, /<nav class="app-sidebar"[\s\S]*?<\/nav>/)]);
  for (const [url, nav] of navs) assert.equal(nav, navs[0][1], `${url}: the rail differs from Home's`);
  const hrefs = [...navs[0][1].matchAll(/<li><a href="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(hrefs, Object.keys(PAGES));
  // aria-current is set from the URL by platform/shell.js, never written here.
  assert.ok(!/aria-current/.test(navs[0][1]));
});

test('the Apps popover and the brand are identical on all four pages', () => {
  for (const re of [/<div class="popover platform-apps"[\s\S]*?<\/div>/, /<a class="site-brand"[\s\S]*?<\/a>/]) {
    const first = block(html['/'], re);
    for (const [url, s] of Object.entries(html)) assert.equal(block(s, re), first, `${url}: ${re} differs from Home's`);
  }
});

// homelab#486: one theme menu in the bar on every page, wired by shell.js.
test('the theme button and its menu are identical on all four pages', () => {
  for (const re of [/<button type="button" class="btn btn-ghost btn-icon platform-theme-button"[\s\S]*?<\/button>/, /<div class="popover platform-theme"[\s\S]*?<\/div>\s*<\/div>/]) {
    const first = block(html['/'], re);
    for (const [url, s] of Object.entries(html)) assert.equal(block(s, re), first, `${url}: ${re} differs from Home's`);
  }
  const menu = block(html['/'], /<div class="popover platform-theme"[\s\S]*?<\/div>\s*<\/div>/);
  const choices = [...menu.matchAll(/role="menuitemradio" aria-checked="(true|false)"[^>]*data-theme-choice="(\w+)"/g)].map(m => [m[2], m[1]]);
  // Light, Dark, System, and System is the default.
  assert.deepEqual(choices, [['light', 'false'], ['dark', 'false'], ['system', 'true']]);
  for (const [url, s] of Object.entries(html)) assert.ok(!/id="theme"/.test(s), `${url}: the old one-way toggle is back`);
});

// homelab#523: one search box on every page, wired by platform/search.js.
test('the search button and box are identical on all four pages', () => {
  for (const re of [/<button type="button" class="platform-search-button"[\s\S]*?<\/button>/, /<dialog class="platform-search"[\s\S]*?<\/dialog>/]) {
    const first = block(html['/'], re);
    for (const [url, s] of Object.entries(html)) assert.equal(block(s, re), first, `${url}: ${re} differs from Home's`);
  }
});

test('every page loads the shell stylesheets and script', () => {
  const need = ['/assets/design-tokens.css', '/assets/components.css', '/assets/app-shell.css', '/assets/platform-shell.css', '/assets/theme-homelab.css', '/platform/shell.css', '/platform/shell.js', '/platform/search.js'];
  for (const [url, s] of Object.entries(html)) {
    for (const f of need) assert.ok(s.includes(`"${f}"`) || s.includes(`"${f}?v=`), `${url} does not load ${f}`);
    assert.ok(/<body>\s*<div class="app-shell platform-shell"/.test(s), `${url}: the shell must be a direct child of <body> (cross-fade)`);
    // The Homelab theme is switched on here (homelab#521).
    assert.ok(/<html lang="en" data-product="homelab">/.test(s), `${url}: data-product`);
    assert.ok(!/<select\b/i.test(s), `${url}: native <select>`);
  }
  // The files are vendored, not hand-written.
  for (const f of ['components.css', 'app-shell.css', 'platform-shell.css', 'theme-homelab.css']) assert.ok(readFileSync(join(D, 'dashboard/assets', f), 'utf8').length > 1000, f);
});

test('each page names itself in the bar; every page ships the rail open', () => {
  const NAME = { '/': 'Home', '/work/': 'Work', '/ideas/': 'Ideas', '/status/': 'Status' };
  for (const [url, s] of Object.entries(html)) {
    assert.ok(s.includes(`<span class="platform-crumb">${NAME[url]}</span>`), `${url}: crumb`);
    // On a phone the page's name opens the list of pages (homelab#533).
    assert.ok(s.includes(`<button type="button" class="platform-page-button" popovertarget="app-nav">${NAME[url]}<span class="visually-hidden">, switch page</span>`), `${url}: page switch`);
    // One remembered choice for the whole platform (homelab#481): no page
    // has its own default or its own key, so moving pages never moves the rail.
    assert.ok(/class="app-shell platform-shell" data-sidebar="expanded">/.test(s), `${url}: ships the rail open`);
    assert.ok(!/data-sidebar-key/.test(s), `${url}: own sidebar key`);
  }
});

test('page assets resolve under their prefix', () => {
  // Work and Ideas are served by handle_path, so they use relative paths for
  // their own files; an absolute /app.css would be Home's.
  for (const url of ['/work/', '/ideas/']) {
    for (const m of html[url].matchAll(/<(?:script|link)[^>]*(?:src|href)="([^"]+)"/g)) {
      const p = m[1];
      if (/^\/(assets|platform|icons)\/|^\/site\.webmanifest$|^https?:/.test(p)) continue;
      assert.ok(!p.startsWith('/') || p.startsWith(url) || p === '/work/app.css', `${url}: ${p} is absolute and not under ${url}`);
    }
  }
});

// homelab#533: the phone's pages are in the top bar, never a menu along the
// bottom, and the mark wears the theme's colours, not the old amber.
test('no bottom menu, and the mark is ink and lime', () => {
  const css = readFileSync(join(D, 'dashboard/site/platform/shell.css'), 'utf8');
  assert.ok(!/tabs-height/.test(css), 'the bottom tabs are back');
  assert.ok(!/"main" "side"/.test(css), 'the rail is a row under the page again');
  const theme = readFileSync(join(D, 'dashboard/assets/theme-homelab.css'), 'utf8');
  const [, inkLight, inkDark] = theme.match(/--ink: light-dark\((#\w+), (#\w+)\)/);
  const [, lime] = theme.match(/--accent: light-dark\((#\w+)/);
  const icon = readFileSync(join(D, 'dashboard/icons/favicon.svg'), 'utf8');
  for (const c of [inkLight, inkDark, lime]) assert.ok(icon.includes(c), `favicon.svg lacks the theme's ${c}`);
  for (const f of ['favicon.svg', 'icon-source.svg']) assert.ok(!/#b4741f|#e0a44f/i.test(readFileSync(join(D, 'dashboard/icons', f), 'utf8')), `${f}: amber`);
});

// /assets has no no-cache header, so a phone can keep an old design CSS for
// days. Every page links it as /assets/<file>.css?v=<vendored version>;
// scripts/update-design-tokens.sh rewrites the stamp when it vendors.
test('design CSS links carry the vendored version', () => {
  const v = readFileSync(join(D, 'dashboard', 'assets', 'design-tokens.version'), 'utf8').trim();
  for (const [name, page] of Object.entries(html)) {
    const links = [...page.matchAll(/"\/assets\/[a-z-]+\.css([^"]*)"/g)];
    assert.ok(links.length >= 4, name + ' links the design CSS');
    for (const [, q] of links) assert.equal(q, '?v=' + v, name + ': stale or missing ?v= on a design link');
  }
});

// Without this the document outgrows the screen and slides behind its frame.
test('the scrolling area holds its own absolute children', () => {
  const css = readFileSync(join(D, 'dashboard', 'site', 'platform', 'shell.css'), 'utf8');
  assert.match(css, /\.app-main \{ position: relative; \}/);
});
