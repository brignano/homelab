// Renders the Work page against a stubbed GitHub API with demo data and writes
// phone (390) and desktop (1280) screenshots in light and dark, plus every
// list, answer, link and address used once. No token, no network.
//
//   node docker/work/tests/screenshots.mjs [outdir]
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

const now = Date.now();
const d = n => new Date(now - n * 86400000).toISOString();
const h = n => new Date(now - n * 3600000).toISOString();
const L = (...n) => ({ nodes: n.map(name => ({ name })) });
const C = (login, text, at) => ({ nodes: [{ author: { login }, authorAssociation: 'OWNER', bodyText: text, createdAt: at }] });
const spec = (p, ac) => `## Problem\n\n${p}\n\n## Acceptance criteria\n\n${ac.map(a => '- ' + a).join('\n')}\n\n## Decisions\n\n- Demo.`;
const issue = (repo, number, title, labels, o = {}) => ({
  __typename: 'Issue', number, title, url: `https://github.com/demo/${repo}/issues/${number}`,
  body: o.body ?? spec(o.p || 'Demo problem.', o.ac || ['Demo criterion']),
  createdAt: d(o.c ?? 3), updatedAt: o.u || d(o.c ?? 3), author: { login: 'demo-owner' }, authorAssociation: 'OWNER',
  repository: { name: repo }, labels: L(...labels), comments: o.last || { nodes: [] },
  closedByPullRequestsReferences: { nodes: o.pr ? [{ number: o.pr.number, url: o.pr.url }] : [] },
});
const pr = (repo, number, title, labels, o = {}) => ({
  __typename: 'PullRequest', number, title, url: `https://github.com/demo/${repo}/pull/${number}`, body: o.body || 'Demo PR.',
  createdAt: d(o.c ?? 1), updatedAt: o.u || d(o.c ?? 1), isDraft: false, reviewDecision: o.review || null,
  author: { login: o.author || 'demo-owner' }, authorAssociation: o.author ? 'NONE' : 'OWNER',
  repository: { name: repo }, labels: L(...labels), comments: o.last || { nodes: [] },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: o.checks || 'SUCCESS' } } }] },
  closingIssuesReferences: { nodes: (o.closes || []).map(n => ({ number: n, repository: { name: repo } })) },
});

// What Dependabot really writes: Markdown with raw HTML and a long collapsed changelog.
const BOT_BODY = 'Bumps the npm_and_yarn group with 1 update in the / directory: [astro](https://github.com/withastro/astro/tree/HEAD/packages/astro).\n\nUpdates `astro` from 7.4.1 to 7.4.7\n<details>\n<summary>Release notes</summary>\n<p><em>Sourced from <a href="https://github.com/withastro/astro/releases">astro\'s releases</a>.</em></p>\n<blockquote>\n<h2>astro@7.4.7</h2>\n<h3>Patch Changes</h3>\n<ul>\n<li><a href="https://github.com/withastro/astro/commit/7da442bb"><code>7da442b</code></a> Thanks <a href="https://github.com/matthewp"><code>@​matthewp</code></a>! - Fixes the image endpoint treating directories as files</li>\n</ul>\n</blockquote>\n</details>\n<details>\n<summary>Commits</summary>\n<ul>\n<li><a href="https://github.com/withastro/astro/commit/abc"><code>abc</code></a> Version Packages</li>\n</ul>\n</details>\n<br />\n\nDependabot will resolve any conflicts with this PR as long as you don\'t alter it yourself.';
const pr384 = pr('homelab', 384, 'Kick the board sync every 3 hours', [], { checks: 'PENDING', closes: [383] });
const NODES = [
  pr('ai-tools', 112, 'Run the board sync by hand only', ['needs:anthony'], { review: 'APPROVED', c: 3, body: '[project thread](https://claude.ai/code/project/chan_demo?thread=cmsg_demo)', last: C('reviewer', 'Ready to merge\nWhat you\'re approving: The board only updates when you ask it to.\nWhy it matters: It used a third of the free build minutes.\nIf you say yes: It is live right away, and nothing else changes.', h(2)) }),
  issue('homelab', 386, 'Choose where the photo review page lives', ['needs:anthony', 'priority:p2', 'size:s', 'type:feature'], { c: 4, last: C('claude', 'What it is: Where the photo review page opens: its own address, or a page inside Home.\nWhy it matters: Its own address can be saved to your phone as an app.\nWhat happens: Either way it stays private. A page inside Home takes a day longer.\nAnswers: Its own address / Inside Home', d(1)) }),
  issue('driftwood', 58, 'Spec the AWS provider', ['needs:anthony', 'priority:p2', 'size:m', 'type:feature'], { c: 8, last: C('claude', 'What it is: A plan for reading what runs on AWS, so the map can show it.\nWhy it matters: Half the map is empty without it.\nIf you say yes: Claude builds it and brings you a picture of the map. It can only read, never change anything.', d(3)) }),
  issue('homelab', 383, 'Kick the board sync every 3 hours', ['agent:working', 'priority:p1', 'size:s', 'type:chore'], { c: 1, u: h(1) }),
  pr384,
  issue('design', 41, 'Chart colour tokens', ['agent:working', 'priority:p2', 'size:m', 'type:feature'], { c: 10, u: h(1) }),
  issue('ai-tools', 87, '/triage fleet command', ['agent:working', 'priority:p2', 'size:s', 'type:feature'], { c: 15, u: d(3) }),
  pr('sites', 23, 'Show checks on preview links', [], { checks: 'FAILURE', c: 0 }),
  issue('homelab', 372, 'Write the restore drill checklist', ['priority:p1', 'size:s', 'type:chore'], { c: 12, p: 'The restore drill has no written steps, so it depends on memory.', ac: ['Checklist in `docs/`', 'Covers B2 and vzdump restores', 'Says how long each step took'], last: C('demo-owner', 'Do this before the next drill.', d(12)) }),
  issue('driftwood', 61, 'Validate CI output format', ['priority:p1', 'size:m', 'type:feature'], { c: 5 }),
  issue('ai-tools', 104, 'Lint skill descriptions', ['priority:p2', 'size:s', 'type:chore'], { c: 9 }),
  issue('design', 44, 'Focus ring on dark cards', ['priority:p2', 'size:s', 'type:bug'], { c: 4 }),
  issue('breakeven', 19, 'Sort payees by last used', ['priority:p2', 'size:s', 'type:feature'], { c: 2 }),
  issue('homelab', 253, 'Free disk space when CT 100 crosses a threshold', ['priority:p3', 'size:m', 'type:feature'], { c: 52, u: d(41) }),
  issue('guidebook', 66, 'Keyboard shortcuts for tours', ['priority:p3', 'size:s', 'type:feature'], { c: 38 }),
  issue('homelab', 352, 'Calendar through the gateway', ['blocked', 'priority:p2', 'size:s', 'type:feature'], { c: 13, u: d(2), body: 'Blocked by brignano/homelab#362\n\n' + spec('Duet cannot read the calendar yet.', ['Read-only calendar through the gateway']) }),
  issue('guidebook', 70, 'Record a demo tour', ['agent:pause', 'priority:p3', 'size:s', 'type:chore'], { c: 30, u: d(9) }),
  issue('card', 8, 'Card back design', ['priority:p3'], { c: 1, body: 'Just an idea, no spec yet.' }),
  pr('homelab', 390, 'Bump astro from 7.4.1 to 7.4.7 in the npm_and_yarn group', [], { author: 'renovate[bot]', c: 1, body: BOT_BODY }),
  issue('life', 1, 'Must never appear', ['priority:p1']),
  issue('not-in-fleet', 2, 'Must never appear either', ['priority:p1']),
];
const DONE = [
  { __typename: 'PullRequest', number: 381, title: 'Build the secure gateway', url: 'https://github.com/demo/homelab/pull/381', closedAt: d(2), merged: true, repository: { name: 'homelab' } },
  { __typename: 'Issue', number: 39, title: 'Status pill contrast', url: 'https://github.com/demo/design/issues/39', closedAt: d(4), repository: { name: 'design' } },
];
const BOARD = `owner: brignano\nproject: 1\nrepos:\n  - driftwood\n  - guidebook\n  - sites\n  - brignano.io\n  - homelab\n  - design\n  - ai-tools\n  - breakeven\n  - card\nnever:\n  - life\n  - people\n  - ideas\n`;

function answer(body) {
  const { query, variables } = JSON.parse(body);
  if (query.includes('board.yml')) return { data: { repository: { object: { text: BOARD } } } };
  // Like GitHub since 2025: no is:issue / is:pr, no results.
  const q = (variables && variables.q) || '';
  const kind = /\bis:issue\b/.test(q) ? 'Issue' : /\bis:pr\b/.test(q) ? 'PullRequest' : null;
  const empty = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
  if (!kind) return { data: { search: { issueCount: 0, ...empty } } };
  if (query.includes('closedAt')) return { data: { search: { ...empty, nodes: DONE.filter(n => n.__typename === kind) } } };
  const mine = NODES.filter(n => n.__typename === kind);
  // Two pages for issues, so paging is exercised.
  if (kind === 'Issue' && !variables.after) return { data: { search: { issueCount: mine.length, pageInfo: { hasNextPage: true, endCursor: 'p2' }, nodes: mine.slice(0, 8) } } };
  if (kind === 'Issue') return { data: { search: { issueCount: mine.length, ...empty, nodes: mine.slice(8) } } };
  return { data: { search: { issueCount: mine.length, ...empty, nodes: mine } } };
}

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const browser = await chromium.launch();
let failed = 0;
await Promise.all([[320, 'light'], [390, 'light'], [390, 'dark'], [1280, 'light'], [1280, 'dark']].map(async ([width, scheme]) => {
  const phone = width < 700;
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2, colorScheme: scheme, isMobile: phone, hasTouch: phone });
  // The stub is plain http, where browsers offer no clipboard.
  await ctx.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { window.copied = t; } } }));
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => { if (!/Transition was/.test(e.message)) errors.push(e.message); });
  const expect = (ok, msg) => { if (!ok) { failed++; console.error(`FAIL ${width}/${scheme}: ${msg}`); } };
  let slow = 0, fail = false, key = false, reply = 200;
  const sent = [];
  // One origin, as the Caddyfile's home block serves it (homelab#461).
  const serve = async route => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/api/graphql') {
      if (fail) return route.fulfill({ status: 502, body: 'down' });
      if (slow) await new Promise(r => setTimeout(r, slow));
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify(answer(route.request().postData())) }).catch(() => {});
    }
    if (p === '/api/ask/ready') return route.fulfill({ status: key ? 204 : 404 });
    if (p.startsWith('/api/ask/')) {
      sent.push(route.request().method() + ' ' + p.slice(9));
      if (reply === 0) return route.abort();
      if (reply === 'hang') return;
      return route.fulfill({ status: reply, contentType: 'application/json', body: '{"claude_code_session_url":"https://claude.ai/code/session_demo"}' });
    }
    const file = p.startsWith('/assets/') || p.startsWith('/icons/') ? join(DASH, p)
      : p.startsWith('/platform/') || p === '/services.json' ? join(DASH, 'site', p)
      : join(SITE, p === '/work/' ? 'index.html' : p.slice(6));
    if (!existsSync(file)) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({ contentType: TYPES[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
  };
  await page.route('http://home.test/**', serve);
  const text = s => page.textContent(s), qs = () => page.evaluate(() => location.search);
  const shot = n => page.screenshot({ path: join(OUT, `work-${n}-${width}-${scheme}.png`) });
  const titles = () => page.$$eval('#list b, #list h3', l => l.map(x => x.textContent));
  const open = async (at = '') => {
    await page.goto('about:blank');
    await page.goto('http://home.test/work/' + at);
    await page.waitForSelector('#page:not([hidden])');
    await page.waitForFunction(() => !/Reading GitHub/.test(document.getElementById('sub').textContent));
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => { const m = document.querySelector('.app-main'); return m.scrollWidth <= m.clientWidth && document.documentElement.scrollWidth <= innerWidth; }), 'scrolls sideways ' + at);
    expect(await page.evaluate(() => { scrollTo(0, 9999); return scrollY === 0; }), 'the whole page scrolls behind its frame ' + at);
  };

  await open();
  await shot('you');
  expect(await text('#sub') === '18 open across 8 projects.', 'title: ' + await text('#sub'));
  expect((await page.$$eval('#picks b', l => l.map(b => +b.textContent).join())) === '3,4,7,4', 'counts: ' + await text('#picks'));
  expect(!/Must never/.test(await page.evaluate(() => JSON.stringify([...items.map(d => d.title)]))), 'a repo outside board.yml is read in');
  expect(await page.locator('#list .ask').count() === 3 && (await titles())[0] === 'Run the board sync by hand only', 'ready to merge is not first: ' + await titles());
  await page.click('#list .ask .btn-primary');
  expect(await page.evaluate(() => window.copied) === 'Merge it: https://github.com/demo/ai-tools/pull/112', 'copied: ' + await page.evaluate(() => window.copied));
  expect(await page.isVisible('#toast') && await page.evaluate(() => { const t = document.getElementById('toast').getBoundingClientRect(); return t.top > 57 && t.bottom <= innerHeight - 8 && t.left >= 0 && t.right <= innerWidth; }), 'the Copied note runs off the screen');
  expect(await page.getAttribute('#list .ask .btn-primary', 'href') === 'https://claude.ai/code/project/chan_demo?thread=cmsg_demo', 'merging does not open its thread');
  await page.locator('#list .ask').filter({ hasText: 'photo review' }).locator('button').first().click();
  expect(!sent.length && await page.evaluate(() => window.copied) === 'My answer on https://github.com/demo/homelab/issues/386 is: Its own address.', 'without a key: ' + sent + await page.evaluate(() => window.copied));

  // With the key on the server an answer goes straight out, after a moment to
  // take it back. Merging is never one of them. A page left open from before
  // the key was there finds it when he comes back to it (homelab#544).
  key = true;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForFunction(() => /goes straight to Claude/.test(document.getElementById('said').textContent), null, { timeout: 3000 }).catch(() => expect(false, 'an open page never finds the key'));
  // A tap on the saved copy, before GitHub has answered, waits and then sends.
  slow = 700; await page.evaluate(() => { window.copied = null; });
  await page.goto('http://home.test/work/?early');
  await page.locator('#list .ask[data-id$="#58"] button:text-is("Yes, start it")').click();
  expect(/Checking “Yes, start it”/.test(await text('#list .ask[data-id$="#58"]')), 'an early tap: ' + await text('#list .ask[data-id$="#58"]'));
  if (phone) await shot('checking');
  await page.locator('#list .ask[data-id$="#58"]').locator('text=Sending “Yes, start it”').waitFor();
  await page.locator('#list .ask[data-id$="#58"] button:text-is("Undo")').click();
  expect(!sent.length && !await page.evaluate(() => window.copied), 'an early tap copied or sent');
  // Explaining changes nothing, so it goes without waiting for GitHub.
  slow = 4000;
  await page.goto('http://home.test/work/?explain');
  await page.locator('#list .ask[data-id$="#58"] button:text-is("Explain it to me")').click();
  await page.locator('#list .ask[data-id$="#58"]').locator('text=Sending “Explain it to me”').waitFor({ timeout: 2000 }).catch(() => expect(false, 'Explain waits for the list'));
  await page.locator('#list .ask[data-id$="#58"] button:text-is("Undo")').click();
  slow = 0;
  await open();
  await page.waitForFunction(() => /goes straight to Claude/.test(document.getElementById('said').textContent));
  await page.clock.install();
  const cardOf = n => page.locator(`#list .ask[data-id$="#${n}"]`);
  const top = async n => (await cardOf(n).boundingBox()).y;
  await cardOf(58).scrollIntoViewIfNeeded();
  const y58 = await top(58);
  await cardOf(58).locator('button:text-is("Yes, start it")').click();
  expect(/Sending “Yes, start it”/.test(await cardOf(58).textContent()) && Math.abs(await top(58) - y58) < 2, 'the press does not show, or moved the card');
  if (phone) await shot('undo');
  await page.clock.runFor(4000);
  expect(await page.evaluate(() => document.activeElement.textContent) === 'Undo', 'the keyboard is not on Undo');
  await cardOf(58).locator('button:text-is("Undo")').click();
  await page.clock.runFor(9000);
  expect(!sent.length && await cardOf(58).locator('text=Yes, start it').count() === 1, 'taken back but sent: ' + sent);
  await cardOf(386).locator('button:text-is("Inside Home")').click();
  await page.clock.runFor(5100);
  await cardOf(386).locator('text=Claude has it').waitFor();
  expect(sent.join() === 'POST answer-2/homelab/386' && await cardOf(386).locator('a:has-text("Open it in Claude")').getAttribute('href') === 'https://claude.ai/code/session_demo', 'sent: ' + sent);
  await shot('sent');
  // Leaving the page right after a press still sends it, once.
  await cardOf(58).locator('button:text-is("Not now")').click();
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await cardOf(58).locator('text=Claude has it').waitFor();
  await page.clock.runFor(9000);
  expect(sent.length === 2 && sent[1] === 'POST later/driftwood/58', 'leaving: ' + sent);
  // It is still answered after a reload, and can be answered again.
  await open();
  expect(await page.locator('text=Claude has it').count() === 2, 'a reload forgot what was sent');
  await cardOf(58).locator('button:text-is("Answer again")').click();
  for (const [r, why] of [[429, /30 presses/], [401, /refused/], [502, /Probably sent/], [0, /Probably sent/]]) {
    reply = r;
    await cardOf(58).locator('button:has-text("Explain it to me"), button:has-text("Try again")').first().click();
    if (r === 429) await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await page.waitForFunction(x => new RegExp(x).test(document.getElementById('list').textContent), why.source).catch(() => {});
    expect(why.test(await cardOf(58).textContent()), r + ': ' + await cardOf(58).textContent());
    if (r === 401) {
      await cardOf(58).locator('button:text-is("Copy it instead")').click();
      expect(/^Help me decide this: .*driftwood\/issues\/58/.test(await page.evaluate(() => window.copied)), 'copied after a failure: ' + await page.evaluate(() => window.copied));
    }
  }
  await shot('failed');
  // Going to another page mid-send, for real: the same yes isn't offered again.
  await cardOf(58).locator('button:text-is("Answer again")').click();
  reply = 'hang'; sent.length = 0;
  await cardOf(58).locator('button:text-is("Yes, start it")').click();
  await open();
  // (The stub never sees a request made while a page closes; a real server does.)
  expect(/Probably sent: “Yes, start it”/.test(await cardOf(58).textContent()), 'left mid-send: ' + await cardOf(58).textContent());
  // A second tab knows, and a press there doesn't wipe this tab's.
  const tab = await ctx.newPage();
  await tab.route('http://home.test/**', serve);
  await tab.goto('http://home.test/work/');
  await tab.waitForFunction(() => /goes straight to Claude/.test(document.getElementById('said').textContent));
  expect(/Probably sent/.test(await tab.textContent('#list .ask[data-id$="#58"]')), 'the other tab offers it again');
  await cardOf(58).locator('button:text-is("Answer again")').click();
  await tab.waitForFunction(() => /Yes, start it/.test(document.querySelector('#list .ask[data-id$="#58"] .acts').textContent), null, { timeout: 3000 }).catch(() => expect(false, 'the other tab did not follow'));
  await tab.close();
  // A list from earlier is read again before a press goes out, never copied.
  reply = 200; sent.length = 0;
  const old = () => page.evaluate(() => { window.copied = null; readAt -= 3600000; render(); });
  await old(); slow = 300;
  await cardOf(58).locator('button:text-is("Not now")').click();
  expect(/Checking “Not now”/.test(await cardOf(58).textContent()), 'an old list: ' + await cardOf(58).textContent());
  await cardOf(58).locator('text=Sending “Not now”').waitFor();
  await cardOf(58).locator('button:text-is("Undo")').click();
  // Taken back while it checks.
  await old();
  await cardOf(58).locator('button:text-is("Not now")').click();
  await cardOf(58).locator('button:text-is("Undo")').click();
  await page.waitForFunction(() => fresh());
  await page.clock.runFor(9000);
  expect(!sent.length && await cardOf(58).locator('button:text-is("Not now")').count() === 1, 'taken back while checking, but sent: ' + sent);
  // It changed in the meantime: nothing goes out.
  await old();
  await page.evaluate(() => { items.find(d => d.id.endsWith('#58')).at -= 5000; });
  await cardOf(58).locator('button:text-is("Not now")').click();
  await page.waitForFunction(() => /changed since you last looked/.test(document.getElementById('toast').textContent));
  await page.clock.runFor(9000);
  expect(!sent.length && await page.evaluate(() => window.copied) === null, 'changed, but sent: ' + sent);
  // GitHub can't be read at all: it says so, and offers the words.
  await old(); slow = 0; fail = true;
  await cardOf(58).locator('button:text-is("Not now")').click();
  await cardOf(58).locator('text=GitHub can’t be read').waitFor();
  fail = false;
  await cardOf(58).locator('button:text-is("Copy it instead")').click();
  expect(!sent.length && /^Not now: pause/.test(await page.evaluate(() => window.copied)), 'the words: ' + await page.evaluate(() => window.copied));
  await cardOf(58).locator('button:text-is("Try again")').click();
  await cardOf(58).locator('text=Claude has it').waitFor();
  expect(sent.join() === 'POST later/driftwood/58', 'Try again after a failed read: ' + sent);
  // Try again after the question changed: the answer was for the old one.
  await page.evaluate(() => localStorage.clear());
  await old(); sent.length = 0; fail = true;
  await cardOf(58).locator('button:text-is("Not now")').click();
  await cardOf(58).locator('text=GitHub can’t be read').waitFor();
  fail = false;
  await page.evaluate(async () => { await load(); items.find(d => d.id.endsWith('#58')).at += 5000; render(); });
  await cardOf(58).locator('button:text-is("Try again")').click();
  await page.waitForFunction(() => /changed since you last looked/.test(document.getElementById('toast').textContent));
  expect(!sent.length, 'Try again sent an answer to an older question: ' + sent);
  // Another tab sends it while this one is still checking: once is enough.
  await page.evaluate(() => load());
  await old(); slow = 500;
  await cardOf(58).locator('button:text-is("Not now")').click();
  await page.evaluate(() => localStorage.setItem('asks.sent.v1', JSON.stringify({ 'driftwood/58': { how: 'later', label: 'Not now', words: 'demo', at: Date.now(), step: 'in', url: '' } })));
  await page.waitForFunction(() => fresh());
  await page.clock.runFor(9000);
  expect(!sent.length && /Claude has it/.test(await cardOf(58).textContent()), 'sent by two tabs: ' + sent);
  // He goes to the Claude app while it checks: it goes out as soon as it can.
  await page.evaluate(() => { localStorage.clear(); render(); });
  await old();
  await cardOf(58).locator('button:text-is("Not now")').click();
  await page.evaluate(() => Object.defineProperty(document, 'hidden', { value: true, configurable: true }));
  await cardOf(58).locator('text=Claude has it').waitFor({ timeout: 4000 }).catch(() => expect(false, 'left while checking: not sent'));
  expect(sent.join() === 'POST later/driftwood/58', 'left while checking: ' + sent);
  await page.evaluate(() => { delete document.hidden; });
  slow = 0; sent.length = 0;
  // "Try again" sends nothing at all once another tab got through.
  const put58 = step => page.evaluate(s => { localStorage.setItem('asks.sent.v1', JSON.stringify({ 'driftwood/58': { how: 'start', label: 'Yes, start it', words: 'Yes, start it: demo', at: Date.now(), step: s, url: '' } })); render(); }, step);
  await page.evaluate(() => { localStorage.clear(); render(); });
  reply = 429;
  await cardOf(58).locator('button:text-is("Not now")').click();
  await page.clock.runFor(5100);
  await cardOf(58).locator('text=Not sent').waitFor();
  sent.length = 0;
  await put58('in');
  expect(/Claude has it/.test(await cardOf(58).textContent()), 'another tab got through, and this one still says Not sent');
  // Storage that is full doesn't make it forget.
  reply = 200;
  await page.evaluate(() => { localStorage.clear(); Storage.prototype.setItem = () => { throw new Error('full'); }; });
  await open();
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new Error('full'); }; });
  await page.waitForFunction(() => /goes straight to Claude/.test(document.getElementById('said').textContent));
  await cardOf(58).locator('button:text-is("Not now")').click();
  await page.clock.runFor(5100);
  await cardOf(58).locator('text=Claude has it').waitFor({ timeout: 3000 }).catch(() => expect(false, 'full storage forgot the press'));
  sent.length = 0;
  // A PR that isn't ready to merge offers no yes.
  expect(await page.evaluate(() => { const it = { ...items.find(d => d.n === 58), url: 'https://github.com/demo/driftwood/pull/59', thread: '' }; return !/data-how="start"/.test(Asks.buttons(it)) && /data-how="explain"/.test(Asks.buttons(it)); }), 'a pull request offers a yes');
  expect(!sent.some(s => /ai-tools|merge/.test(s)), 'a merge was sent: ' + sent);
  key = false; reply = 200; sent.length = 0;
  await page.evaluate(() => localStorage.clear());
  await open();

  // The picks share the width: nothing to scroll sideways, nothing cut off.
  expect(await page.$$eval('#picks, #picks button', l => l.every(e => e.scrollWidth <= e.clientWidth + 1)), 'a pick is cut off');

  // Each list opens its rows in place and the row that was tapped stays put.
  for (const [k, n] of [['doing', 4], ['next', 7], ['held', 4]]) {
    await page.click(`#picks [data-tab=${k}]`);
    expect(await qs() === '?status=' + k && await page.locator('#list > li').count() === n, k + ': ' + await qs() + ' ' + await titles());
    if (k !== 'doing') await shot(k);
    const row = page.locator('#list [data-open]').nth(1);
    await row.scrollIntoViewIfNeeded();
    const y = (await row.boundingBox()).y;
    await row.click();
    expect(Math.abs((await row.boundingBox()).y - y) < 2 && await row.getAttribute('aria-expanded') === 'true' && await page.isVisible('#list .inside a[target=_blank]'), k + ': the row moved or did not open');
    if (k === 'next') {
      await shot('open');
      await page.click('#list .inside [data-copy]');
      expect(/^build [\w.-]+#\d+$/.test(await page.evaluate(() => window.copied)), 'start copied: ' + await page.evaluate(() => window.copied));
    }
    await row.click();
    expect(await page.locator('#list .inside').count() === 0, k + ': the row did not close');
  }
  expect(/blocked by homelab#362/.test(await text('#list')) && /paused/.test(await text('#list')) && /not decided yet/.test(await text('#list')), 'on hold does not say why: ' + await text('#list'));
  await page.goBack(); await page.goBack();
  expect(await qs() === '?status=doing' && await page.getAttribute('[data-tab=doing]', 'aria-pressed') === 'true' && /checks failing/.test(await text('#list')), 'Back did not return: ' + await qs());

  // Find: the project you name first, any list, every word.
  await page.fill('#q', 'driftwood');
  expect((await titles()).join() === 'Spec the AWS provider,Validate CI output format' && await text('#said') === '2 found' && await page.isHidden('#picks'), 'find: ' + await titles());
  await shot('find');
  await page.fill('#q', 'focus ring');
  expect((await titles())[0] === 'Focus ring on dark cards', 'find two words: ' + await titles());
  await page.fill('#q', 'zzz');
  expect(/Nothing matches/.test(await text('#said')) && await page.isHidden('#list'), 'find nothing: ' + await text('#said'));
  await page.fill('#q', '');
  expect(await page.isVisible('#picks'), 'clearing find did not bring the lists back');

  // Bot bodies are HTML inside Markdown: one plain sentence, no markup.
  await open('?open=homelab%23390');
  const bot = await text('#list .inside p');
  expect(/^Bumps the npm_and_yarn group/.test(bot) && !/<|7da442b/.test(bot), 'bot body: ' + bot);

  // Links from Home, search, Ideas and old bookmarks.
  for (const [at, want] of [['#you', 'you'], ['#held', 'held'], ['?status=doing', 'doing'], ['?open=guidebook%2366', 'next'], ['?open=homelab%23386', 'you']]) {
    await open(at);
    expect(await page.getAttribute(`[data-tab=${want}]`, 'aria-pressed') === 'true', at + ' did not show ' + want);
    if (at.includes('open=')) expect(await page.evaluate(() => { const r = document.activeElement.getBoundingClientRect(); return document.activeElement.closest('#list') && r.top >= 57 && r.bottom <= innerHeight; }), at + ' is not in view');
  }
  await open('?repo=design');
  expect(await page.inputValue('#q') === 'design' && (await titles()).slice(0, 2).every(t => /colour|Focus/.test(t)), '?repo= link: ' + await titles());
  await open('?open=homelab%231');
  expect(/homelab#1 isn’t open any more/.test(await text('#said')), 'a closed item: ' + await text('#said'));

  // A link to something that moved since the saved copy: shown where it was,
  // then where it is now, unless he has tapped something in between.
  const older = () => page.evaluate(() => { const c = JSON.parse(localStorage.getItem('work.cache.v1')), l = c.nodes.find(n => n.number === 41).labels; l.nodes = l.nodes.filter(x => x.name !== 'agent:working'); localStorage.setItem('work.cache.v1', JSON.stringify(c)); });
  for (const tap of [false, '#picks [data-tab=held]', '#q']) {
    await open(); await older(); slow = 600;
    await page.goto('http://home.test/work/?open=design%2341');
    await page.waitForFunction(() => document.querySelector('[data-tab=next][aria-pressed=true]') && document.querySelector('#list .inside'));
    if (tap) await page.click(tap);
    await page.waitForFunction(() => !/Reading GitHub/.test(document.getElementById('sub').textContent));
    const at = await page.evaluate(() => { const r = document.activeElement.getBoundingClientRect(); return { tab: document.querySelector('#picks [aria-pressed=true]').dataset.tab, open: document.activeElement.dataset.open || document.activeElement.id, seen: r.top >= 57 && r.bottom <= innerHeight }; });
    expect(tap === '#q' ? at.open === 'q' : tap ? at.tab === 'held' : at.tab === 'doing' && at.open === 'design#41' && at.seen, 'a link to an item that moved, tapped ' + tap + ': ' + JSON.stringify(at));
    slow = 0;
  }

  // The last copy is drawn at once, and never passes for new.
  slow = 1500;
  await page.goto('http://home.test/work/?a');
  await page.waitForSelector('#list .ask', { timeout: 1000 }).catch(() => {});
  expect(await page.locator('#list .ask').count() === 3 && /Reading GitHub… This is from/.test(await text('#sub')), 'cached copy: ' + await text('#sub'));
  slow = 0; fail = true;
  await page.evaluate(() => { const c = JSON.parse(localStorage.getItem('work.cache.v1')); c.at -= 3 * 86400000; c.nodes = c.nodes.filter(n => !n.labels.nodes.some(l => l.name === 'needs:anthony')); localStorage.setItem('work.cache.v1', JSON.stringify(c)); });
  await page.goto('http://home.test/work/?b');
  await page.waitForFunction(() => /Can’t read GitHub/.test(document.getElementById('sub').textContent));
  expect(/from [A-Z][a-z]{2} \d/.test(await text('#sub')) && !/caught up/.test(await text('main')) && /Nothing was waiting at/.test(await text('#said')), 'old copy: ' + await text('#sub') + ' / ' + await text('#said'));
  await shot('stale');
  await page.evaluate(() => localStorage.clear());
  await page.goto('http://home.test/work/?c');
  await page.waitForFunction(() => /Can’t read GitHub\. /.test(document.getElementById('sub').textContent));
  expect(await page.isHidden('#page'), 'shows empty lists with nothing read');

  // Search: results that arrive late push the list down, and the one the
  // arrows picked stays picked.
  fail = false; slow = 800;
  await page.goto('http://home.test/work/?d');
  await page.keyboard.press('/');
  await page.waitForSelector('.platform-hit');
  await page.fill('#platform-q', 'home');
  await page.keyboard.press('ArrowDown');
  const chosen = () => page.evaluate(() => { const l = [...document.querySelectorAll('.platform-hit')], i = l.findIndex(e => e.getAttribute('aria-selected') === 'true'); return { i, href: l[i].getAttribute('href') }; });
  const first = await chosen();
  await page.waitForSelector('.platform-hit[href^="/work/?"]', { timeout: 6000 }).catch(() => {});
  const later = await chosen();
  expect(later.i > first.i && later.href === first.href, 'late results moved the search selection: ' + JSON.stringify([first, later]));
  expect(!errors.length, 'page errors: ' + errors.join('; '));
  await ctx.close();
}));
await browser.close();
console.log(failed ? `${failed} check(s) failed` : 'all checks passed', '— screenshots in', OUT);
process.exit(failed ? 1 : 0);
