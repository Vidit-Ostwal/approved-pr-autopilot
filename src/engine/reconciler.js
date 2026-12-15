import { EventEmitter } from 'node:events';
import { policyFor } from '../config.js';
import { authoredGate, diagnose } from '../core/diagnose.js';
import { isStopped } from '../core/states.js';
import { short } from '../core/util.js';
import { executeAction } from './executor.js';

const NO_RUNS = Object.freeze({ awaitingApprovalRunIds: [], failedRunIds: [] });
// How long after our own update we keep waiting for GitHub to land the new head before giving up on it.
const PENDING_UPDATE_WINDOW_MS = 30 * 60_000;

/**
 * One reconciliation pass, run every few minutes:
 *   1. discover: approved PRs we have not seen yet, plus stopped PRs that got a new approval
 *   2. snapshot: one batched GraphQL call for all candidates and active PRs
 *   3. reconcile: diagnose each active PR, execute at most one action, persist the result
 * A mutex prevents overlapping passes. Per-PR failures are isolated so one bad PR never blocks the others.
 */
export class Reconciler extends EventEmitter {
  constructor({ config, adapter, store, log = console, clock = () => new Date() }) {
    super();
    this.config = config;
    this.adapter = adapter;
    this.store = store;
    this.log = log;
    this.clock = clock;
    this.running = false;
    this.last = null;
  }

  nudge(trigger = 'manual') {
    return this.reconcileOnce(trigger);
  }

  /**
   * Discovery pass (default every 5 min): finds newly approved PRs (or stopped PRs with a new approval)
   * and adds them to working memory. Already-active PRs are skipped so we never start duplicate tracking.
   */
  async discoverOnce(trigger = 'discover') {
    if (this.running) return { skipped: 'already-running' };
    if (this.store.getControl('paused') === '1') return { skipped: 'paused' };

    this.running = true;
    const started = this.clock();
    const runId = this.store.startPollRun(trigger, started);
    const stats = { discovered: 0, reactivated: 0, reconciled: 0, actions: 0, errors: 0 };
    let fatal = null;
    try {
      const now = this.clock();
      const candidates = await this.adapter.discoverCandidates(this.config.watch);
      const activeSet = new Set(this.store.listActive().map((r) => r.pr_node_id));
      const newIds = candidates.filter((id) => !activeSet.has(id));
      if (newIds.length) {
        const snaps = await this.adapter.fetchSnapshots(newIds);
        this.#discover(newIds, snaps, now, stats);
      }
    } catch (err) {
      fatal = err;
      this.log.error?.(`discovery failed: ${err.message}`);
    } finally {
      this.store.finishPollRun(runId, this.clock(), stats, fatal?.message ?? null);
      this.running = false;
      this.last = { ...stats, error: fatal?.message ?? null, startedAt: started.toISOString() };
      this.emit('tick', this.last);
    }
    return this.last;
  }

  /**
   * Working-memory loop (default every 1 min): reconciles only PRs currently in working memory.
   * No GitHub search call; no-ops if working memory is empty.
   */
  async reconcileTracked(trigger = 'reconcile') {
    if (this.running) return { skipped: 'already-running' };
    if (this.store.getControl('paused') === '1') return { skipped: 'paused' };

    const active = this.store.listActive();
    if (!active.length) return { skipped: 'empty' };

    this.running = true;
    const started = this.clock();
    const runId = this.store.startPollRun(trigger, started);
    const stats = { discovered: 0, reactivated: 0, reconciled: 0, actions: 0, errors: 0 };
    let fatal = null;
    try {
      const now = this.clock();
      const viewer = await this.adapter.viewerLogin();
      const snaps = await this.adapter.fetchSnapshots(active.map((r) => r.pr_node_id));
      await this.#reconcileActive(snaps, viewer, now, stats);
    } catch (err) {
      fatal = err;
      this.log.error?.(`reconcile failed: ${err.message}`);
    } finally {
      this.store.finishPollRun(runId, this.clock(), stats, fatal?.message ?? null);
      this.running = false;
      this.last = { ...stats, error: fatal?.message ?? null, startedAt: started.toISOString() };
      this.emit('tick', this.last);
    }
    return this.last;
  }

  async reconcileOnce(trigger = 'schedule') {
    if (this.running) return { skipped: 'already-running' };
    if (this.store.getControl('paused') === '1') return { skipped: 'paused' };

    this.running = true;
    const started = this.clock();
    const runId = this.store.startPollRun(trigger, started);
    const stats = { discovered: 0, reactivated: 0, reconciled: 0, actions: 0, errors: 0 };
    let fatal = null;
    try {
      const now = this.clock();
      const viewer = await this.adapter.viewerLogin();
      const candidates = await this.adapter.discoverCandidates(this.config.watch);
      const activeIds = this.store.listActive().map((r) => r.pr_node_id);
      const ids = [...new Set([...candidates, ...activeIds])];
      const snaps = ids.length ? await this.adapter.fetchSnapshots(ids) : new Map();

      this.#discover(candidates, snaps, now, stats);
      await this.#reconcileActive(snaps, viewer, now, stats);
    } catch (err) {
      fatal = err;
      this.log.error?.(`poll failed: ${err.message}`);
    } finally {
      this.store.finishPollRun(runId, this.clock(), stats, fatal?.message ?? null);
      this.running = false;
      this.last = { ...stats, error: fatal?.message ?? null, startedAt: started.toISOString() };
      this.emit('tick', this.last);
    }
    return this.last;
  }

  #discover(candidates, snaps, now, stats) {
    const iso = now.toISOString();
    for (const nodeId of candidates) {
      const snap = snaps.get(nodeId);
      if (!snap || snap.state !== 'OPEN') continue;

      const row = this.store.getByNodeId(nodeId);
      if (snap.isAuthoredByViewer) {
        // Own PRs: always visible. Only an approved one enters the 1-min loop; the rest stay parked.
        const gate = authoredGate(snap);
        if (!row) {
          this.store.insertAuthored(snap, iso, gate);
          stats.discovered++;
        } else if (!row.is_active) {
          if (gate) {
            this.store.setWaiting(snap, iso, gate, row.state);
          } else if (!isStopped(row.state)) {
            // Approved while parked: back into the loop. A STOPPED_* own PR waits for a manual Resume instead,
            // so a PR failing for a reason only the author can fix is not retried every 5 minutes.
            this.store.activateAuthored(snap, iso);
            stats.reactivated++;
          }
        }
        continue;
      }

      if (!snap.viewerApproval?.commitSha) continue;
      if (!row) {
        this.store.insertPinned(snap, iso);
        stats.discovered++;
      } else if (
        !row.is_active &&
        row.tombstone_review_id !== null &&
        snap.viewerApproval.reviewId !== row.tombstone_review_id
      ) {
        // Only a *new* approval (different review id) can bring a stopped PR back. Polling alone never does.
        this.store.reactivate(snap, iso);
        stats.reactivated++;
      }
      // Stopped under the same approval, or already merged/closed: stays out of working memory.
    }
  }

  async #reconcileActive(snaps, viewer, now, stats) {
    for (const listed of this.store.listActive()) {
      try {
        await this.#reconcileOne(listed, snaps.get(listed.pr_node_id), viewer, now, stats);
      } catch (err) {
        stats.errors++;
        this.store.setError(listed.pr_node_id, err.message, now.toISOString());
        this.log.warn?.(`${listed.repo}#${listed.number}: ${err.message}`);
      }
    }
  }

  async #reconcileOne(listed, snap, viewer, now, stats) {
    const iso = now.toISOString();
    const id = listed.pr_node_id;
    const label = `${listed.repo}#${listed.number}`;

    if (!snap) {
      stats.errors++;
      this.store.setError(id, 'PR not returned by GitHub (deleted or inaccessible).', iso);
      return;
    }

    let row = listed;

    // If the head moved:
    //   - Authored PRs: always keep pin synced to the author's latest head (reviewDecision gates actions).
    //   - Reviewed PRs: carry forward only if GitHub's review gate is still APPROVED (review is not stale).
    if (snap.state === 'OPEN' && snap.headSha !== row.approved_sha) {
      if (snap.isAuthoredByViewer) {
        this.store.repin(id, snap.headSha);
        row = this.store.getByNodeId(id);
      } else if (snap.viewerApproval && snap.reviewDecision === 'APPROVED') {
        this.store.repin(id, snap.headSha);
        this.store.addEvent(
          id,
          'CARRIED_FORWARD',
          `Head moved (${short(row.approved_sha)} -> ${short(snap.headSha)}) and review is still APPROVED. Continuing.`,
        );
        row = this.store.getByNodeId(id);
      }
    }
    const runs = snap.state === 'OPEN' ? await this.adapter.listRunsForSha(row.repo, snap.headSha) : NO_RUNS;
    const policy = policyFor(this.config, row.repo);
    const record = toRecord(row);
    const decision = diagnose({ snapshot: { ...snap, runs }, record, policy, now });
    stats.reconciled++;

    let failure = null;
    if (decision.action) {
      const res = await executeAction({
        action: decision.action,
        pr: { nodeId: id, repo: row.repo, number: row.number, repoAutoMergeAllowed: snap.repoAutoMergeAllowed },
        record,
        adapter: this.adapter,
        dryRun: policy.dryRun,
        now,
      });
      if (!res.ok) {
        failure = res.error;
        stats.errors++;
        this.store.addEvent(id, 'ACTION_FAILED', `${res.detail} failed: ${res.error}`, { action: decision.action.type });
        this.log.warn?.(`${label}: ${res.detail} failed: ${res.error}`);
      } else if (res.dryRun) {
        this.store.addEvent(id, 'ACTION_PLANNED', res.detail, { action: decision.action.type });
      } else {
        stats.actions++;
        this.store.addEvent(id, 'ACTION_DONE', res.detail, { action: decision.action.type });
        if (res.patch) this.store.updateFields(id, res.patch);
        this.log.info?.(`${label}: ${res.detail}`);
      }
    }

    // A failed action keeps the PR active so the same decision is retried next tick. That matters most for
    // disabling auto-merge: a stopped PR must never stay armed.
    const applied = failure ? { ...decision, active: true } : decision;
    this.store.applyDecision(row, snap, applied, iso, failure);

    if (row.state !== applied.state || row.reason !== applied.reason) {
      this.store.addEvent(id, 'TRANSITION', `${applied.state}: ${applied.reason}`, { code: applied.code });
    }
  }
}

function toRecord(row) {
  return {
    approvedSha: row.approved_sha,
    approvedReviewId: row.approved_review_id,
    ciRerunCount: row.ci_rerun_count,
    ciRerunSha: row.ci_rerun_sha,
    branchUpdateCount: row.branch_update_count,
    lastBranchUpdateAt: row.last_branch_update_at,
  };
}
