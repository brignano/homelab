// Classic <script> files on one page share one global scope, so two files
// that both declare `const ago` (or `function ago` next to `const ago`) make
// the later file a SyntaxError and that page never runs (Home, 2026-12-20).
// This joins each page's own scripts in load order and compiles them as one
// script, which fails the same way a browser does. Nothing is executed.
//
//   node --test docker/dashboard/tests/scripts.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const D = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// page file -> [url path the page is served at, how its URLs map to repo files]
const PAGES = {
  'dashboard/site/index.html': '/',
  'work/site/index.html': '/work/',
  'ideas/site/index.html': '/ideas/',
  'dashboard/site/architecture/index.html': '/architecture/',
  'dashboard/site/status/index.html': '/status/',
};
// The Caddyfile routes that serve scripts (docker/proxy/Caddyfile).
function fileFor(url) {
  if (url === '/work-data.js') return 'work/site/data.js';
  if (url.startsWith('/work/')) return 'work/site/' + url.slice(6);
  if (url.startsWith('/ideas/')) return 'ideas/site/' + url.slice(7);
  return 'dashboard/site' + url;
}

for (const [page, base] of Object.entries(PAGES)) {
  test(`${base}: its scripts share one global scope without clashing`, () => {
    const html = readFileSync(join(D, page), 'utf8');
    const srcs = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/g)]
      .filter(m => !/type="module"/.test(m[0]))
      .map(m => new URL(m[1], 'https://home.test' + base).pathname);
    assert.ok(srcs.length, 'no scripts found');
    const files = srcs.map(fileFor);
    const joined = files.map(f => `// ---- ${f}\n` + readFileSync(join(D, f), 'utf8')).join('\n;\n');
    try { new vm.Script(joined, { filename: base + ' (' + files.join(' + ') + ')' }); }
    catch (e) { assert.fail(`${base}: ${e.message} across ${files.join(', ')}`); }
  });
}
