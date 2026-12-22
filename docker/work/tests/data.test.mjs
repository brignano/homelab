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
