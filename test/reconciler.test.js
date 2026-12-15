import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { DEFAULTS } from '../src/config.js';
import { Reconciler } from '../src/engine/reconciler.js';
import { Store } from '../src/storage/store.js';

const REPO = 'o/r';
const NODE = 'PR_node_1';
const BASE = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const quiet = { info() {}, warn() {}, error() {} };

/** In-memory stand-in for GitHubAdapter. Tests mutate `pr` to simulate GitHub state changes between ticks. */
class FakeGitHub {
  calls = [];
  candidates = [NODE];
  pr = null;
  runs = { awaitingApprovalRunIds: [], failedRunIds: [] };
  viewer = 'vidit';

  async viewerLogin() {
    return this.viewer;
  }
  async discoverCandidates() {
    return this.candidates;
  }
  async fetchSnapshots(ids) {
    const out = new Map();
    if (this.pr && ids.includes(this.pr.nodeId)) out.set(this.pr.nodeId, structuredClone(this.pr));
    return out;
  }
  async listRunsForSha() {
    return structuredClone(this.runs);
  }
  async getHeadSha() {
    return this.pr.headSha;
  }
  verifyResult = true;
  verifyCalls = [];
  async verifyOwnUpdate(args) {
    this.verifyCalls.push(args);
    return this.verifyResult;
  }
  async approveRun(repo, runId) {
    this.calls.push(['approveRun', runId]);
  }
  async rerunFailedRun(repo, runId) {
    this.calls.push(['rerunFailedRun', runId]);
  }
  async updateBranch(args) {
    this.calls.push(['updateBranch', args.method]);
  }
  async mergePullRequest(args) {
    this.calls.push(['mergePullRequest', args.mergeMethod]);
  }
  async enableAutoMerge(args) {
    this.calls.push(['enableAutoMerge', args.mergeMethod]);
  }
  async disableAutoMerge() {
    this.calls.push(['disableAutoMerge']);
  }
}

function basePr(overrides = {}) {
  return {
    nodeId: NODE,
    repo: REPO,
    number: 7,
    title: 'Add feature',
    url: 'https://github.com/o/r/pull/7',
    state: 'OPEN',
    isDraft: false,
    headSha: BASE,
    baseRef: 'main',
    baseSha: 'c'.repeat(40),
    isFork: true,
    maintainerCanModify: true,
    mergeStateStatus: 'CLEAN',
    autoMergeEnabled: false,
    autoMergeMethod: null,
    repoAutoMergeAllowed: true,
    viewerReview: { state: 'APPROVED', reviewId: 100, commitSha: BASE },
    viewerApproval: { state: 'APPROVED', reviewId: 100, commitSha: BASE },
    checks: [{ name: 'test', outcome: 'PASSED' }],
    runs: null,
    ...overrides,
  };
}

let gh;
let store;

function makeReconciler({ dryRun = false } = {}) {
  const config = {
    watch: [REPO],
    defaults: { ...DEFAULTS, dryRun },
    repos: {},
    source: 'test',
  };
  return new Reconciler({ config, adapter: gh, store, log: quiet, clock: () => new Date('2026-12-15T06:00:00Z') });
}

beforeEach(() => {
  gh = new FakeGitHub();
  store = new Store(':memory:');
});

test('dry-run: discovers an approved PR, plans approvals, and mutates nothing', async () => {
  gh.pr = basePr();
  gh.runs = { awaitingApprovalRunIds: [55], failedRunIds: [] };
  gh.pr.checks = [];
  const r = makeReconciler({ dryRun: true });

  const res = await r.reconcileOnce('test');

  assert.equal(res.discovered, 1);
  assert.equal(res.actions, 0);
  assert.deepEqual(gh.calls, []);
  const row = store.getByNodeId(NODE);
  assert.equal(row.state, 'APPROVING_WORKFLOWS');
  assert.equal(row.is_active, 1);
  assert.ok(store.listEvents(NODE).some((e) => e.event_type === 'ACTION_PLANNED'));
});

test('live: approves workflows, then waits for CI, then arms auto-merge once green', async () => {
  gh.pr = basePr();
  gh.runs = { awaitingApprovalRunIds: [55], failedRunIds: [] };
  gh.pr.checks = [];
  const r = makeReconciler();

  await r.reconcileOnce('test');
  assert.deepEqual(gh.calls, [['approveRun', 55]]);

  // GitHub now runs CI on the approved commit.
  gh.runs = { awaitingApprovalRunIds: [], failedRunIds: [] };
  gh.pr.checks = [{ name: 'test', outcome: 'PENDING' }];
  await r.reconcileOnce('test');
  assert.equal(store.getByNodeId(NODE).state, 'WAITING_CI');

  // CI green.
  gh.pr.checks = [{ name: 'test', outcome: 'PASSED' }];
  await r.reconcileOnce('test');
  assert.deepEqual(gh.calls.at(-1), ['mergePullRequest', 'SQUASH']);
  assert.equal(store.getByNodeId(NODE).state, 'MERGING');
});

test('a push after approval stops the PR, disarms auto-merge, and it is not re-added by polling', async () => {
  gh.pr = basePr({ autoMergeEnabled: true, autoMergeMethod: 'SQUASH' });
  const r = makeReconciler();
  await r.reconcileOnce('test');
  assert.equal(store.getByNodeId(NODE).is_active, 1);

  gh.pr.headSha = NEW; // contributor pushes
  await r.reconcileOnce('test');
  assert.deepEqual(gh.calls.at(-1), ['disableAutoMerge']);
  let row = store.getByNodeId(NODE);
  assert.equal(row.state, 'STOPPED_NEW_COMMITS');
  assert.equal(row.is_active, 0);
  assert.equal(row.tombstone_review_id, 100);

  // Next polls: same approval still on the PR. It must stay out of working memory.
  await r.reconcileOnce('test');
  await r.reconcileOnce('test');
  row = store.getByNodeId(NODE);
  assert.equal(row.is_active, 0);
  assert.equal(store.listActive().length, 0);
  assert.equal(store.listEvents(NODE).filter((e) => e.event_type === 'DISCOVERED').length, 1);
});

test('a new approval after a stop brings the PR back, pinned to the new commit', async () => {
  gh.pr = basePr();
  gh.pr.checks = [{ name: 'test', outcome: 'FAILED' }];
  gh.runs = { awaitingApprovalRunIds: [], failedRunIds: [] };
  const r = makeReconciler();
  await r.reconcileOnce('test');
  assert.equal(store.getByNodeId(NODE).state, 'STOPPED_CI_FAILED');
  assert.equal(store.getByNodeId(NODE).is_active, 0);

  // Author fixes and pushes; maintainer approves the new commit (new review id).
  gh.pr.headSha = NEW;
  gh.pr.checks = [{ name: 'test', outcome: 'PASSED' }];
  gh.pr.viewerApproval = { state: 'APPROVED', reviewId: 200, commitSha: NEW };
  gh.pr.viewerReview = gh.pr.viewerApproval;
  await r.reconcileOnce('test');

  const row = store.getByNodeId(NODE);
  assert.equal(row.is_active, 1);
  assert.equal(row.approved_sha, NEW);
  assert.equal(row.approved_review_id, 200);
  assert.equal(store.getByNodeId(NODE).state, 'MERGING');
});

test('a failed action keeps the PR active and retries on the next pass', async () => {
  gh.pr = basePr({ autoMergeEnabled: true, autoMergeMethod: 'SQUASH', headSha: NEW });
  const r = makeReconciler();
  gh.disableAutoMerge = async () => {
    throw new Error('GraphQL: transient');
  };
  await r.reconcileOnce('test');
  let row = store.getByNodeId(NODE);
  assert.equal(row.is_active, 1, 'must not deactivate while auto-merge may still be armed');
  assert.match(row.last_error, /transient/);

  gh.disableAutoMerge = async () => gh.calls.push(['disableAutoMerge']);
  await r.reconcileOnce('test');
  row = store.getByNodeId(NODE);
  assert.equal(row.is_active, 0);
  assert.equal(row.last_error, null);
});

test('a merged PR is evicted from working memory', async () => {
  gh.pr = basePr({ autoMergeEnabled: true, autoMergeMethod: 'SQUASH' });
  const r = makeReconciler();
  await r.reconcileOnce('test');
  assert.equal(store.listActive().length, 1);

  gh.pr.state = 'MERGED';
  await r.reconcileOnce('test');
  assert.equal(store.getByNodeId(NODE).state, 'MERGED');
  assert.equal(store.getByNodeId(NODE).is_active, 0);
  assert.equal(store.getByNodeId(NODE).tombstone_review_id, null, 'merged PRs are archived, not tombstoned');
  assert.equal(store.listActive().length, 0);
});

test('manual resume re-enters working memory and resets counters', async () => {
  gh.pr = basePr({ headSha: NEW });
  const r = makeReconciler();
  await r.reconcileOnce('test');
  assert.equal(store.getByNodeId(NODE).is_active, 0);

  store.resume(NODE);
  assert.equal(store.getByNodeId(NODE).is_active, 1);
  assert.equal(store.getByNodeId(NODE).branch_update_count, 0);
});

test('behind base: rebases, and keeps tracking when GitHub reviewDecision stays APPROVED', async () => {
  gh.pr = basePr({ mergeStateStatus: 'BEHIND', reviewDecision: 'APPROVED' });
  gh.updateBranch = async (args) => {
    gh.calls.push(['updateBranch', args.method]);
    gh.pr.headSha = NEW; // GitHub lands the rebase asynchronously; the head is NEW on the next pass
  };
  const r = makeReconciler();
  await r.reconcileOnce('test');

  assert.deepEqual(gh.calls, [['updateBranch', 'REBASE']]);
  let row = store.getByNodeId(NODE);
  assert.equal(row.is_active, 1);

  // Next pass: head moved, reviewDecision is still APPROVED (review is not stale) -> carries forward and merges.
  gh.pr.mergeStateStatus = 'CLEAN';
  await r.reconcileOnce('test');

  row = store.getByNodeId(NODE);
  assert.equal(row.approved_sha, NEW, 'carried forward to the rebased head');
  assert.ok(store.listEvents(NODE).some((e) => e.event_type === 'CARRIED_FORWARD'));
  assert.deepEqual(gh.calls.at(-1), ['mergePullRequest', 'SQUASH']);
});

test('behind base: merge fallback keeps tracking when reviewDecision stays APPROVED', async () => {
  gh.pr = basePr({ mergeStateStatus: 'BEHIND', reviewDecision: 'APPROVED' });
  gh.updateBranch = async (args) => {
    gh.calls.push(['updateBranch', args.method]);
    if (args.method === 'REBASE') throw new Error('Rebase not possible');
    gh.pr.headSha = NEW;
  };
  const r = makeReconciler();
  await r.reconcileOnce('test');
  assert.deepEqual(gh.calls, [['updateBranch', 'REBASE'], ['updateBranch', 'MERGE']]);

  gh.pr.mergeStateStatus = 'CLEAN';
  await r.reconcileOnce('test');
  assert.equal(store.getByNodeId(NODE).approved_sha, NEW);
  assert.equal(store.getByNodeId(NODE).is_active, 1);
  assert.deepEqual(gh.calls.at(-1), ['mergePullRequest', 'SQUASH']);
});

test('head moved and reviewDecision is not APPROVED (e.g. null / stale): stops', async () => {
  gh.pr = basePr({ mergeStateStatus: 'BEHIND', reviewDecision: 'APPROVED' });
  gh.updateBranch = async () => {
    gh.pr.headSha = NEW;
    gh.pr.reviewDecision = null;
  };
  const r = makeReconciler();
  await r.reconcileOnce('test');
  await r.reconcileOnce('test');

  const row = store.getByNodeId(NODE);
  assert.equal(row.state, 'STOPPED_NEW_COMMITS');
  assert.equal(row.is_active, 0);
  assert.equal(row.approved_sha, BASE, 'never re-pinned when review gate is not APPROVED');
});

test('approval is dismissed or reviewDecision becomes REVIEW_REQUIRED after update: stops', async () => {
  gh.pr = basePr({ mergeStateStatus: 'BEHIND', reviewDecision: 'APPROVED' });
  gh.updateBranch = async () => {
    gh.pr.headSha = NEW;
    gh.pr.reviewDecision = 'REVIEW_REQUIRED';
  };
  const r = makeReconciler();
  await r.reconcileOnce('test');
  await r.reconcileOnce('test');

  const row = store.getByNodeId(NODE);
  assert.equal(row.state, 'STOPPED_APPROVAL_REVOKED');
  assert.equal(row.is_active, 0);
});

test('discoverOnce skips already-active PRs and reconcileTracked reconciles without re-searching', async () => {
  gh.pr = basePr();
  let searchCalls = 0;
  gh.discoverCandidates = async () => {
    searchCalls++;
    return [NODE];
  };
  const r = makeReconciler();

  const d1 = await r.discoverOnce('discover');
  assert.equal(d1.discovered, 1);
  assert.equal(searchCalls, 1);

  // Already in working memory: discovery skips it instead of re-inserting or duplicating.
  const d2 = await r.discoverOnce('discover');
  assert.equal(d2.discovered, 0);
  assert.equal(store.listEvents(NODE).filter((e) => e.event_type === 'DISCOVERED').length, 1);

  // Working-memory loop reconciles active PRs without calling search.
  const rec = await r.reconcileTracked('reconcile');
  assert.equal(rec.reconciled, 1);
  assert.equal(searchCalls, 2);
  assert.deepEqual(gh.calls.at(-1), ['mergePullRequest', 'SQUASH']);
});

test('a failing PR does not block other PRs in the same pass', async () => {
  const other = basePr({ nodeId: 'PR_node_2', number: 8, title: 'other' });
  gh.candidates = [NODE, 'PR_node_2'];
  gh.pr = basePr();
  const originalFetch = gh.fetchSnapshots.bind(gh);
  gh.fetchSnapshots = async (ids) => {
    const m = await originalFetch(ids);
    m.set('PR_node_2', other);
    return m;
  };
  gh.getHeadSha = async (repo, number) => (number === 7 ? (() => { throw new Error('boom'); })() : other.headSha);
  gh.pr.checks = [];
  gh.runs = { awaitingApprovalRunIds: [9], failedRunIds: [] };
  const r = makeReconciler();

  const res = await r.reconcileOnce('test');
  assert.equal(res.discovered, 2);
  assert.equal(store.getByNodeId('PR_node_2').state, 'APPROVING_WORKFLOWS');
  assert.ok(res.errors >= 1);
});

test('own PR waiting for another reviewer is parked: never in the 1-min loop until it is approved', async () => {
  gh.candidates = [NODE];
  gh.pr = basePr({ isAuthoredByViewer: true, viewerApproval: null, viewerReview: null, reviewDecision: 'REVIEW_REQUIRED' });
  const r = makeReconciler();

  const d1 = await r.discoverOnce('discover');
  assert.equal(d1.discovered, 1);
  let row = store.getByNodeId(NODE);
  assert.equal(row.is_active, 0);
  assert.equal(row.state, 'WAITING_REVIEW');

  // The 1-min loop has nothing to do for a parked PR and never calls GitHub mutations.
  const rec = await r.reconcileTracked('reconcile');
  assert.equal(rec.skipped, 'empty');
  assert.deepEqual(gh.calls, []);

  // Another reviewer approves -> the next 5-min discovery pass brings it into the loop and it merges.
  gh.pr = basePr({ isAuthoredByViewer: true, viewerApproval: null, viewerReview: null, reviewDecision: 'APPROVED' });
  const d2 = await r.discoverOnce('discover');
  assert.equal(d2.reactivated, 1);
  row = store.getByNodeId(NODE);
  assert.equal(row.is_active, 1);

  await r.reconcileTracked('reconcile');
  assert.deepEqual(gh.calls.at(-1), ['mergePullRequest', 'SQUASH']);
});

test('own PR stopped for a conflict is not auto-reactivated by discovery; it waits for a manual Resume', async () => {
  gh.candidates = [NODE];
  gh.pr = basePr({ isAuthoredByViewer: true, viewerApproval: null, viewerReview: null, reviewDecision: 'APPROVED', mergeStateStatus: 'DIRTY' });
  const r = makeReconciler();
  await r.discoverOnce('discover');
  await r.reconcileTracked('reconcile');
  let row = store.getByNodeId(NODE);
  assert.equal(row.state, 'STOPPED_CONFLICT');
  assert.equal(row.is_active, 0);

  // Discovery sees it approved again, but it stays stopped until the author presses Resume.
  const d = await r.discoverOnce('discover');
  assert.equal(d.reactivated, 0);
  assert.equal(store.getByNodeId(NODE).is_active, 0);

  store.resume(NODE);
  assert.equal(store.getByNodeId(NODE).is_active, 1);
});
