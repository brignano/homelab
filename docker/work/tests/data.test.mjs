// The status rules in site/data.js.   node --test docker/work/tests/data.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
await import('../site/data.js');

const at = new Date().toISOString();
const base = (number, labels) => ({ number, title: 'T' + number, url: 'https://github.com/demo/r/' + number, body: '## Decisions\n- x', createdAt: at, updatedAt: at, author: { login: 'me' }, authorAssociation: 'OWNER', repository: { name: 'r' }, labels: { nodes: labels.map(name => ({ name })) }, comments: { nodes: [{ bodyText: 'Comment on ' + number + ' goes here.' }] } });
const issue = (n, ...l) => ({ __typename: 'Issue', ...base(n, l), closedByPullRequestsReferences: { nodes: [] } });
const pr = (n, closes, state, ...l) => ({ __typename: 'PullRequest', ...base(n, l), isDraft: false, reviewDecision: null, commits: { nodes: [{ commit: { statusCheckRollup: { state } } }] }, closingIssuesReferences: { nodes: closes.map(number => ({ number, repository: { name: 'r' } })) } });
const rows = nodes => WorkData.classify(nodes).map(d => [d.id, d.s, d.pill && d.pill[0]]);

test('a question on a PR shows once, on the first issue it closes', () => {
  const list = [issue(1, 'agent:working'), issue(2, 'agent:working'), pr(3, [1, 2], 'SUCCESS', 'needs:anthony')];
  assert.deepEqual(rows(list), [['r#1', 'you', 'Ready to merge'], ['r#2', 'doing', 'In review']]);
  const [first] = WorkData.classify(list);
  assert.equal(first.askUrl, 'https://github.com/demo/r/3');
  assert.equal(first.ask, 'Comment on 3 goes here.');
});
test('it is not ready to merge until its checks pass', () => {
  assert.deepEqual(rows([issue(1, 'agent:working'), pr(3, [1], 'PENDING', 'needs:anthony')]), [['r#1', 'you', 'Needs you']]);
});
test('a PR that asks nothing leaves its issue in progress', () => {
  assert.deepEqual(rows([issue(1, 'agent:working'), pr(3, [1], 'SUCCESS')]), [['r#1', 'doing', 'In review']]);
});
test('a PR that waits on him wins over its issue asking too', () => {
  assert.deepEqual(rows([issue(1, 'needs:anthony'), pr(3, [1], 'SUCCESS', 'needs:anthony')]), [['r#1', 'you', 'Ready to merge']]);
});
test('with two PRs on one issue, the one that waits is the one shown', () => {
  assert.deepEqual(rows([issue(1, 'agent:working'), pr(3, [1], 'SUCCESS', 'needs:anthony'), pr(4, [1], 'SUCCESS')]), [['r#1', 'you', 'Ready to merge']]);
  assert.deepEqual(rows([issue(1, 'agent:working'), pr(3, [1], 'SUCCESS', 'needs:anthony'), pr(4, [1], 'SUCCESS', 'needs:anthony')]).map(r => r.slice(0, 2)), [['r#1', 'you'], ['r#4', 'you']]);
});

const ask = (said, body = '## Problem\n\nThe page is slow to open.', login = 'me') => WorkData.question({ last: said && { author: { login }, bodyText: said }, body });
test('the question is one plain sentence', () => {
  assert.equal(ask('Reviewer: APPROVE\nReady to merge\nWhat you\'re approving: the new header. More.'), 'The new header. More.');
  assert.equal(ask('Two colours pass for `a_b` and #419 in <plan.json>. I like one.'), 'Two colours pass for `a_b` and #419 in <plan.json>.');
  assert.equal(ask('Ready to merge\nWhat you\'re approving: merging this one pull request.\nWhat changed: the map opens full screen.'), 'the map opens full screen.');
  assert.equal(ask('Ready to merge\nWhat you\'re approving: merging this one pull request.'), 'The page is slow to open.');
  assert.equal(ask('Ready to merge\n\nCI is green.'), 'The page is slow to open.');
  assert.equal(ask('The latest updates on your projects. Learn more.', undefined, 'vercel'), 'The page is slow to open.');
  assert.equal(ask(null, '## Problem\r\n\r\nWindows line endings are fine here.'), 'Windows line endings are fine here.');
  assert.equal(ask(null, '<!-- x -->\n_Requested by **Me** · [thread](https://e.com)_\n\n## What changed\n\nCloses #5. The menu opens on a phone.'), 'The menu opens on a phone.');
  assert.equal(ask(null, '## What changed\n\nPart of #5 (closes after a check).\n\nPages open twice as fast.'), 'Pages open twice as fast.');
  assert.equal(ask(null, 'A body with no heading at all.'), 'A body with no heading at all.');
  assert.equal(ask(null, ''), 'No description yet. Look first.');
});
