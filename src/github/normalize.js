/** Pure transforms from raw GitHub payloads into the snapshot shape that diagnose() consumes. */

const DECISIVE_REVIEW_STATES = new Set(['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']);

export function normalizePullRequest(node, viewer) {
  let viewerReview = null;
  for (const review of node.reviews?.nodes ?? []) {
    if (!review || review.author?.login !== viewer) continue;
    if (!DECISIVE_REVIEW_STATES.has(review.state)) continue; // COMMENTED does not change approval status
    viewerReview = { state: review.state, reviewId: review.databaseId, commitSha: review.commit?.oid ?? null };
  }
  // Reviews are chronological, so the last decisive one wins. Approval only counts if it is still the latest.
  const viewerApproval = viewerReview?.state === 'APPROVED' ? viewerReview : null;

  const contexts = node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? [];

  return {
    nodeId: node.id,
    repo: node.repository.nameWithOwner,
    number: node.number,
    title: node.title,
    url: node.url,
    author: node.author?.login ?? null,
    isAuthoredByViewer: Boolean(node.author?.login && node.author.login === viewer),
    state: node.state, // OPEN | CLOSED | MERGED
    isDraft: node.isDraft,
    headSha: node.headRefOid,
    baseRef: node.baseRefName,
    baseSha: node.baseRefOid,
    isFork: node.isCrossRepository,
    maintainerCanModify: node.maintainerCanModify,
    mergeStateStatus: node.mergeStateStatus, // CLEAN | UNSTABLE | BLOCKED | BEHIND | DIRTY | DRAFT | HAS_HOOKS | UNKNOWN
    reviewDecision: node.reviewDecision ?? null, // APPROVED | CHANGES_REQUESTED | REVIEW_REQUIRED | null
    autoMergeEnabled: Boolean(node.autoMergeRequest),
    autoMergeMethod: node.autoMergeRequest?.mergeMethod ?? null,
    repoAutoMergeAllowed: Boolean(node.repository.autoMergeAllowed),
    viewerReview,
    viewerApproval,
    checks: normalizeChecks(contexts),
    runs: null, // filled in by the adapter from the REST runs API
  };
}

export function normalizeChecks(contexts) {
  return contexts.filter(Boolean).map((c) => {
    if (c.__typename === 'CheckRun') {
      let outcome;
      if (c.status !== 'COMPLETED') outcome = 'PENDING';
      else if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.conclusion)) outcome = 'PASSED';
      else if (c.conclusion === 'ACTION_REQUIRED') outcome = 'PENDING';
      else outcome = 'FAILED'; // FAILURE, TIMED_OUT, CANCELLED, STARTUP_FAILURE, STALE, ...
      return { name: c.name, outcome, source: 'check-run' };
    }
    // Legacy commit status
    let outcome;
    if (c.state === 'SUCCESS') outcome = 'PASSED';
    else if (c.state === 'PENDING' || c.state === 'EXPECTED') outcome = 'PENDING';
    else outcome = 'FAILED';
    return { name: c.context, outcome, source: 'status' };
  });
}

/** Actions workflow runs: which need maintainer approval, and which failed and can be re-run. */
export function normalizeRuns(workflowRuns = []) {
  const awaitingApprovalRunIds = [];
  const failedRunIds = [];
  for (const run of workflowRuns) {
    if (run.conclusion === 'action_required' || run.status === 'action_required') {
      awaitingApprovalRunIds.push(run.id);
    } else if (run.status === 'completed' && (run.conclusion === 'failure' || run.conclusion === 'timed_out')) {
      failedRunIds.push(run.id);
    }
  }
  return { awaitingApprovalRunIds, failedRunIds };
}
