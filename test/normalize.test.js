import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeChecks, normalizePullRequest, normalizeRuns } from '../src/github/normalize.js';

const SHA1 = '1'.repeat(40);
const SHA2 = '2'.repeat(40);

function node(reviews, contexts = []) {
  return {
    id: 'PR_x',
    number: 42,
    title: 'Fix thing',
    url: 'https://github.com/o/r/pull/42',
    state: 'OPEN',
    isDraft: false,
    headRefOid: SHA2,
    baseRefName: 'main',
    baseRefOid: 'f'.repeat(40),
    isCrossRepository: true,
    maintainerCanModify: true,
    mergeStateStatus: 'CLEAN',
    autoMergeRequest: null,
    repository: { nameWithOwner: 'o/r', autoMergeAllowed: true },
    reviews: { nodes: reviews },
    commits: { nodes: [{ commit: { statusCheckRollup: contexts.length ? { state: 'PENDING', contexts: { nodes: contexts } } : null } }] },
  };
}

test('approval counts only if it is the viewer latest decisive review', () => {
  const pr = normalizePullRequest(
    node([
      { databaseId: 1, state: 'APPROVED', author: { login: 'vidit' }, commit: { oid: SHA1 } },
      { databaseId: 2, state: 'CHANGES_REQUESTED', author: { login: 'vidit' }, commit: { oid: SHA1 } },
      { databaseId: 3, state: 'COMMENTED', author: { login: 'vidit' }, commit: { oid: SHA1 } },
    ]),
    'vidit',
  );
  assert.equal(pr.viewerApproval, null, 'a later change request revokes the earlier approval');
  assert.equal(pr.viewerReview.reviewId, 2);
});

test('a fresh approval after a change request is pinned to its own commit', () => {
  const pr = normalizePullRequest(
    node([
      { databaseId: 1, state: 'CHANGES_REQUESTED', author: { login: 'vidit' }, commit: { oid: SHA1 } },
      { databaseId: 5, state: 'APPROVED', author: { login: 'someone-else' }, commit: { oid: SHA1 } },
      { databaseId: 9, state: 'APPROVED', author: { login: 'vidit' }, commit: { oid: SHA2 } },
    ]),
    'vidit',
  );
  assert.deepEqual(pr.viewerApproval, { state: 'APPROVED', reviewId: 9, commitSha: SHA2 });
});

test('dismissed approval is not an approval', () => {
  const pr = normalizePullRequest(node([{ databaseId: 1, state: 'DISMISSED', author: { login: 'vidit' }, commit: { oid: SHA1 } }]), 'vidit');
  assert.equal(pr.viewerApproval, null);
});

test('check runs and legacy statuses map to PASSED / FAILED / PENDING', () => {
  const checks = normalizeChecks([
    { __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' },
    { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' },
    { __typename: 'CheckRun', name: 'e2e', status: 'IN_PROGRESS', conclusion: null },
    { __typename: 'CheckRun', name: 'deploy', status: 'COMPLETED', conclusion: 'ACTION_REQUIRED' },
    { __typename: 'StatusContext', context: 'legacy/ci', state: 'SUCCESS' },
    { __typename: 'StatusContext', context: 'vercel', state: 'PENDING' },
    { __typename: 'StatusContext', context: 'sonar', state: 'ERROR' },
  ]);
  assert.deepEqual(
    checks.map((c) => [c.name, c.outcome]),
    [
      ['build', 'PASSED'],
      ['lint', 'FAILED'],
      ['e2e', 'PENDING'],
      ['deploy', 'PENDING'],
      ['legacy/ci', 'PASSED'],
      ['vercel', 'PENDING'],
      ['sonar', 'FAILED'],
    ],
  );
});

test('PR with no checks yet normalizes to an empty check list', () => {
  const pr = normalizePullRequest(node([]), 'vidit');
  assert.deepEqual(pr.checks, []);
});

test('runs: separates awaiting-approval runs from failed, rerunnable runs', () => {
  const runs = normalizeRuns([
    { id: 1, status: 'completed', conclusion: 'action_required' },
    { id: 2, status: 'action_required', conclusion: null },
    { id: 3, status: 'completed', conclusion: 'failure' },
    { id: 4, status: 'completed', conclusion: 'timed_out' },
    { id: 5, status: 'completed', conclusion: 'success' },
  ]);
  assert.deepEqual(runs, { awaitingApprovalRunIds: [1, 2], failedRunIds: [3, 4] });
});
