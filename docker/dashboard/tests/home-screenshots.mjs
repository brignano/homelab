// Renders Home against demo data: all good, a site down, nothing needing him,
// and GitHub or Prometheus not answering. Phone (390) and desktop (1280), light
// and dark, plus 320 and 820 for sideways scroll. Every link and answer is used.
//
//   node docker/dashboard/tests/home-screenshots.mjs [outdir]
//
// Needs Playwright (preinstalled in cloud sessions; `npx playwright` locally).
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TYPES, answer } from './stub.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const DASH = join(here, '..');
const OUT = process.argv[2] || join(here, 'out');
mkdirSync(OUT, { recursive: true });

const ago = h => new Date(Date.now() - h * 3600000).toISOString();
const base = (repo, number, title, labels, body, last) => ({
  number, title, url: `https://github.com/demo/${repo}/issues/${number}`, body, createdAt: ago(72), updatedAt: ago(number % 9),
  author: { login: 'demo-owner' }, authorAssociation: 'OWNER', repository: { name: repo }, labels: { nodes: labels.map(name => ({ name })) },
  comments: { nodes: last ? [{ author: { login: 'demo' }, authorAssociation: 'OWNER', bodyText: last, createdAt: ago(1) }] : [] },
});
const spec = p => `## Problem\n\n${p}\n\n## Decisions\n\n- Demo.`;
const issue = (...a) => ({ __typename: 'Issue', ...base(...a), closedByPullRequestsReferences: { nodes: [] } });
const pr = (closes, ...a) => ({ __typename: 'PullRequest', ...base(...a), isDraft: false, reviewDecision: null, url: `https://github.com/demo/${a[0]}/pull/${a[1]}`,
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] }, closingIssuesReferences: { nodes: closes.map(number => ({ number, repository: { name: a[0] } })) } });
const READY = 'Reviewer: APPROVE\nHead: 0000000\n\nReady to merge\n\nWhat you\'re approving: the tour can be paused and picked up later. Nothing else changes.\nRisk: low.';
const NODES = [
  // One PR that closes two issues asks once, on the first of them.
  issue('guidebook', 70, 'Pause a tour and pick it up later', ['agent:working'], spec('A long tour has to be done in one go.')),
  issue('guidebook', 71, 'Remember the last step', ['agent:working'], spec('Closing the tab loses the step.')),
  pr([70, 71], 'guidebook', 72, 'Pause and resume tours', ['needs:anthony'], 'Closes #70, closes #71', READY),
  issue('sites', 31, 'Choose the photo for the demo site', ['needs:anthony', 'priority:p2'], spec('The demo site still shows a grey box where the photo goes.'), 'Claimed by a thread.'),
  issue('design', 44, 'Pick the focus colour for dark cards', ['needs:anthony', 'priority:p2'], spec('Hard to see.'), 'What it is: The outline that shows which card the keyboard is on.\nWhy it matters: Today’s is hard to see on a dark card.\nWhat happens: Lime matches the buttons. White is plainer.\nAnswers: Lime / White'),
  issue('homelab', 12, 'Record how long the backup takes', ['agent:working'], spec('Nobody knows.')),
  issue('card', 8, 'Show the card in colour on wide terminals', ['agent:working'], spec('It is grey.')),
  issue('driftwood', 61, 'Name every box in the picture', ['agent:working'], spec('Some say "unnamed".')),
  issue('breakeven', 19, 'Remember the last table size', ['priority:p2'], spec('It resets.')),
];
const IDEAS = [
  { title: 'Plant watering reminder', summary: 'A nudge when a pot is dry. Uses the sensor already in the kitchen.', stage: 'inbox', tone: 'good' },
  { title: 'Print a trip as a booklet', summary: 'One tap makes a folded booklet.', stage: 'proposals', tone: 'good' },
  { title: 'Already being built', summary: 'Must not show here.', stage: 'proposals', tone: 'good', repo: 'card' },
  { title: 'Old idea', summary: 'Must not show here.', stage: 'archive', tone: 'good' },
  { title: 'Unscored idea', summary: 'Must not show here.', stage: 'inbox', tone: 'none' },
];
function github(body, quiet) {
  const { query, variables } = JSON.parse(body);
  if (query.includes('board.yml')) return { data: { repository: { object: { text: 'repos:\n' + ['guidebook', 'sites', 'design', 'homelab', 'card', 'driftwood', 'breakeven'].map(r => '  - ' + r).join('\n') + '\nnever:\n  - other\n' } } } };
  const kind = /is:issue/.test(variables.q) ? 'Issue' : 'PullRequest';
  const nodes = query.includes('closedAt') ? [] : NODES.filter(n => n.__typename === kind && !(quiet && n.labels.nodes.some(l => l.name === 'needs:anthony')));
  return { data: { search: { issueCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes } } };
}

let failed = 0;
const browser = await chromium.launch();
const sizes = [[320, 700, 'light'], [360, 740, 'light'], [390, 844, 'light'], [390, 844, 'dark'], [820, 1180, 'light'], [1280, 900, 'light'], [1280, 900, 'dark']];
await Promise.all([0, 1].map(async half => {
  for (const [width, height, scheme] of sizes.filter((_, i) => i % 2 === half)) {
    const phone = width < 700;
    const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone });
    // The stub is plain http, where browsers offer no clipboard.
    await ctx.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { window.copied = t; } } }));
    const page = await ctx.newPage(), errors = [];
    let mode = 'good', key = false;
    const sent = [];
    page.on('pageerror', e => { if (!/Transition was/.test(e.message)) errors.push(e.message); });
    const expect = (ok, msg) => { if (!ok) { failed++; console.error(`FAIL ${width}/${scheme}/${mode}: ${msg}`); } };
    await page.route('**/*', route => {
      const url = new URL(route.request().url()), p = url.pathname;
      if (mode === 'hang' && p.startsWith('/api/')) return;
      const json = o => route.fulfill({ contentType: 'application/json', body: JSON.stringify(o) });
      if (p.startsWith('/api/prom')) return mode === 'dead' ? route.fulfill({ status: 502, body: '' }) : json({ status: 'success', data: { result: answer(url.searchParams.get('query'), mode) } });
      if (p === '/api/graphql') return mode === 'dead' ? route.fulfill({ status: 502, body: '' }) : json(github(route.request().postData(), mode === 'quiet'));
      if (p === '/api/ask/ready') return route.fulfill({ status: key ? 204 : 404 });
      if (p.startsWith('/api/ask/')) { sent.push(p.slice(9)); return json({ claude_code_session_url: 'https://claude.ai/code/session_demo' }); }
      if (p === '/api/ledger.json') return mode === 'dead' ? route.fulfill({ status: 502, body: '' }) : json(IDEAS);
      const file = /^\/(work|ideas)\//.test(p) ? join(DASH, '..', p.slice(1).replace('/', '/site/') + (p.endsWith('/') ? 'index.html' : '')) : p === '/work-data.js' ? join(DASH, '../work/site/data.js') : p.startsWith('/assets/') || p.startsWith('/icons/') ? join(DASH, p) : join(DASH, 'site', p.endsWith('/') ? p + 'index.html' : p);
      if (!existsSync(file)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: TYPES[extname(file)] || 'text/plain', body: readFileSync(file) });
    });
    const go = async m => {
      mode = m;
      if (page.url().startsWith('http')) await page.evaluate(() => localStorage.clear());
      await page.goto('http://home.test/');
      await page.waitForFunction(() => document.getElementById('verdict').textContent !== 'Checking…' && !/Reading/.test(document.getElementById('yousum').textContent));
      await page.waitForTimeout(150);
      expect(await page.evaluate(() => { const m = document.querySelector('.app-main'); return m.scrollWidth <= m.clientWidth && document.documentElement.scrollWidth <= innerWidth; }), 'scrolls sideways');
      expect(await page.evaluate(() => { scrollTo(0, 9999); return scrollY === 0; }), 'the whole page scrolls behind its frame');
    };
    const shot = n => page.screenshot({ path: join(OUT, `home-${n}-${width}-${scheme}.png`) });
    const text = s => page.textContent(s);

    await go('good');
    await shot('good');
    expect(await text('#verdict') === 'Everything is working.', 'headline: ' + await text('#verdict'));
    expect(/^3 things need you\. Last offsite backup: today|^3 things need you\. Last offsite backup: yesterday/.test(await text('#sub')), 'under the headline: ' + await text('#sub'));
    const asks = await page.$$eval('#you .ask', l => l.map(x => [x.querySelector('h3').textContent, x.querySelector('dd, p').textContent, [...x.querySelectorAll('button')].map(b => b.textContent).join('/')]));
    expect(JSON.stringify(asks) === JSON.stringify([
      ['Pause a tour and pick it up later', 'The tour can be paused and picked up later.', 'Copy “Merge it”/Explain it to me'],
      ['Choose the photo for the demo site', 'The demo site still shows a grey box where the photo goes.', 'Explain it to me/Not now'],
      ['Pick the focus colour for dark cards', 'The outline that shows which card the keyboard is on.', 'Lime/White/Explain it to me'],
    ]), 'asks: ' + JSON.stringify(asks));
    // An answer goes straight out from here too, after a moment to take it back.
    key = true;
    await go('good');
    await page.waitForFunction(() => /goes straight to Claude/.test(document.getElementById('yousum').textContent)).catch(() => expect(false, 'the key is there and Home still copies'));
    const ask = page.locator('#you .ask').nth(2);
    await ask.locator('button:text-is("White")').click();
    expect(/Sending “White”/.test(await ask.textContent()), 'a press on Home does not show');
    await ask.locator('button:text-is("Undo")').click();
    expect(await ask.locator('button:text-is("White")').count() === 1 && !sent.length, 'Undo on Home: ' + sent);
    await ask.locator('button:text-is("White")').click();
    await ask.locator('text=Claude has it').waitFor({ timeout: 7000 }).catch(() => expect(false, 'Home does not say it was sent'));
    expect(sent.join() === 'answer-2/design/44' && await ask.locator('button:text-is("White")').count() === 0, 'sent from Home: ' + sent);
    key = false;
    await go('good');
    // The mark follows the theme, and on a phone the pages are behind the page's
    // name in the bar, never along the bottom (homelab#533).
    const mark = await page.$eval('.platform-mark', m => getComputedStyle(m).color);
    expect(mark === (scheme === 'dark' ? 'rgb(242, 242, 242)' : 'rgb(15, 15, 17)'), 'the mark is ' + mark);
    if (phone) {
      const nav = () => page.isVisible('.app-sidebar');
      expect(await page.evaluate(() => document.querySelector('.app-main').getBoundingClientRect().bottom === innerHeight), 'something sits under the page');
      expect(!await nav(), 'the page list shows before it is asked for');
      for (const close of [() => page.tap('.platform-page-button'), () => page.keyboard.press('Escape'), () => page.touchscreen.tap(width / 2, height - 40)]) {
        await page.tap('.platform-page-button');
        await page.waitForTimeout(200);
        expect(await nav(), 'tapping the page name shows no pages');
        const at = await page.evaluate(() => [document.querySelector('.app-sidebar').getBoundingClientRect().top, document.querySelector('.site-header').getBoundingClientRect().bottom, [...document.querySelectorAll('.app-sidebar a')].map(a => a.getAttribute('href') + (a.ariaCurrent || '')).join(' ')]);
        expect(at[0] === at[1] && at[2] === '/page /work/ /ideas/ /status/', 'page list: ' + at);
        if (close.toString().includes('Escape')) await shot('pages');
        await close();
        await page.waitForTimeout(200);
        expect(!await nav(), 'the page list did not close: ' + close);
      }
      // Every button in the bar is whole, on screen and big enough to tap, also
      // where Refresh takes room, and with a few px spare for CI's wider fonts.
      for (const p of ['work/', 'ideas/', 'status/', '']) {
        await page.goto('http://home.test/' + p);
        const bar = await page.$$eval('.site-brand, .site-header button', l => l.filter(e => e.checkVisibility()).map(e => { const r = e.getBoundingClientRect(); return { n: e.className, w: r.width, h: r.height, l: r.left, r: r.right, cut: e.matches('.platform-page-button') && e.scrollWidth > e.clientWidth }; }).sort((a, b) => a.l - b.l));
        expect(bar.length === (p ? 6 : 5) && bar.every((e, i) => e.w >= 40 && e.h >= 40 && !e.cut && e.r <= width - 4 && (!i || e.l >= bar[i - 1].r)), (p || 'home') + ' bar: ' + JSON.stringify(bar));
        if (p === 'work/') await shot('work-bar');
      }
      expect(/home\.test\/$/.test(page.url()), 'closing the list went to ' + page.url());
    }
    await page.click('#you .ask button');
    expect(await page.evaluate(() => window.copied) === 'Merge it: https://github.com/demo/guidebook/pull/72', 'copied the wrong text');
    expect(await page.isVisible('#toast'), 'no word that it copied');
    expect(await page.$$eval('#apps a', l => l.length > 8 && l.every(a => a.target === '_blank' && /^https:\/\/\w+\.home\.test/.test(a.href))), 'an app link is wrong');
    expect(await page.$$eval('#apps img', l => l.every(i => !i.checkVisibility() || i.naturalWidth)), 'an app icon is missing');
    expect(await page.$$eval('#doing a', l => l.length) === 3 && await text('#doingall') === 'All 4', 'being built');
    expect(await page.$$eval('#go b', l => l.map(b => b.textContent).join()) === 'Plant watering reminder,Print a trip as a booklet', 'ideas: ' + await text('#go'));
    const h = await page.evaluate(() => document.querySelector('.app-main').scrollHeight);
    await page.setViewportSize({ width, height: h + 130 });
    await page.waitForTimeout(150);
    await shot('full');
    await page.setViewportSize({ width, height });

    await go('trouble');
    expect(await text('#verdict') === 'driftwood is down.' && await page.getAttribute('#sub a', 'href') === '/status/', 'trouble: ' + await text('#sub'));
    await shot('trouble');
    await go('apps');
    expect(/SonarrDown/.test(await text('#apps')), 'a down app is not named');
    await go('quiet');
    expect(await text('#yousum') === 'You’re caught up.' && /^Nothing needs you\./.test(await text('#sub')), 'quiet: ' + await text('#sub'));
    // Old copies never pass for good news: first in place, then after a reload.
    mode = 'dead';
    const stale = async how => {
      await page.waitForFunction(() => /^Can’t read GitHub/.test(document.getElementById('yousum').textContent));
      const said = await text('main');
      expect(await text('#verdict') === 'Can’t read the checks.' && !/Everything is working|caught up|Nothing needs you/.test(said) && /Nothing was waiting at/.test(said), how + ': ' + await text('#sub') + ' / ' + await text('#yousum'));
    };
    await page.evaluate(() => Promise.all([loadHealth(), loadWork()]));
    await stale('in place');
    await page.reload();
    await stale('after a reload');
    // Reopened hours later while nothing answers: old news is not good news.
    await go('good');
    mode = 'hang';
    await page.evaluate(() => { const real = Date.now; Date.now = () => real() + 8 * 3600000; document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForTimeout(150);
    expect(await text('#verdict') === 'Checking…' && !/Everything is working|caught up|(Nothing|things?) needs? you\./.test(await page.textContent('main')), 'hours old and still good news: ' + await page.textContent('#sub'));
    await go('dead');
    expect(await text('#verdict') === 'Can’t read the checks.', 'dead: ' + await text('#verdict'));
    expect(/Can’t read GitHub/.test(await text('#yousum')) && !/caught up/.test(await text('main')), 'says he is caught up without knowing');
    expect(await page.$$eval('#apps a', l => l.length > 8), 'the apps need no checks to open');
    await shot('dead');
    expect(!errors.length, 'page errors: ' + errors.join('; '));
    await ctx.close();
  }
}));
await browser.close();
console.log(failed ? failed + ' checks failed' : 'all checks passed — screenshots in ' + OUT);
process.exit(failed ? 1 : 0);
