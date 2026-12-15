import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { policyFor } from '../config.js';
import { isStopped } from '../core/states.js';

/**
 * Local-only control plane: JSON API, a live SSE stream, and the dashboard.
 * Mutating routes require the X-Shepherd header. Browsers cannot send it cross-origin without a CORS preflight,
 * which we never allow, so a random web page cannot poke the daemon.
 */
export function createHttpServer({ reconciler, store, config, scheduler }) {
  const html = readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');
  const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const clients = new Set();

  const toView = (r) => ({
    nodeId: r.pr_node_id,
    repo: r.repo,
    number: r.number,
    title: r.title,
    url: r.url,
    isAuthored: Boolean(r.is_authored),
    state: r.state,
    active: Boolean(r.is_active),
    reasonCode: r.reason_code,
    reason: r.reason,
    blocking: JSON.parse(r.blocking_json || '[]'),
    autoMergeOn: Boolean(r.auto_merge_on),
    dryRun: policyFor(config, r.repo).dryRun,
    approvedSha: r.approved_sha,
    headSha: r.head_sha,
    shaMatches: r.approved_sha === r.head_sha,
    ciRerunCount: r.ci_rerun_count,
    branchUpdateCount: r.branch_update_count,
    lastError: r.last_error,
    lastCheckedAt: r.last_checked_at,
    approvedAt: r.approved_at,
    updatedAt: r.updated_at,
    canResume: !r.is_active && (r.tombstone_review_id !== null || (Boolean(r.is_authored) && isStopped(r.state))),
  });

  const snapshotState = () => ({
    version,
    paused: store.getControl('paused') === '1',
    running: reconciler.running,
    watch: config.watch,
    intervalMinutes: config.intervalMinutes,
    reconcileIntervalMinutes: config.reconcileIntervalMinutes,
    nextPollAt: scheduler?.nextAt ? new Date(scheduler.nextAt).toISOString() : null,
    lastPoll: store.lastPollRun(),
    prs: store.listAll(300).map(toView),
    actions: store.listActionEvents(200).map((e) => ({
      id: e.id,
      nodeId: e.pr_node_id,
      repo: e.repo,
      number: e.number,
      title: e.title,
      url: e.url,
      eventType: e.event_type,
      action: JSON.parse(e.payload_json || '{}').action ?? null,
      message: e.message,
      createdAt: e.created_at,
    })),
  });

  const broadcast = () => {
    const payload = `event: state\ndata: ${JSON.stringify(snapshotState())}\n\n`;
    for (const res of clients) res.write(payload);
  };
  reconciler.on('tick', broadcast);

  const send = (res, status, body, type = 'application/json; charset=utf-8') => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
  };

  const requireCsrf = (req) => {
    if (req.headers['x-shepherd'] !== '1') throw httpError(403, 'missing X-Shepherd header');
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const path = url.pathname;

      if (req.method === 'GET' && path === '/') return send(res, 200, html, 'text/html; charset=utf-8');
      if (req.method === 'GET' && path === '/api/state') return send(res, 200, snapshotState());

      if (req.method === 'GET' && path === '/api/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(`event: state\ndata: ${JSON.stringify(snapshotState())}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }

      const prRoute = path.match(/^\/api\/prs\/([^/]+)\/(events|resume|stop)$/);
      if (prRoute) {
        const nodeId = decodeURIComponent(prRoute[1]);
        const action = prRoute[2];
        if (req.method === 'GET' && action === 'events') return send(res, 200, store.listEvents(nodeId));
        if (req.method === 'POST') {
          requireCsrf(req);
          if (action === 'resume') store.resume(nodeId);
          if (action === 'stop') store.stopManually(nodeId);
          broadcast();
          return send(res, 200, { ok: true });
        }
      }

      if (req.method === 'POST') {
        requireCsrf(req);
        if (path === '/api/poll') {
          reconciler.nudge('manual'); // fire and forget; progress arrives over the stream
          return send(res, 202, { accepted: true });
        }
        if (path === '/api/pause') {
          store.setControl('paused', '1');
          broadcast();
          return send(res, 200, { paused: true });
        }
        if (path === '/api/resume-polling') {
          store.setControl('paused', '0');
          broadcast();
          return send(res, 200, { paused: false });
        }
      }

      return send(res, 404, { error: 'not found' });
    } catch (err) {
      const status = err.statusCode ?? 500;
      return send(res, status, { error: err.message });
    }
  });

  return { server, broadcast };
}

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}
