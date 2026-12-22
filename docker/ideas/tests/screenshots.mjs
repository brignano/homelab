// Renders the Ideas page against a stubbed /api/ledger.json with demo ideas and
// writes phone (390) and desktop (1280) screenshots in light and dark, plus
// checks that the lists, Find, links, sorting one at a time and the error
// states work. No token, no network.
//
//   node docker/ideas/tests/screenshots.mjs [outdir]
//
// Needs Playwright (preinstalled in cloud sessions; `npx playwright` locally).
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const SITE = join(here, '..', 'site');
const DASH = join(here, '..', '..', 'dashboard');
const OUT = process.argv[2] || join(here, 'out');
mkdirSync(OUT, { recursive: true });
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

// Demo ideas in ledger.json's shape (docker/ideas/README.md).
const I = (title, stage, cls, ev, tone, verdict, o = {}) => ({ title, stage, cls, ev, tone, verdict, summary: o.summary || `What ${title.toLowerCase()} would do, in a sentence.`, ...o });
const LEDGER = [
  I('Demo kit for local shops', 'building', '👥 People', 'E2', 'good', 'Exempt: under 10 hours, so building is the cheapest evidence.', { repo: 'sites' }),
  I('Diagrams that check themselves', 'proposals', '📚 Craft', 'E2', 'side', 'Over the craft cap. Commit deliberately or park.', { repo: 'driftwood' }),
  I('Shared calendar for the house', 'accepted', '🛠 Quality of life', 'E3', 'good', 'Cleared for building.'),
  I('Gift list for the family', 'proposals', '👥 People', 'E2', 'good', 'Exempt: under 10 hours.', { url: 'https://github.com/demo/ledger/blob/main/proposals/gift-list.md' }),
  I('Paid writing helper', 'proposals', '💰 Income', 'E1', 'park', 'Income ideas wait for a commitment.'),
  I('Price drop watcher', 'inbox', '🛠 Quality of life', 'E1', 'bet', 'Watcher: passes the workaround test.'),
  I('Concert ticket watcher', 'inbox', '🛠 Quality of life', 'E1', 'bet', 'Same shape as the price drop watcher.'),
  I('Game helper: idle alerts', 'inbox', '📚 Craft', 'E1', 'side', 'Side quest.'),
  I('Game helper: reminders', 'inbox', '📚 Craft', 'E1', 'side', 'Side quest.'),
  I('Food scanner', 'inbox', '🛠 Quality of life', 'E0', 'side', 'One question decides it.'),
  I('Safer roads at night', 'inbox', '❤️ Public good', 'E0', 'none', 'Not yet scored'),
  I('Old receipts finder', 'inbox', '🛠 Quality of life', 'E0', 'none', 'Not yet scored'),
  I('Trip planner agent', 'archive', '🛠 Quality of life', 'E0', 'park', 'Conversation, not software.'),
  I('Undefined thing', 'archive', 'Unclassified', '', 'park', 'Needs a sentence before it can be scored.'),
];

const browser = await chromium.launch();
let failed = 0;
await Promise.all([[320, 'light'], [390, 'light'], [390, 'dark'], [1280, 'light'], [1280, 'dark']].map(async ([width, scheme]) => {
  const phone = width < 700;
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2, colorScheme: scheme, isMobile: phone, hasTouch: phone });
  await ctx.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { window.copied = t; } } }));
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => { if (!/Transition was/.test(e.message)) errors.push(e.message); });
  const expect = (ok, msg) => { if (!ok) { failed++; console.error(`FAIL ${width}/${scheme}: ${msg}`); } };
  let status = 200, ledger = LEDGER, slow = 0;
  await page.route('http://home.test/**', async route => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/api/ledger.json' && slow) await new Promise(r => setTimeout(r, slow));
    if (p === '/api/ledger.json') return route.fulfill({ status, contentType: 'application/json', body: status === 200 ? JSON.stringify(ledger) : '{}' });
    const file = p.startsWith('/assets/') || p.startsWith('/icons/') ? join(DASH, p)
      : p.startsWith('/platform/') || p === '/services.json' ? join(DASH, 'site', p)
      : join(SITE, p === '/ideas/' ? 'index.html' : p.slice(7));
    if (!existsSync(file)) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({ contentType: TYPES[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
  });
  const text = s => page.textContent(s), qs = () => page.evaluate(() => location.search);
  const shot = n => page.screenshot({ path: join(OUT, `ideas-${n}-${width}-${scheme}.png`) });
  const titles = () => page.$$eval('#list b', l => l.map(x => x.textContent));
  const fits = async at => {
    expect(await page.evaluate(() => { const m = document.querySelector('.app-main'); return m.scrollWidth <= m.clientWidth && document.documentElement.scrollWidth <= innerWidth; }), 'scrolls sideways ' + at);
    expect(await page.evaluate(() => { scrollTo(0, 9999); return scrollY === 0; }), 'the whole page scrolls behind its frame ' + at);
  };
  const open = async (at = '') => {
    await page.goto('about:blank');
    await page.goto('http://home.test/ideas/' + at);
    await page.waitForFunction(() => !/Reading/.test(document.getElementById('sub').textContent));
    await page.waitForTimeout(100);
    await fits(at);
  };

  // No token / no ledger yet: the page says what to set, not a blank screen.
  for (const [code, want] of [[401, 'READ_GITHUB_TOKEN'], [404, 'IDEAS_LEDGER_REPO']]) {
    status = code;
    await open();
    expect((await text('#sub')).includes(want) && await page.isHidden('#page'), `${code} did not name ${want}: ${await text('#sub')}`);
  }
  status = 200;

  await open();
  await shot('new');
  expect(await text('#sub') === '12 in play, 2 archived.' && await text('#tosort') === 'Sort 7 new ideas', 'title: ' + await text('.title'));
  // Ready to move: the calendar and the gift list. The demo kit is already being built.
  expect((await page.$$eval('#picks b', l => l.map(b => +b.textContent).join())) === '7,2,3,2,2', 'counts: ' + await text('#picks'));
  expect(await page.$$eval('#picks, #picks button', l => l.every(e => e.scrollWidth <= e.clientWidth + 1)), 'a pick is cut off');
  for (const [k, n] of [['go', 2], ['proposals', 3], ['building', 2], ['archive', 2]]) {
    await page.click(`#picks [data-tab=${k}]`);
    expect(await qs() === '?stage=' + k && await page.locator('#list > li').count() === n, k + ': ' + await titles());
    const row = page.locator('#list [data-open]').last(), y = (await row.boundingBox()).y;
    await row.click();
    expect(Math.abs((await row.boundingBox()).y - y) < 2 && /Where it stands:/.test(await text('#list .inside')), k + ': the row moved or did not open');
    if (k === 'building') { await shot('open'); expect(await page.getAttribute('#list .inside a', 'href') === '/work/?q=driftwood', 'work link'); }
    if (k === 'proposals') expect(await page.locator('#list .inside').count() === 1, 'the row opens nothing');
    await row.click();
  }
  await page.goBack();
  expect(await qs() === '?stage=building', 'Back did not return: ' + await qs());
  await page.fill('#q', 'trip agent');
  expect((await titles()).join() === 'Trip planner agent' && /1 found, archive included/.test(await text('#said')), 'find: ' + await titles());
  await page.fill('#q', 'zzz');
  expect(/No idea matches/.test(await text('#said')) && await page.isHidden('#list'), 'find nothing');

  // Links from Home, search and old bookmarks.
  for (const [at, want, n] of [['?count=go', 'go'], ['?stage=go', 'go'], ['?open=3', 'proposals', 3], ['?open=12', 'archive', 12]]) {
    await open(at);
    expect(await page.getAttribute(`[data-tab=${want}]`, 'aria-pressed') === 'true', at + ' did not show ' + want);
    if (n) expect(await page.evaluate(n => { const a = document.activeElement, r = a.getBoundingClientRect(); return a.dataset.open === String(n) && a.ariaExpanded === 'true' && r.top >= 57 && r.bottom <= innerHeight; }, n), at + ' is not open and in view');
  }

  // A saved copy with other ideas in those places: the link waits for the read.
  const saved = list => page.evaluate(l => localStorage.setItem('ideas.cache.v1', JSON.stringify({ at: Date.now() - 60000, data: l })), list);
  for (const [old, n, want, title] of [[LEDGER.slice(1), 4, 'proposals', 'Paid writing helper'], [LEDGER.slice(0, 5), 12, 'archive', 'Trip planner agent']]) {
    await saved(old); slow = 300;
    await open('?open=' + n);
    slow = 0;
    expect(await page.getAttribute(`[data-tab=${want}]`, 'aria-pressed') === 'true' && await page.locator('#list .inside').count() === 1 && await page.evaluate(() => document.activeElement.querySelector('b')?.textContent) === title, 'a link past an old copy opened: ' + await titles());
  }
  for (const [tap, want] of [['#q', 'inbox'], ['#picks [data-tab=building]', 'building']]) {
    await saved(LEDGER.slice(1)); slow = 1200;
    await page.goto('http://home.test/ideas/?open=4');
    await page.waitForSelector('#list > li');
    await page.click(tap);
    await page.waitForFunction(() => !/Reading/.test(document.getElementById('sub').textContent));
    slow = 0;
    expect(await page.getAttribute(`[data-tab=${want}]`, 'aria-pressed') === 'true' && await page.locator('#list .inside').count() === 0 && (tap !== '#q' || await page.evaluate(() => document.activeElement.id === 'q')), 'a tap on ' + tap + ' did not call the link off');
  }
  // A failed read can't say an idea is gone; the next good one opens it.
  await saved(LEDGER.slice(0, 5)); status = 500;
  await open('?open=12');
  expect(!/any more/.test(await text('#said')), 'an old copy says an idea is gone');
  status = 200;
  await page.click('#refresh');
  await page.waitForSelector('#list .inside', { timeout: 2000 }).catch(() => {});
  expect(await page.evaluate(() => document.activeElement.dataset.open) === '12', 'Refresh did not open the idea');
  await open('?open=99');
  expect(/isn’t in the ledger any more/.test(await text('#said')) && (await titles()).length === 7, 'an idea that is gone: ' + await text('#said'));

  // Sort the new ones, one at a time.
  await open();
  await page.click('#tosort');
  await page.waitForTimeout(100);
  expect(await qs() === '?sort=1' && await text('#sortsum') === '1 of 7' && await text('#onetitle') === 'Price drop watcher', 'sort did not start: ' + await text('#sort'));
  await shot('sort'); await fits('sort');
  const at = async () => (await page.locator('[data-pick=Keep]').boundingBox()).y, y0 = await at();
  await page.click('[data-pick=Keep]');
  expect(await text('#onetitle') === 'Concert ticket watcher' && Math.abs(await at() - y0) < 2, 'the answers moved, or the next idea did not come');
  expect(await page.evaluate(() => document.activeElement.id) === 'onetitle', 'the next idea is not read out');
  await page.click('[data-pick=Park]');
  expect(await text('[data-undo]') === 'Undo park', 'undo: ' + await text('[data-undo]'));
  await page.click('[data-undo]');
  expect(await text('#onetitle') === 'Concert ticket watcher', 'undo did not go back one');
  await page.click('[data-pick=Archive]');
  // Leaving and coming back, or a refresh, keeps what was picked.
  await page.click('#back');
  expect(await text('#tosort') === 'Keep sorting, 5 left' && await qs() === '', 'back to Ideas: ' + await text('#tosort'));
  await open('?sort=1');
  expect(await text('#sortsum') === '3 of 7', 'a refresh lost the picks: ' + await text('#sortsum'));
  for (let i = 0; i < 5; i++) await page.click(`[data-pick=${i % 2 ? 'Park' : 'Keep'}]`);
  expect(await text('#sorttitle') === 'All sorted.' && await page.locator('.was').count() === 7, 'the end: ' + await text('#sort'));
  await page.waitForTimeout(100);
  await shot('sorted'); await fits('sorted');
  await page.click('#sort [data-copy]');
  expect(await page.evaluate(() => window.copied) === 'Sort the ideas inbox:\n\nKeep, to work on next:\n- Price drop watcher\n- Game helper: idle alerts\n- Food scanner\n- Old receipts finder\n\nPark, for later:\n- Game helper: reminders\n- Safer roads at night\n\nArchive:\n- Concert ticket watcher', 'copied: ' + await page.evaluate(() => window.copied));
  expect(await page.isVisible('#toast'), 'no word that it copied');
  // Once Claude has filed them, the picks are gone with them.
  ledger = LEDGER.map(d => d.stage === 'inbox' && d.title !== 'Food scanner' ? { ...d, stage: 'proposals' } : d).concat(I('A brand new idea', 'inbox', '📚 Craft', 'E0', 'none', ''));
  await open();
  expect(await text('#tosort') === 'Keep sorting, 1 left', 'after filing: ' + await text('#tosort'));
  await page.click('#tosort');
  expect(await text('#onetitle') === 'A brand new idea', 'after filing, next: ' + await text('#onetitle'));
  await page.click('[data-pick=Park]');
  await page.click('[data-restart]');
  expect(await text('#sortsum') === '1 of 2', 'start again: ' + await text('#sortsum'));
  await page.goBack();
  expect(await page.isVisible('#browse') && await page.isHidden('#sort'), 'Back did not leave sorting');

  // An old copy says so.
  status = 502;
  await page.evaluate(() => { const c = JSON.parse(localStorage.getItem('ideas.cache.v1')); c.at -= 3 * 86400000; localStorage.setItem('ideas.cache.v1', JSON.stringify(c)); });
  await open('?a');
  expect(/Can’t read the ledger, so this is from [A-Z][a-z]{2} \d/.test(await text('#sub')) && (await titles()).length === 2, 'old copy: ' + await text('#sub'));
  await open('?sort=1');
  expect(/this is from [A-Z][a-z]{2} \d/.test(await text('#sortsum')), 'sorting an old copy does not say so: ' + await text('#sortsum'));
  await page.evaluate(() => { const c = JSON.parse(localStorage.getItem('ideas.cache.v1')); c.data = c.data.filter(d => d.stage !== 'inbox'); localStorage.setItem('ideas.cache.v1', JSON.stringify(c)); });
  await open('?sort=1');
  expect(await text('#sorttitle') === 'Nothing was new then.' && /this is from/.test(await text('#sortsum')), 'an old empty copy: ' + await text('#sort'));
  expect(await page.locator('select').count() === 0, 'a native <select> is on the page');
  expect(!errors.length, 'page errors: ' + errors.join('; '));
  await ctx.close();
}));
await browser.close();
console.log(failed ? `${failed} check(s) failed` : 'all checks passed', '— screenshots in', OUT);
process.exit(failed ? 1 : 0);
