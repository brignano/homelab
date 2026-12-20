// The five first-party pages share one platform shell (homelab#461). It is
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
  '/architecture/': 'dashboard/site/architecture/index.html',
  '/status/': 'dashboard/site/status/index.html',
};
const html = Object.fromEntries(Object.entries(PAGES).map(([url, f]) => [url, readFileSync(join(D, f), 'utf8')]));
const block = (s, re) => { const m = s.match(re); assert.ok(m, 'block not found: ' + re); return m[0]; };

test('the rail is identical on all five pages and lists all five', () => {
  const navs = Object.entries(html).map(([url, s]) => [url, block(s, /<nav class="app-sidebar"[\s\S]*?<\/nav>/)]);
  for (const [url, nav] of navs) assert.equal(nav, navs[0][1], `${url}: the rail differs from Home's`);
  const hrefs = [...navs[0][1].matchAll(/<li><a href="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(hrefs, Object.keys(PAGES));
  // aria-current is set from the URL by platform/shell.js, never written here.
  assert.ok(!/aria-current/.test(navs[0][1]));
});

test('the Apps popover and the brand are identical on all five pages', () => {
  for (const re of [/<div class="popover platform-apps"[\s\S]*?<\/div>/, /<a class="site-brand"[\s\S]*?<\/a>/]) {
    const first = block(html['/'], re);
    for (const [url, s] of Object.entries(html)) assert.equal(block(s, re), first, `${url}: ${re} differs from Home's`);
  }
});

test('every page loads the shell stylesheets and script', () => {
  const need = ['/assets/design-tokens.css', '/assets/components.css', '/assets/app-shell.css', '/assets/platform-shell.css', '/platform/shell.css', '/platform/shell.js'];
  for (const [url, s] of Object.entries(html)) {
    for (const f of need) assert.ok(s.includes(`"${f}"`) || s.includes(`"${f}?v=`), `${url} does not load ${f}`);
    assert.ok(/<body>\s*<div class="app-shell platform-shell"/.test(s), `${url}: the shell must be a direct child of <body> (cross-fade)`);
    assert.ok(!/<select\b/i.test(s), `${url}: native <select>`);
  }
  // The files are vendored, not hand-written.
  for (const f of ['components.css', 'app-shell.css', 'platform-shell.css']) assert.ok(readFileSync(join(D, 'dashboard/assets', f), 'utf8').length > 1000, f);
});

test('each page names itself in the bar; Architecture and Work ship collapsed', () => {
  const NAME = { '/': 'Home', '/work/': 'Work', '/ideas/': 'Ideas', '/architecture/': 'Architecture', '/status/': 'Status' };
  for (const [url, s] of Object.entries(html)) {
    assert.ok(s.includes(`<span class="platform-crumb">${NAME[url]}</span>`), `${url}: crumb`);
    assert.ok(new RegExp(`class="platform-page-button"[^>]*>${NAME[url]}<`).test(s), `${url}: page button`);
    const collapsed = /data-sidebar="collapsed"/.test(s);
    assert.equal(collapsed, url === '/architecture/' || url === '/work/', `${url}: collapsed`);
    // Work's collapse is a default the visitor can change (its own key).
    assert.equal(/data-sidebar-key="work"/.test(s), url === '/work/', `${url}: own sidebar key`);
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
