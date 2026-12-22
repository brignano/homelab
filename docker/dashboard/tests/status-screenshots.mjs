// Renders Status against a stubbed Prometheus with demo data: all good, a site
// and a late job, no internet, and no Prometheus at all. Phone (390) and
// desktop (1280), light and dark, plus 320 and 820 for sideways scroll.
//
//   node docker/dashboard/tests/status-screenshots.mjs [outdir]
//
// Needs Playwright (preinstalled in cloud sessions; `npx playwright` locally).
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const DASH = join(here, '..');
const OUT = process.argv[2] || join(here, 'out');
mkdirSync(OUT, { recursive: true });
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

const SITES = ['architecture.brignano.io', 'breakeven.brignano.io', 'brignano.io', 'design.brignano.io', 'driftwood.brignano.io', 'guidebook.brignano.io', 'hoststats.brignano.io', 'sites.brignano.io', 'standby.brignano.io'];
const APPS = [['http://grafana:3000/api/health'], ['http://prometheus:9090/-/healthy'], ['http://loki:3100/ready'], ['http://portainer:9000/'], ['http://caddy/health'], ['http://jellyfin:8096/health', 'jellyfin'], ['http://gluetun:9999/', 'gluetun'], ['http://gluetun:8080/', 'qbittorrent'], ['http://sonarr:8989/ping', 'sonarr'], ['http://radarr:7878/ping', 'radarr'], ['http://prowlarr:9696/ping', 'prowlarr'], ['http://cleanuparr:11011/health', 'cleanuparr'], ['http://clipreview:8000/', 'clipreview'], ['http://flaresolverr:8191/health', 'flaresolverr'], ['http://host.docker.internal:8123/manifest.json', 'home-assistant']];
const G = 1e9;
let mode = 'good';
function answer(q) {
  const now = Date.now() / 1000, row = (metric, v) => ({ metric, value: [now, String(v)] });
  const probes = f => [...SITES.map((s, i) => row({ job: 'blackbox-public', instance: `https://${s}/`, service: s }, f(s, i))), ...APPS.map(([instance, service], i) => row({ job: 'blackbox', instance, ...(service && { service }) }, f(instance, i))), row({ job: 'blackbox-dns-upstream', instance: '1.1.1.1:53', probe: 'upstream' }, f('dns', 0))];
  const job = (n, ago) => row({ __name__: 'homelab_' + n }, ago);
  if (q === 'probe_success') return probes(s => mode === 'offline' ? +!(SITES.includes(s) || s === 'dns') : mode === 'trouble' && /driftwood/.test(s) || mode === 'apps' && /sonarr|caddy/.test(s) ? 0 : 1);
  if (q === 'probe_duration_seconds') return probes((s, i) => /guidebook/.test(s) ? 1.4 : 0.012 + i * 0.017);
  if (q.startsWith('{__name__')) return [job('auto_deploy_timestamp_seconds', now - 200), job('offsite_timestamp_seconds', now - 3 * 3600), job('offsite_success', 1), job('photos_timestamp_seconds', now - 6 * 3600), job('photos_success', 1), job('repo_sync_timestamp_seconds', now - (mode === 'trouble' ? 30 : 3) * 3600), job('repo_sync_success', 1), job('epg_guide_timestamp_seconds', now - 5 * 3600), job('epg_playlist_timestamp_seconds', now - 5 * 3600), job('smart_check_timestamp_seconds', now - 5 * 3600), job('drive_temp_check_timestamp_seconds', now - 900), job('drive_watchdog_timestamp_seconds', now - 120), job('disk_guard_timestamp_seconds', now - 400)];
  if (/^time\(\) - max by/.test(q)) return [row({ instance: 'https://driftwood.brignano.io/' }, 7 * 60)];
  if (/filesystem_size/.test(q)) return [row({ mountpoint: '/' }, 200 * G), row({ mountpoint: '/mnt/media' }, 4000 * G)];
  if (/deriv/.test(q)) return [row({ mountpoint: '/' }, 0), row({ mountpoint: '/mnt/media' }, 90000)];
  if (/filesystem_avail/.test(q)) return [row({ mountpoint: '/' }, 156 * G), row({ mountpoint: '/mnt/media' }, 2760 * G)];
  if (q === 'homelab_media_folder_bytes') return [['/media/movies', 700], ['/media/tv', 410], ['/media/photos', 120]].map(([path, v]) => row({ path }, v * G));
  if (/^topk\(3.*cpu/.test(q)) return [row({ name: 'jellyfin' }, 9), row({ name: 'prometheus' }, 3), row({ name: 'grafana' }, 1.2)];
  if (/^topk\(3/.test(q)) return [row({ name: 'jellyfin' }, 1.1 * G), row({ name: 'home-assistant' }, 0.7 * G)];
  if (/session_state/.test(q)) return [row({ session_id: 'a', state: 'working', device: 'cloud' }, now - 60), row({ session_id: 'b', state: 'waiting', device: 'mac' }, now - 5000)];
  if (/^100 \* \(1 - avg/.test(q)) return [row({}, 11.6)];
  if (/MemTotal/.test(q) && !/Swap/.test(q)) return [row({}, 16.4 * G)];
  if (/MemAvailable/.test(q)) return [row({}, 9.1 * G)];
  if (/hwmon/.test(q)) return [row({}, 54)];
  if (/receive.*5m/.test(q)) return [row({}, 2.4e6)];
  return [row({}, 1)].filter(() => !/last_seen|container_running/.test(q));
}

let failed = 0;
const browser = await chromium.launch();
const ctxs = [[320, 700, 'light'], [390, 844, 'light'], [390, 844, 'dark'], [820, 1180, 'light'], [1280, 900, 'light'], [1280, 900, 'dark']];
for (const [width, height, scheme] of ctxs) {
  const phone = width < 700;
  const page = await browser.newPage({ viewport: { width, height }, colorScheme: scheme, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone });
  const errors = [];
  page.on('pageerror', e => { if (!/Transition was/.test(e.message)) errors.push(e.message); });
  const expect = (ok, msg) => { if (!ok) { failed++; console.error(`FAIL ${width}/${scheme}/${mode}: ${msg}`); } };
  await page.route('**/*', route => {
    const url = new URL(route.request().url()), p = url.pathname;
    if (p.startsWith('/api/prom')) {
      if (mode === 'dead') return route.fulfill({ status: 502, body: '' });
      const now = Date.now() / 1000;
      const result = p.endsWith('query_range') ? [{ metric: {}, values: Array.from({ length: 30 }, (_, i) => [now, String(10 + 6 * Math.sin(i / 3))]) }] : answer(url.searchParams.get('query'));
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ status: 'success', data: { result } }) });
    }
    if (p === '/services.json' && mode === 'nolist') return route.fulfill({ status: 404, body: '' });
    if (p === '/api/home.json') return route.fulfill({ contentType: 'application/json', body: '{"healthchecks":"demo"}' });
    const file = p.startsWith('/assets/') || p.startsWith('/icons/') ? join(DASH, p) : join(DASH, 'site', p.endsWith('/') ? p + 'index.html' : p);
    if (!existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: TYPES[extname(file)] || 'text/plain', body: readFileSync(file) });
  });
  const shot = n => page.screenshot({ path: join(OUT, `status-${n}-${width}-${scheme}.png`), fullPage: false });
  // The shell scrolls inside .app-main, so a whole-page picture needs a tall window.
  const tall = async n => { const h = await page.evaluate(() => document.querySelector('.app-main').scrollHeight); await page.setViewportSize({ width, height: Math.min(h + 130, 4000) }); await page.waitForTimeout(150); await shot(n); await page.setViewportSize({ width, height }); };
  const go = async (m, hash = '') => { mode = m; await page.goto('about:blank'); await page.goto('http://home.test/status/' + hash); await page.waitForFunction(() => document.getElementById('verdict').textContent !== 'Checking…'); await page.waitForTimeout(250); };
  const h1 = () => page.textContent('#verdict');
  const fits = async () => expect(await page.evaluate(() => { const m = document.querySelector('.app-main'); return m.scrollWidth <= m.clientWidth && document.documentElement.scrollWidth <= innerWidth; }), 'scrolls sideways');

  await go('good');
  expect(await h1() === 'Everything is working.', 'headline: ' + await h1());
  expect(await page.isHidden('#trouble'), 'trouble shown when all is well');
  await shot('good'); await tall('good-full'); await fits();
  // Every group, drive and card opens and closes.
  for (const id of ['sites', 'apps', 'jobs', 'sys', 'media']) { await page.click(`[data-open=${id}]`); expect(await page.isVisible(`#g-${id} .inside`), id + ' did not open'); }
  for (const id of ['cpu', 'mem', 'temp', 'net']) { await page.click(`[data-open=${id}]`); expect(await page.isVisible('#detail') && await page.getAttribute(`[data-open=${id}]`, 'aria-expanded') === 'true', id + ' did not open'); }
  expect(await page.locator('.stat[aria-expanded=true]').count() === 1, 'more than one card open');
  await tall('open-full'); await fits();
  await page.click('#refresh');
  await page.waitForTimeout(200);
  expect(await page.isVisible('#g-jobs .inside'), 'a refresh closed an open group');
  await page.click('[data-open=net]'); expect(await page.isHidden('#detail'), 'card did not close');
  // The picture is drawn from services.json: every app at home is in it once.
  const chips = await page.locator('#fit .chip').allTextContents();
  expect(chips.filter(c => /^Jellyfin/.test(c)).length === 1 && chips.some(c => /^Kali, asleep/.test(c)), 'picture: ' + chips.join(' | '));
  await page.locator('#map').screenshot({ path: join(OUT, `status-map-${width}-${scheme}.png`) });
  await go('good', '#jobs');
  expect(await page.isVisible('#g-jobs .inside'), '#jobs did not open Jobs');

  // Only the middle may scroll: a taller document slides the page behind its frame.
  await go('good');
  expect(await page.evaluate(() => { scrollTo(0, 9999); return scrollY === 0; }), 'the whole page scrolls behind its frame');
  // A panel opened from the bottom edge ends up on screen, with its row.
  for (const id of ['apps', 'media', 'cpu', 'net']) {
    const q = '#body [data-open=' + id + ']';
    await page.evaluate(q => { const m = document.querySelector('.app-main'); m.scrollTop += document.querySelector(q).getBoundingClientRect().bottom - m.getBoundingClientRect().bottom + 4; }, q);
    await page.click(q);
    await page.waitForTimeout(700);
    const at = await page.evaluate(q => {
      const m = document.querySelector('.app-main').getBoundingClientRect(), row = document.querySelector(q), p = (row.closest('li')?.querySelector('.inside') || document.getElementById('detail')).getBoundingClientRect(), t = row.getBoundingClientRect();
      return { row: t.top >= m.top && t.bottom <= m.bottom, panel: p.bottom <= m.bottom || t.top - m.top < 20 };
    }, q);
    expect(at.row && at.panel, id + ' opens out of sight ' + JSON.stringify(at));
  }
  await go('trouble');
  await page.waitForTimeout(200);
  expect(await h1() === 'driftwood is down.', 'headline: ' + await h1());
  expect(/Down for 7 min/.test(await page.textContent('#troublelist')), 'no time since it went down');
  await shot('trouble'); await tall('trouble-full'); await fits();
  await page.click('[data-copy]');
  expect(await page.isVisible('#toast'), 'no note after copying');
  await go('apps');
  expect(await h1() === '2 things are down.', 'headline: ' + await h1());
  expect(/Sonarr, down/.test(await page.textContent('#fit')) && /Front door, down/.test(await page.textContent('#fit')), 'picture does not say what is down');
  await go('nolist');
  expect(await page.isHidden('#map') && await page.isVisible('#running'), 'picture shown without the app list');
  await go('offline');
  expect(await h1() === 'The internet is down.' && await page.locator('.ask').count() === 1, 'offline: ' + await h1());
  await go('dead');
  expect(await h1() === 'Can’t read the checks.' && await page.isHidden('#body'), 'no Prometheus: ' + await h1());
  await shot('dead'); await fits();
  expect(!errors.length, 'page errors: ' + errors.join('; '));
  await page.close();
}
await browser.close();
console.log(failed ? `${failed} check(s) failed` : 'all checks passed', '— screenshots in', OUT);
process.exit(failed ? 1 : 0);
