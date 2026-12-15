import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isStopped } from '../core/states.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tracked_prs (
  pr_node_id TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  title TEXT,
  url TEXT,
  is_authored INTEGER NOT NULL DEFAULT 0,
  approved_review_id INTEGER,
  approved_sha TEXT NOT NULL,
  approved_at TEXT NOT NULL,
  head_sha TEXT,
  state TEXT NOT NULL,
  reason_code TEXT,
  reason TEXT,
  blocking_json TEXT NOT NULL DEFAULT '[]',
  auto_merge_on INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  tombstone_review_id INTEGER,
  ci_rerun_count INTEGER NOT NULL DEFAULT 0,
  ci_rerun_sha TEXT,
  branch_update_count INTEGER NOT NULL DEFAULT 0,
  last_branch_update_at TEXT,
  pending_self_update INTEGER NOT NULL DEFAULT 0,
  pending_update TEXT,
  last_error TEXT,
  last_checked_at TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (repo, number)
);
CREATE INDEX IF NOT EXISTS idx_tracked_active ON tracked_prs (is_active);

CREATE TABLE IF NOT EXISTS action_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_node_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  message TEXT NOT NULL,
  payload_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_pr ON action_events (pr_node_id, id);

CREATE TABLE IF NOT EXISTS poll_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  discovered INTEGER NOT NULL DEFAULT 0,
  reconciled INTEGER NOT NULL DEFAULT 0,
  actions INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  error TEXT
);

CREATE TABLE IF NOT EXISTS control (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

/**
 * Working memory. Uses node:sqlite (built in, no native deps).
 * Stopped PRs keep their row with a tombstone_review_id, so polling never re-adds them until a new approval appears.
 */
export class Store {
  constructor(path) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
    this.#migrate();
  }

  /** Additive migrations for databases created before a column existed. */
  #migrate() {
    const cols = this.db.prepare('PRAGMA table_info(tracked_prs)').all().map((c) => c.name);
    if (!cols.includes('pending_update')) this.db.exec('ALTER TABLE tracked_prs ADD COLUMN pending_update TEXT');
    if (!cols.includes('is_authored')) this.db.exec('ALTER TABLE tracked_prs ADD COLUMN is_authored INTEGER NOT NULL DEFAULT 0');
  }


  close() {
    this.db.close();
  }

  #get(sql, ...params) {
    return this.db.prepare(sql).get(...params) ?? null;
  }
  #all(sql, ...params) {
    return this.db.prepare(sql).all(...params);
  }
  #run(sql, ...params) {
    return this.db.prepare(sql).run(...params);
  }

  getByNodeId(id) {
    return this.#get('SELECT * FROM tracked_prs WHERE pr_node_id = ?', id);
  }

  listActive() {
    return this.#all('SELECT * FROM tracked_prs WHERE is_active = 1 ORDER BY repo, number');
  }

  listAll(limit = 300) {
    return this.#all('SELECT * FROM tracked_prs ORDER BY updated_at DESC LIMIT ?', limit);
  }

  insertPinned(snap, iso) {
    const a = snap.viewerApproval;
    const isAuthored = snap.isAuthoredByViewer ? 1 : 0;
    const pinnedSha = a?.commitSha ?? snap.headSha;
    this.#run(
      `INSERT INTO tracked_prs
         (pr_node_id, repo, number, title, url, is_authored, approved_review_id, approved_sha, approved_at,
          head_sha, state, is_active, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'TRACKED', 1, ?)`,
      snap.nodeId,
      snap.repo,
      snap.number,
      snap.title,
      snap.url,
      isAuthored,
      a?.reviewId ?? null,
      pinnedSha,
      iso,
      snap.headSha,
      iso,
    );
    const msg = isAuthored
      ? `Authored PR discovered at ${snap.headSha.slice(0, 7)}. Now tracking.`
      : `Approved at ${pinnedSha.slice(0, 7)}. Now tracking.`;
    this.addEvent(snap.nodeId, 'DISCOVERED', msg, {
      reviewId: a?.reviewId ?? null,
      isAuthored: Boolean(isAuthored),
    });
  }

  /** An authored PR seen for the first time. Active only if it is already approved; otherwise parked. */
  insertAuthored(snap, iso, gate) {
    this.#run(
      `INSERT INTO tracked_prs
         (pr_node_id, repo, number, title, url, is_authored, approved_sha, approved_at, head_sha,
          state, reason_code, reason, is_active, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
      snap.nodeId,
      snap.repo,
      snap.number,
      snap.title,
      snap.url,
      snap.headSha,
      iso,
      snap.headSha,
      gate?.state ?? 'TRACKED',
      gate?.code ?? 'APPROVED',
      gate?.reason ?? 'Approved by a reviewer. Tracking to merge.',
      gate ? 0 : 1,
      iso,
    );
    this.addEvent(snap.nodeId, 'DISCOVERED', gate ? `Authored PR seen: ${gate.reason}` : `Authored PR already approved. Now tracking.`);
  }

  /** An authored PR that was parked just got approved: pin to its current head and put it back in the loop. */
  activateAuthored(snap, iso) {
    this.updateFields(snap.nodeId, {
      title: snap.title,
      url: snap.url,
      head_sha: snap.headSha,
      approved_sha: snap.headSha,
      approved_at: iso,
      is_active: true,
      state: 'TRACKED',
      reason_code: 'APPROVED',
      reason: 'Approved by a reviewer. Tracking to merge.',
      ci_rerun_count: 0,
      ci_rerun_sha: null,
      branch_update_count: 0,
      last_branch_update_at: null,
      pending_update: null,
      last_error: null,
    });
    this.addEvent(snap.nodeId, 'REACTIVATED', `Approved; tracking from ${snap.headSha.slice(0, 7)}.`);
  }

  /** Refresh a parked authored PR. Logs only when its parked state actually changes. */
  setWaiting(snap, iso, gate, previousState) {
    this.updateFields(snap.nodeId, {
      title: snap.title,
      url: snap.url,
      head_sha: snap.headSha,
      is_active: false,
      state: gate.state,
      reason_code: gate.code,
      reason: gate.reason,
      blocking_json: '[]',
      last_checked_at: iso,
    });
    if (previousState !== gate.state) this.addEvent(snap.nodeId, 'PARKED', gate.reason, { code: gate.code });
  }

  /** A new approval (new review id) after a stop: pin to the newly approved commit and start over. */
  reactivate(snap, iso) {
    const a = snap.viewerApproval;
    this.updateFields(snap.nodeId, {
      is_active: true,
      tombstone_review_id: null,
      approved_review_id: a.reviewId,
      approved_sha: a.commitSha,
      approved_at: iso,
      state: 'TRACKED',
      reason_code: 'REACTIVATED',
      reason: 'New approval received; tracking again.',
      ci_rerun_count: 0,
      ci_rerun_sha: null,
      branch_update_count: 0,
      last_branch_update_at: null,
      pending_update: null,
      last_error: null,
    });
    this.addEvent(snap.nodeId, 'REACTIVATED', `New approval at ${a.commitSha.slice(0, 7)}. Tracking again.`, { reviewId: a.reviewId });
  }

  repin(nodeId, sha) {
    this.updateFields(nodeId, { approved_sha: sha, pending_update: null });
  }

  clearPendingUpdate(nodeId) {
    this.updateFields(nodeId, { pending_update: null });
  }

  /** Persist a decision. Stopped PRs get tombstoned on the approval they were stopped under. */
  applyDecision(row, snap, decision, iso, lastError = null) {
    const tombstone = !decision.active && isStopped(decision.state) ? row.approved_review_id : null;
    this.updateFields(row.pr_node_id, {
      title: snap.title,
      url: snap.url,
      head_sha: snap.headSha,
      state: decision.state,
      reason_code: decision.code,
      reason: decision.reason,
      blocking_json: JSON.stringify(decision.blocking),
      auto_merge_on: snap.autoMergeEnabled,
      is_active: decision.active,
      tombstone_review_id: tombstone,
      last_error: lastError,
      last_checked_at: iso,
    });
  }

  setError(nodeId, message, iso) {
    this.updateFields(nodeId, { last_error: message, last_checked_at: iso });
  }

  /** Manual resume after a stop. Counters reset; the PR is re-diagnosed on the next tick. */
  resume(nodeId) {
    const row = this.getByNodeId(nodeId);
    if (!row) throw new Error('PR is not tracked');
    if (row.state === 'MERGED' || row.state === 'CLOSED') throw new Error(`PR is ${row.state.toLowerCase()}; cannot resume`);
    this.updateFields(nodeId, {
      is_active: true,
      tombstone_review_id: null,
      state: 'TRACKED',
      reason_code: 'RESUMED',
      reason: 'Resumed manually; re-evaluating.',
      ci_rerun_count: 0,
      ci_rerun_sha: null,
      branch_update_count: 0,
      last_branch_update_at: null,
      pending_update: null,
      last_error: null,
    });
    this.addEvent(nodeId, 'RESUMED', 'Resumed by you. Counters reset.');
  }

  stopManually(nodeId) {
    const row = this.getByNodeId(nodeId);
    if (!row) throw new Error('PR is not tracked');
    this.updateFields(nodeId, {
      is_active: false,
      tombstone_review_id: row.approved_review_id,
      state: 'STOPPED_MANUAL',
      reason_code: 'MANUAL',
      reason: 'Stopped by you. Approve again to resume automatically.',
    });
    this.addEvent(nodeId, 'STOPPED', 'Stopped by you.');
  }

  /** Generic column update. Converts booleans to 0/1 and undefined to NULL. */
  updateFields(nodeId, fields) {
    const keys = Object.keys(fields);
    const values = keys.map((k) => {
      const v = fields[k];
      if (typeof v === 'boolean') return v ? 1 : 0;
      return v ?? null;
    });
    this.#run(
      `UPDATE tracked_prs SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE pr_node_id = ?`,
      ...values,
      new Date().toISOString(),
      nodeId,
    );
  }

  addEvent(nodeId, type, message, payload = null) {
    this.#run(
      'INSERT INTO action_events (pr_node_id, event_type, message, payload_json, created_at) VALUES (?, ?, ?, ?, ?)',
      nodeId,
      type,
      message,
      payload ? JSON.stringify(payload) : null,
      new Date().toISOString(),
    );
  }

  listEvents(nodeId, limit = 200) {
    return this.#all('SELECT * FROM action_events WHERE pr_node_id = ? ORDER BY id DESC LIMIT ?', nodeId, limit);
  }

  listActionEvents(limit = 200) {
    return this.#all(
      `SELECT e.id, e.pr_node_id, e.event_type, e.message, e.payload_json, e.created_at,
              p.repo, p.number, p.title, p.url
       FROM action_events e
       JOIN tracked_prs p ON p.pr_node_id = e.pr_node_id
       WHERE e.event_type IN ('ACTION_DONE', 'ACTION_PLANNED', 'ACTION_FAILED')
       ORDER BY e.id DESC
       LIMIT ?`,
      limit,
    );
  }

  startPollRun(trigger, now) {
    const res = this.#run('INSERT INTO poll_runs (trigger, started_at) VALUES (?, ?)', trigger, now.toISOString());
    return Number(res.lastInsertRowid);
  }

  finishPollRun(id, now, stats, error) {
    this.#run(
      'UPDATE poll_runs SET finished_at = ?, discovered = ?, reconciled = ?, actions = ?, errors = ?, error = ? WHERE id = ?',
      now.toISOString(),
      stats.discovered + stats.reactivated,
      stats.reconciled,
      stats.actions,
      stats.errors,
      error,
      id,
    );
  }

  lastPollRun() {
    return this.#get('SELECT * FROM poll_runs ORDER BY id DESC LIMIT 1');
  }

  getControl(key) {
    return this.#get('SELECT value FROM control WHERE key = ?', key)?.value ?? null;
  }

  setControl(key, value) {
    this.#run('INSERT INTO control (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  }
}
