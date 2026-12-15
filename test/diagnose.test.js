import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULTS } from '../src/config.js';
import { diagnose } from '../src/core/diagnose.js';
import { Action, State } from '../src/core/states.js';

const NOW = new Date('2026-12-15T06:00:00Z');
const SHA = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const BASE_SHA = 'c'.repeat(40);
const POLICY = { ...DEFAULTS, dryRun: false };

function snap(overrides = {}) {
  return {
    nodeId: 'PR_1',
    repo: 'o/r',
    number: 1,
    title: 't',
    url: 'https://example/1',
    state: 'OPEN',
    isDraft: false,
    headSha: SHA,
    baseSha: BASE_SHA,
    isFork: true,
    maintainerCanModify: true,
    mergeStateStatus: 'CLEAN',
    autoMergeEnabled: false,
    autoMergeMethod: null,
    repoAutoMergeAllowed: true,
    viewerReview: { state: 'APPROVED', reviewId: 10, commitSha: SHA },
    viewerApproval: { state: 'APPROVED', reviewId: 10, commitSha: SHA },
    checks: [{ name: 'test', outcome: 'PASSED' }],
    runs: { awaitingApprovalRunIds: [], failedRunIds: [] },
    ...overrides,
  };
}

function record(overrides = {}) {
  return {
    approvedSha: SHA,
    approvedReviewId: 10,
    ciRerunCount: 0,
    ciRerunSha: null,
    branchUpdateCount: 0,
    lastBranchUpdateAt: null,
    pendingSelfUpdate: false,
    ...overrides,
  };
}

const run = (s, r = {}, p = {}) => diagnose({ snapshot: s, record: record(r), policy: { ...POLICY, ...p }, now: NOW });

test('clean, green, up to date: squash and merges pinned to the approved head', () => {
  const d = run(snap());
  assert.equal(d.state, State.MERGING);
  assert.deepEqual(d.action, { type: Action.MERGE_PR, mergeMethod: 'SQUASH', expectedHeadSha: SHA });
  assert.equal(d.active, true);
});

test('auto-merge already armed: no action, stays active', () => {
  const d = run(snap({ autoMergeEnabled: true, autoMergeMethod: 'SQUASH' }));
  assert.equal(d.state, State.AUTO_MERGE_ARMED);
  assert.equal(d.action, null);
  assert.equal(d.active, true);
});

test('merged PR leaves working memory with no action', () => {
  const d = run(snap({ state: 'MERGED' }));
  assert.equal(d.state, State.MERGED);
  assert.equal(d.active, false);
  assert.equal(d.action, null);
});

test('approval dismissed: stops and does not touch auto-merge when it is not armed', () => {
  const d = run(snap({ viewerApproval: null, viewerReview: { state: 'DISMISSED', reviewId: 10, commitSha: SHA } }));
  assert.equal(d.state, State.STOPPED_APPROVAL_REVOKED);
  assert.equal(d.active, false);
  assert.equal(d.action, null);
});

test('approval revoked while auto-merge is armed: disarms auto-merge first', () => {
  const d = run(snap({ viewerApproval: null, viewerReview: { state: 'CHANGES_REQUESTED', reviewId: 11, commitSha: SHA }, autoMergeEnabled: true }));
  assert.equal(d.state, State.STOPPED_APPROVAL_REVOKED);
  assert.equal(d.active, false);
  assert.deepEqual(d.action, { type: Action.DISABLE_AUTO_MERGE });
});

test('new commits after approval: stops, never acts on the unreviewed head', () => {
  const d = run(snap({ headSha: NEW }));
  assert.equal(d.state, State.STOPPED_NEW_COMMITS);
  assert.equal(d.active, false);
  assert.equal(d.action, null);
});

test('new commits while auto-merge is armed: stops and disarms', () => {
  const d = run(snap({ headSha: NEW, autoMergeEnabled: true }));
  assert.equal(d.state, State.STOPPED_NEW_COMMITS);
  assert.deepEqual(d.action, { type: Action.DISABLE_AUTO_MERGE });
});

test('merge conflict: stops for a human', () => {
  const d = run(snap({ mergeStateStatus: 'DIRTY' }));
  assert.equal(d.state, State.STOPPED_CONFLICT);
  assert.equal(d.active, false);
});

test('draft PR waits for a human and stays active', () => {
  const d = run(snap({ isDraft: true }));
  assert.equal(d.state, State.WAITING_HUMAN);
  assert.equal(d.active, true);
});

test('workflow runs awaiting approval: approves them on the approved head', () => {
  const d = run(snap({ runs: { awaitingApprovalRunIds: [101, 102], failedRunIds: [] }, checks: [] }));
  assert.equal(d.state, State.APPROVING_WORKFLOWS);
  assert.deepEqual(d.action, { type: Action.APPROVE_WORKFLOWS, runIds: [101, 102], expectedHeadSha: SHA });
});

test('workflow approval disabled by policy: waits for a human, no action', () => {
  const d = run(snap({ runs: { awaitingApprovalRunIds: [101], failedRunIds: [] }, checks: [] }), {}, { autoApproveWorkflows: false });
  assert.equal(d.state, State.WAITING_HUMAN);
  assert.equal(d.action, null);
});

test('failed check with a rerunnable run and budget left: re-runs failed jobs', () => {
  const d = run(snap({ checks: [{ name: 'test', outcome: 'FAILED' }], runs: { awaitingApprovalRunIds: [], failedRunIds: [7] } }));
  assert.equal(d.state, State.RERUNNING_CI);
  assert.deepEqual(d.action, { type: Action.RERUN_FAILED_CHECKS, runIds: [7], expectedHeadSha: SHA });
});

test('failed check after the rerun budget is spent on this head: stops', () => {
  const d = run(
    snap({ checks: [{ name: 'test', outcome: 'FAILED' }], runs: { awaitingApprovalRunIds: [], failedRunIds: [7] } }),
    { ciRerunCount: 2, ciRerunSha: SHA },
  );
  assert.equal(d.state, State.STOPPED_CI_FAILED);
  assert.equal(d.active, false);
});

test('rerun budget from an older head does not count against the current head', () => {
  const d = run(
    snap({ checks: [{ name: 'test', outcome: 'FAILED' }], runs: { awaitingApprovalRunIds: [], failedRunIds: [7] } }),
    { ciRerunCount: 2, ciRerunSha: 'c'.repeat(40) },
  );
  assert.equal(d.state, State.RERUNNING_CI);
});

test('matrix jobs with the same name are de-duplicated and summarized in the reason', () => {
  const matrix = Array.from({ length: 8 }, () => ({ name: 'tests (3.10)', outcome: 'FAILED' }));
  const d = run(snap({ checks: [...matrix, { name: 'lint', outcome: 'FAILED' }, { name: 'docs', outcome: 'FAILED' }, { name: 'e2e', outcome: 'FAILED' }], runs: { awaitingApprovalRunIds: [], failedRunIds: [7] } }), { ciRerunCount: 2, ciRerunSha: SHA });
  assert.equal(d.blocking.filter((b) => b === 'failed: tests (3.10)').length, 1);
  assert.match(d.reason, /tests \(3\.10\), lint, docs and 1 more/);
});

test('failure with no rerunnable run (external status check): stops rather than re-running', () => {
  const d = run(snap({ checks: [{ name: 'ext-scanner', outcome: 'FAILED' }], runs: { awaitingApprovalRunIds: [], failedRunIds: [] } }));
  assert.equal(d.state, State.STOPPED_CI_FAILED);
});

test('failure while other checks still run: waits before deciding', () => {
  const d = run(snap({ checks: [{ name: 'lint', outcome: 'FAILED' }, { name: 'test', outcome: 'PENDING' }], runs: { awaitingApprovalRunIds: [], failedRunIds: [7] } }));
  assert.equal(d.state, State.WAITING_CI);
  assert.equal(d.action, null);
});

test('ignored check names never block', () => {
  const d = run(snap({ checks: [{ name: 'optional-bench', outcome: 'FAILED' }, { name: 'test', outcome: 'PASSED' }] }), {}, { ignoreChecksPattern: '^optional-' });
  assert.equal(d.state, State.MERGING);
});

test('running checks: waits, no action', () => {
  const d = run(snap({ checks: [{ name: 'test', outcome: 'PENDING' }] }));
  assert.equal(d.state, State.WAITING_CI);
  assert.equal(d.action, null);
});

test('behind base with workflows awaiting approval: updates branch FIRST to avoid running CI twice', () => {
  const d = run(snap({ mergeStateStatus: 'BEHIND', checks: [], runs: { awaitingApprovalRunIds: [101], failedRunIds: [] } }));
  assert.equal(d.state, State.UPDATING_BRANCH);
  assert.deepEqual(d.action, { type: Action.UPDATE_BRANCH, method: 'REBASE_OR_MERGE', expectedHeadSha: SHA, baseSha: BASE_SHA });
});

test('behind base: updates the branch via the configured method (default rebase with merge fallback)', () => {
  const d = run(snap({ mergeStateStatus: 'BEHIND' }));
  assert.equal(d.state, State.UPDATING_BRANCH);
  assert.deepEqual(d.action, { type: Action.UPDATE_BRANCH, method: 'REBASE_OR_MERGE', expectedHeadSha: SHA, baseSha: BASE_SHA });
});

test('explicit rebase update uses REBASE method', () => {
  const d = run(snap({ mergeStateStatus: 'BEHIND' }), {}, { updateBranchMethod: 'REBASE' });
  assert.deepEqual(d.action, { type: Action.UPDATE_BRANCH, method: 'REBASE', expectedHeadSha: SHA, baseSha: BASE_SHA });
});

test('behind base inside the cooldown window: waits, no action', () => {
  const recent = new Date(NOW.getTime() - 2 * 60_000).toISOString();
  const d = run(snap({ mergeStateStatus: 'BEHIND' }), { lastBranchUpdateAt: recent, branchUpdateCount: 1 });
  assert.equal(d.state, State.UPDATING_BRANCH);
  assert.equal(d.action, null);
  assert.equal(d.reason.includes('cooldown') || d.reason.includes('next update'), true);
});

test('behind base after the update budget is exhausted: stops (busy base)', () => {
  const d = run(snap({ mergeStateStatus: 'BEHIND' }), { branchUpdateCount: 3 });
  assert.equal(d.state, State.STOPPED_UPDATE_LIMIT);
  assert.equal(d.active, false);
});

test('behind base on a fork the maintainer cannot edit: stops for a human', () => {
  const d = run(snap({ mergeStateStatus: 'BEHIND', maintainerCanModify: false }));
  assert.equal(d.state, State.STOPPED_FORK_LOCKED);
  assert.equal(d.active, false);
});

test('protection-blocked PR waits for a human but stays tracked', () => {
  const d = run(snap({ mergeStateStatus: 'BLOCKED' }));
  assert.equal(d.state, State.WAITING_HUMAN);
  assert.equal(d.active, true);
});

test('auto-merge disabled by policy: stays ready, merges manually', () => {
  const d = run(snap(), {}, { autoMergeMethod: 'OFF' });
  assert.equal(d.state, State.WAITING_HUMAN);
  assert.equal(d.action, null);
});

test('auto-merge disabled in repo settings: still squash and merges directly', () => {
  const d = run(snap({ repoAutoMergeAllowed: false }));
  assert.equal(d.state, State.MERGING);
  assert.deepEqual(d.action, { type: Action.MERGE_PR, mergeMethod: 'SQUASH', expectedHeadSha: SHA });
});

test('head moved while reviewDecision is still APPROVED (not stale): keeps moving forward', () => {
  const d = run(snap({ headSha: NEW, reviewDecision: 'APPROVED' }));
  assert.equal(d.state, State.MERGING);
  assert.equal(d.active, true);
  assert.deepEqual(d.action, { type: Action.MERGE_PR, mergeMethod: 'SQUASH', expectedHeadSha: NEW });
});

test('reviewDecision becomes REVIEW_REQUIRED (stale): stops tracking', () => {
  const d = run(snap({ headSha: NEW, reviewDecision: 'REVIEW_REQUIRED' }));
  assert.equal(d.state, State.STOPPED_APPROVAL_REVOKED);
  assert.equal(d.active, false);
});

test('authored PR not yet approved by anyone else: parks out of the loop, no action, never asks the author to review', () => {
  const d = run(snap({ isAuthoredByViewer: true, viewerApproval: null, viewerReview: null, reviewDecision: 'REVIEW_REQUIRED', mergeStateStatus: 'BEHIND' }));
  assert.equal(d.state, State.WAITING_REVIEW);
  assert.equal(d.code, 'WAITING_REVIEW');
  assert.equal(d.active, false);
  assert.equal(d.action, null);
});

test('authored PR with changes requested: parks out of the loop, no action', () => {
  const d = run(snap({ isAuthoredByViewer: true, viewerApproval: null, viewerReview: null, reviewDecision: 'CHANGES_REQUESTED' }));
  assert.equal(d.state, State.CHANGES_REQUESTED);
  assert.equal(d.active, false);
  assert.equal(d.action, null);
});

test('authored draft: parks out of the loop even if approved', () => {
  const d = run(snap({ isAuthoredByViewer: true, isDraft: true, viewerApproval: null, viewerReview: null, reviewDecision: 'APPROVED' }));
  assert.equal(d.state, State.WAITING_REVIEW);
  assert.equal(d.code, 'DRAFT');
  assert.equal(d.active, false);
});

test('authored PR that loses its approval while tracked: disarms auto-merge and parks', () => {
  const d = run(snap({ isAuthoredByViewer: true, viewerApproval: null, viewerReview: null, reviewDecision: 'CHANGES_REQUESTED', autoMergeEnabled: true }));
  assert.equal(d.state, State.CHANGES_REQUESTED);
  assert.equal(d.active, false);
  assert.deepEqual(d.action, { type: Action.DISABLE_AUTO_MERGE });
});

test('authored PR approved by maintainer and behind base: rebases', () => {
  const d = run(snap({ isAuthoredByViewer: true, viewerApproval: null, viewerReview: null, reviewDecision: 'APPROVED', mergeStateStatus: 'BEHIND' }));
  assert.equal(d.state, State.UPDATING_BRANCH);
  assert.equal(d.action.type, Action.UPDATE_BRANCH);
});

test('authored PR approved by maintainer and clean: squash and merges', () => {
  const d = run(snap({ isAuthoredByViewer: true, viewerApproval: null, viewerReview: null, reviewDecision: 'APPROVED', mergeStateStatus: 'CLEAN' }));
  assert.equal(d.state, State.MERGING);
  assert.deepEqual(d.action, { type: Action.MERGE_PR, mergeMethod: 'SQUASH', expectedHeadSha: SHA });
});
