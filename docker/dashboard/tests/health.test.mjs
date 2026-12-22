// platform/health.js decides what Home and Status call up, late or down
// (homelab#526). Raw Prometheus rows in, words out.
//
//   node --test docker/dashboard/tests/health.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
new Function(readFileSync(join(here, '..', 'site', 'platform', 'health.js'), 'utf8'))();
const { shape, headline, count, rack } = globalThis.Health;

const NOW = 1800000000;
const probe = (job, instance, service, v = 1) => ({ m: { job, instance, service }, v });
const raw = (o = {}) => ({
  ok: [probe('blackbox-public', 'https://a.test/', 'a.test'), probe('blackbox-public', 'https://b.test/', 'b.test'),
    probe('blackbox', 'http://jellyfin:8096/health', 'jellyfin'), probe('blackbox-dns-upstream', '1.1.1.1:53')],
  secs: [], off: [], running: [], jobs: [{ m: { __name__: 'homelab_repo_sync_timestamp_seconds' }, v: NOW - 3600 }], ...o,
});
const SERVICES = { sections: [{ tiles: [{ name: 'Jellyfin', probe: 'http://jellyfin:8096/health' }, { name: 'Kali', container: 'kali-linux' }] }] };
const read = o => shape(raw(o), SERVICES, NOW);
const withDown = (...names) => ({ ok: raw().ok.map(r => names.includes(r.m.service) ? { ...r, v: 0 } : r) });

test('all good: sleeping desktops and jobs that are not set up are not trouble', () => {
  const h = read();
  assert.equal(headline(h), 'Everything is working.');
  assert.equal(count(h.sites, 'sites'), '2 up');
  assert.equal(count(h.apps, 'apps'), '1 up, 1 asleep');
  assert.equal(count(h.jobs, 'jobs'), '1 on time');
  assert.equal(h.offsite, null);
});
test('names what is down, and counts when there is more than one', () => {
  assert.equal(headline(read(withDown('b.test'))), 'b.test is down.');
  assert.equal(headline(read(withDown('jellyfin'))), 'Jellyfin is down.');
  assert.equal(headline(read(withDown('b.test', 'jellyfin'))), '2 things are down.');
  assert.equal(count(read(withDown('b.test')).sites, 'sites'), '1 of 2 down');
});
test('no internet is said as that, not as every site being down', () => {
  const o = withDown('a.test', 'b.test');
  o.ok = o.ok.map(r => /dns/.test(r.m.job) ? { ...r, v: 0 } : r);
  assert.equal(headline(read(o)), 'The internet is down.');
});
test('an app switched off on purpose is asleep, not down', () => {
  const h = read({ ...withDown('jellyfin'), off: [{ m: { container: 'jellyfin' }, v: 0 }] });
  assert.equal(headline(h), 'Everything is working.');
  assert.equal(h.apps.find(a => a.name === 'Jellyfin').state, 'nap');
});
test('a job past its time is late, a failed run says failed', () => {
  assert.equal(headline(read({ jobs: [{ m: { __name__: 'homelab_repo_sync_timestamp_seconds' }, v: NOW - 27 * 3600 }] })), 'Repo sync is late.');
  const failed = [{ m: { __name__: 'homelab_offsite_timestamp_seconds' }, v: NOW - 3600 }, { m: { __name__: 'homelab_offsite_success' }, v: 0 }];
  assert.equal(headline(read({ jobs: failed })), 'Offsite backup failed.');
});
test('one block per thing, and names from Prometheus are escaped', () => {
  const h = read({ ok: [probe('blackbox-public', 'https://x.test/', '<img src=x>')] });
  assert.ok(!rack(h).includes('<img'));
  assert.equal((rack(read()).match(/<i /g) || []).length, 2 + 2 + 1);
});
// The limits here repeat the alert's: two lists that must not drift apart.
test('job limits match the "A job stopped running" alert', () => {
  const rules = readFileSync(join(here, '..', '..', 'monitoring', 'grafana', 'provisioning', 'alerting', 'rules.yml'), 'utf8').replace(/\s+/g, ' ');
  let checked = 0;
  for (const [name, metric, max] of globalThis.Health.JOBS) {
    const m = rules.match(new RegExp('time\\(\\) - ' + metric + '\\) / \\(([\\d *]+)\\)'));
    if (!m) continue;
    checked++;
    assert.equal(max, m[1].split('*').reduce((a, n) => a * +n, 1), name);
  }
  assert.ok(checked >= 7, 'only ' + checked + ' limits found in rules.yml');
});
