import { Action } from '../core/states.js';
import { short } from '../core/util.js';

export function describeAction(a) {
  switch (a.type) {
    case Action.APPROVE_WORKFLOWS:
      return `approve ${a.runIds.length} workflow run(s) on ${short(a.expectedHeadSha)}`;
    case Action.RERUN_FAILED_CHECKS:
      return `re-run failed jobs in ${a.runIds.length} run(s) on ${short(a.expectedHeadSha)}`;
    case Action.UPDATE_BRANCH:
      return `update branch via ${a.method.toLowerCase()} (expected head ${short(a.expectedHeadSha)})`;
    case Action.MERGE_PR:
      return `${a.mergeMethod === 'SQUASH' ? 'squash and merge' : `merge (${a.mergeMethod.toLowerCase()})`} at ${short(a.expectedHeadSha)}`;
    case Action.ENABLE_AUTO_MERGE:
      return `enable auto-merge (${a.mergeMethod.toLowerCase()}) at ${short(a.expectedHeadSha)}`;
    case Action.DISABLE_AUTO_MERGE:
      return 'disable auto-merge';
    default:
      return a.type;
  }
}

/**
 * Executes one action. Every mutation re-checks the head SHA first, so a push that lands between diagnose and
 * execute can never cause us to approve or merge unreviewed code. Returns { ok, dryRun, detail, patch?, error? }.
 */
export async function executeAction({ action, pr, record, adapter, dryRun, now }) {
  const detail = describeAction(action);
  if (dryRun) return { ok: true, dryRun: true, detail: `[dry-run] would ${detail}` };

  try {
    if (action.type !== Action.DISABLE_AUTO_MERGE) {
      // Disabling auto-merge is always safe, so it skips the head check.
      const head = await adapter.getHeadSha(pr.repo, pr.number);
      if (head !== action.expectedHeadSha) {
        throw new Error(`head moved to ${short(head)} before the action ran; re-evaluating next tick`);
      }
    }

    let patch = null;
    switch (action.type) {
      case Action.APPROVE_WORKFLOWS:
        for (const runId of action.runIds) await adapter.approveRun(pr.repo, runId);
        break;

      case Action.RERUN_FAILED_CHECKS:
        for (const runId of action.runIds) await adapter.rerunFailedRun(pr.repo, runId);
        patch = {
          ci_rerun_count: record.ciRerunSha === action.expectedHeadSha ? record.ciRerunCount + 1 : 1,
          ci_rerun_sha: action.expectedHeadSha,
        };
        break;

      case Action.UPDATE_BRANCH: {
        // The mutation's returned head can still be the old commit (GitHub updates asynchronously), so we
        // never re-pin from it. We record what we did and verify the new head on the next pass.
        let usedMethod = action.method;
        if (action.method === 'REBASE_OR_MERGE') {
          try {
            await adapter.updateBranch({ prNodeId: pr.nodeId, expectedHeadSha: action.expectedHeadSha, method: 'REBASE' });
            usedMethod = 'REBASE';
          } catch {
            await adapter.updateBranch({ prNodeId: pr.nodeId, expectedHeadSha: action.expectedHeadSha, method: 'MERGE' });
            usedMethod = 'MERGE';
          }
        } else {
          await adapter.updateBranch({ prNodeId: pr.nodeId, expectedHeadSha: action.expectedHeadSha, method: action.method });
        }
        patch = {
          branch_update_count: record.branchUpdateCount + 1,
          last_branch_update_at: now.toISOString(),
        };
        return {
          ok: true,
          dryRun: false,
          detail: `updated branch via ${usedMethod.toLowerCase()}${action.method === 'REBASE_OR_MERGE' && usedMethod === 'MERGE' ? ' (rebase fallback)' : ''}`,
          patch,
        };
      }

      case Action.MERGE_PR:
        try {
          await adapter.mergePullRequest({
            prNodeId: pr.nodeId,
            expectedHeadSha: action.expectedHeadSha,
            mergeMethod: action.mergeMethod,
          });
        } catch (err) {
          // If the repo enforces a merge queue, direct merge is rejected; fall back to auto-merge when allowed.
          if (pr.repoAutoMergeAllowed && /merge queue/i.test(err.message)) {
            await adapter.enableAutoMerge({
              prNodeId: pr.nodeId,
              expectedHeadSha: action.expectedHeadSha,
              mergeMethod: action.mergeMethod,
            });
            return {
              ok: true,
              dryRun: false,
              detail: `enabled auto-merge (${action.mergeMethod.toLowerCase()}) for merge queue at ${short(action.expectedHeadSha)}`,
              patch: null,
            };
          }
          throw err;
        }
        break;

      case Action.ENABLE_AUTO_MERGE:
        await adapter.enableAutoMerge({
          prNodeId: pr.nodeId,
          expectedHeadSha: action.expectedHeadSha,
          mergeMethod: action.mergeMethod,
        });
        break;

      case Action.DISABLE_AUTO_MERGE:
        await adapter.disableAutoMerge(pr.nodeId);
        break;

      default:
        throw new Error(`unknown action type ${action.type}`);
    }
    return { ok: true, dryRun: false, detail, patch };
  } catch (err) {
    return { ok: false, dryRun: false, detail, error: err.message };
  }
}
