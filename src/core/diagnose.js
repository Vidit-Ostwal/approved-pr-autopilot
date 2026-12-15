import { Action, State, isStopped } from './states.js';
import { short } from './util.js';

const READY_MERGE_STATES = new Set(['CLEAN', 'UNSTABLE', 'HAS_HOOKS']);

/**
 * Gate for PRs the viewer authored. Nothing runs until another reviewer approves (GitHub does not count an
 * author's own approval, so this is always someone else's review). Returns null when the gate is open, otherwise
 * the parked state to show. Used by discovery (to park or promote) and by diagnose().
 */
export function authoredGate(s) {
  if (s.isDraft) {
    return { state: State.WAITING_REVIEW, code: 'DRAFT', reason: 'Draft. Mark it ready for review to start the approval flow.' };
  }
  if (s.reviewDecision === 'CHANGES_REQUESTED') {
    return {
      state: State.CHANGES_REQUESTED,
      code: 'CHANGES_REQUESTED',
      reason: 'A reviewer requested changes. Push fixes; tracking starts again once it is approved.',
    };
  }
  if (s.reviewDecision !== 'APPROVED') {
    return { state: State.WAITING_REVIEW, code: 'WAITING_REVIEW', reason: 'Waiting for a reviewer to approve. Nothing to do yet.' };
  }
  return null;
}

/**
 * Pure decision function: (live PR snapshot, what we remembered, policy, now) -> one decision.
 * No I/O. Rules are evaluated top to bottom; the first match wins.
 *
 * Returns { state, code, reason, active, action, blocking, autoMergeArmed }
 *   - active: false means the PR leaves the polling set (STOPPED_* or terminal).
 *   - action: at most one mutation to perform this tick, pinned to expectedHeadSha.
 */
export function diagnose({ snapshot: s, record: r, policy: p, now }) {
  const blocking = [];
  const autoMergeOn = Boolean(s.autoMergeEnabled);

  const done = (state, code, reason, extra = {}) => ({
    state,
    code,
    reason,
    active: true,
    action: null,
    blocking,
    autoMergeArmed: autoMergeOn,
    ...extra,
  });

  // Stop tracking. If GitHub auto-merge is armed we disarm it first, so GitHub can never land
  // code that the maintainer no longer vouches for.
  const stop = (state, code, reason) =>
    done(state, code, reason, {
      active: false,
      action: autoMergeOn ? { type: Action.DISABLE_AUTO_MERGE } : null,
    });

  // 1. Terminal states.
  if (s.state === 'MERGED') return done(State.MERGED, 'MERGED', 'Merged.', { active: false, autoMergeArmed: false });
  if (s.state === 'CLOSED') return done(State.CLOSED, 'CLOSED', 'Closed without merging.', { active: false, autoMergeArmed: false });

  // 2. Approval integrity.
  if (s.isAuthoredByViewer) {
    // Own PRs leave the loop until another reviewer approves; discovery brings them back.
    const gate = authoredGate(s);
    if (gate) return stop(gate.state, gate.code, gate.reason);
  } else {
    // Reviewed PRs: the maintainer's approval must still stand and GitHub's review gate must not be stale/revoked.
    if (!s.viewerApproval) {
      const why =
        s.viewerReview?.state === 'CHANGES_REQUESTED'
          ? 'You requested changes after approving'
          : 'Your approval was dismissed or withdrawn';
      return stop(State.STOPPED_APPROVAL_REVOKED, 'APPROVAL_REVOKED', `${why}. Approve again to resume.`);
    }
    if (s.reviewDecision === 'CHANGES_REQUESTED' || s.reviewDecision === 'REVIEW_REQUIRED') {
      const why =
        s.reviewDecision === 'CHANGES_REQUESTED'
          ? 'Changes were requested on this PR'
          : 'Review gate is no longer approved (stale or needs review)';
      return stop(State.STOPPED_APPROVAL_REVOKED, 'APPROVAL_REVOKED', `${why}. Approve again to resume.`);
    }

    // 3. Commit pinning: if head moved, only keep tracking if GitHub's review gate is still APPROVED (e.g. rebase/merge from base).
    if (s.headSha !== r.approvedSha && s.reviewDecision !== 'APPROVED') {
      return stop(
        State.STOPPED_NEW_COMMITS,
        'HEAD_CHANGED',
        `Head moved after your approval (approved ${short(r.approvedSha)}, now ${short(s.headSha)}) and review is not approved. Review the new commits and approve again.`,
      );
    }
  }

  if (s.isDraft) return done(State.WAITING_HUMAN, 'DRAFT', 'Draft PR. Mark it ready for review to continue.');

  // 4. Conflicts need a human; any resolution pushes a new head, so re-approval is required anyway.
  if (s.mergeStateStatus === 'DIRTY') {
    return stop(
      State.STOPPED_CONFLICT,
      'MERGE_CONFLICT',
      s.isAuthoredByViewer
        ? 'Merge conflicts with base. Resolve them and push, then press Resume.'
        : 'Merge conflicts with base. Resolve them, then approve the new head.',
    );
  }

  // 5. Branch freshness FIRST: bring the PR up to date with base before approving workflows or running CI,
  // so we don't pay for two full CI runs (once on the stale commit, once after rebasing/merging).
  const runs = s.runs ?? { awaitingApprovalRunIds: [], failedRunIds: [] };
  const checks = s.checks.filter((c) => !isIgnored(c.name, p.ignoreChecksPattern));
  const failed = checks.filter((c) => c.outcome === 'FAILED');
  const pending = checks.filter((c) => c.outcome === 'PENDING');
  const failedNames = uniqueNames(failed);
  for (const name of failedNames) blocking.push(`failed: ${name}`);
  for (const name of uniqueNames(pending)) blocking.push(`pending: ${name}`);
  if (runs.awaitingApprovalRunIds.length) blocking.push(`awaiting workflow approval: ${runs.awaitingApprovalRunIds.length} run(s)`);

  if (s.mergeStateStatus === 'BEHIND') {
    if (!s.maintainerCanModify) {
      return stop(
        State.STOPPED_FORK_LOCKED,
        'FORK_LOCKED',
        s.isAuthoredByViewer
          ? 'Behind base and GitHub will not let us update this branch. Update it yourself, then press Resume.'
          : 'Behind base and the fork does not allow maintainer edits. Ask the author to update, or stop tracking.',
      );
    }
    if (p.updateBranchMethod === 'OFF') {
      return done(State.WAITING_HUMAN, 'BEHIND_BASE', 'Behind base and branch updates are off for this repo.');
    }
    const cooldownMs = p.updateCooldownMinutes * 60_000;
    const last = r.lastBranchUpdateAt ? Date.parse(r.lastBranchUpdateAt) : null;
    if (last !== null && now.getTime() - last < cooldownMs) {
      const mins = Math.ceil((cooldownMs - (now.getTime() - last)) / 60_000);
      return done(State.UPDATING_BRANCH, 'BRANCH_UPDATE_COOLDOWN', `Updated recently; next update allowed in ~${mins} min.`);
    }
    if (r.branchUpdateCount >= p.maxBranchUpdates) {
      return stop(
        State.STOPPED_UPDATE_LIMIT,
        'BRANCH_UPDATE_LIMIT',
        `Still behind after ${r.branchUpdateCount} updates. The base branch may be too busy; stopped.`,
      );
    }
    const method = p.updateBranchMethod;
    const label = method === 'REBASE_OR_MERGE' ? 'rebase (fallback to merge)' : method.toLowerCase();
    return done(State.UPDATING_BRANCH, 'BEHIND_BASE', `Updating branch via ${label}.`, {
      action: { type: Action.UPDATE_BRANCH, method, expectedHeadSha: s.headSha, baseSha: s.baseSha },
    });
  }

  // 6. Workflow runs waiting on maintainer approval (outside-contributor fork PRs).
  if (runs.awaitingApprovalRunIds.length > 0) {
    const n = runs.awaitingApprovalRunIds.length;
    if (!p.autoApproveWorkflows) {
      return done(State.WAITING_HUMAN, 'WORKFLOW_APPROVAL_REQUIRED', `${n} workflow run(s) need your approval (auto-approve is off).`);
    }
    return done(State.APPROVING_WORKFLOWS, 'WORKFLOW_APPROVAL_REQUIRED', `Approving ${n} workflow run(s) on the approved commit.`, {
      action: { type: Action.APPROVE_WORKFLOWS, runIds: runs.awaitingApprovalRunIds, expectedHeadSha: s.headSha },
    });
  }

  // 7. CI. Never decide on failures while other checks are still running.
  if (failed.length > 0 && pending.length > 0) {
    return done(State.WAITING_CI, 'CI_PENDING', `${failedNames.length} check(s) failed; waiting for ${pending.length} running check(s) before deciding.`);
  }
  if (failed.length > 0) {
    const names = summarizeNames(failedNames);
    const used = r.ciRerunSha === s.headSha ? r.ciRerunCount : 0;
    if (runs.failedRunIds.length > 0 && used < p.maxCiReruns) {
      return done(State.RERUNNING_CI, 'CI_FAILED_RERUN', `Re-running failed jobs (attempt ${used + 1} of ${p.maxCiReruns}): ${names}.`, {
        action: { type: Action.RERUN_FAILED_CHECKS, runIds: runs.failedRunIds, expectedHeadSha: s.headSha },
      });
    }
    const budget = used > 0 ? ' Re-run budget is used up.' : '';
    return stop(State.STOPPED_CI_FAILED, 'CI_FAILED', `Failing checks: ${names}.${budget} ${s.isAuthoredByViewer ? "Fix, push, then press Resume." : "Fix, push, and approve again."}`);
  }
  if (pending.length > 0) return done(State.WAITING_CI, 'CI_RUNNING', `${pending.length} check(s) still running.`);

  // 8. Mergeability and landing.
  if (s.mergeStateStatus === 'UNKNOWN') return done(State.WAITING_CI, 'MERGEABILITY_UNKNOWN', 'GitHub is still computing mergeability.');
  if (s.mergeStateStatus === 'BLOCKED') {
    return done(
      State.WAITING_HUMAN,
      'PROTECTION_BLOCKED',
      'Blocked by branch protection: a required review, code owner, or required check that has not reported.',
    );
  }
  if (autoMergeOn) return done(State.AUTO_MERGE_ARMED, 'AUTO_MERGE_ARMED', `Auto-merge armed (${s.autoMergeMethod}). GitHub merges once requirements are met.`);

  if (!READY_MERGE_STATES.has(s.mergeStateStatus)) {
    return done(State.WAITING_HUMAN, 'UNHANDLED_MERGE_STATE', `GitHub reports mergeStateStatus ${s.mergeStateStatus}. Needs a look.`);
  }
  if (p.autoMergeMethod === 'OFF') return done(State.WAITING_HUMAN, 'READY_MANUAL_MERGE', 'Ready to merge. Auto-merge is off for this repo.');
  const methodLabel = p.autoMergeMethod === 'SQUASH' ? 'squash and merge' : p.autoMergeMethod.toLowerCase();
  return done(State.MERGING, 'READY', `Checks green and up to date. Merging (${methodLabel}).`, {
    action: { type: Action.MERGE_PR, mergeMethod: p.autoMergeMethod, expectedHeadSha: s.headSha },
  });
}

function isIgnored(name, pattern) {
  return pattern ? new RegExp(pattern).test(name) : false;
}

/** Matrix jobs repeat the same name; collapse duplicates so reasons stay readable. */
function uniqueNames(checks) {
  return [...new Set(checks.map((c) => c.name))];
}

function summarizeNames(names, max = 3) {
  if (names.length <= max) return names.join(', ');
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
}
