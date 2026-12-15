#!/usr/bin/env node
import { loadConfig } from './config.js';
import { GitHubAdapter } from './github/adapter.js';
import { Reconciler } from './engine/reconciler.js';
import { startScheduler } from './engine/scheduler.js';
import { createHttpServer } from './server/http.js';
import { Store } from './storage/store.js';

const log = {
  info: (...a) => console.log(new Date().toISOString(), ...a),
  warn: (...a) => console.warn(new Date().toISOString(), 'WARN', ...a),
  error: (...a) => console.error(new Date().toISOString(), 'ERROR', ...a),
};

const command = process.argv[2] ?? 'serve';
const config = loadConfig();
const store = new Store(config.dbPath);
const adapter = new GitHubAdapter();
const reconciler = new Reconciler({ config, adapter, store, log });

async function serve() {
  const scheduler = startScheduler({
    reconciler,
    discoverIntervalMs: config.intervalMinutes * 60_000,
    reconcileIntervalMs: config.reconcileIntervalMinutes * 60_000,
    log,
  });
  const { server } = createHttpServer({ reconciler, store, config, scheduler });
  const host = process.env.HOST ?? '127.0.0.1';
  server.listen(config.port, host, () => {
    log.info(
      `PR Shepherd on http://${host}:${config.port} | watching ${config.watch.join(', ')} | discover every ${config.intervalMinutes} min, track every ${config.reconcileIntervalMinutes} min | config: ${config.source}`,
    );
  });
  const shutdown = () => {
    log.info('shutting down');
    scheduler.stop();
    server.close();
    store.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function poll() {
  const result = await reconciler.reconcileOnce('cli');
  console.log(JSON.stringify(result, null, 2));
  store.close();
}

function status() {
  const rows = store.listAll(100);
  if (!rows.length) console.log('No tracked PRs yet.');
  for (const r of rows) {
    const flag = r.is_active ? 'active ' : 'stopped';
    console.log(`${flag}  ${r.repo}#${r.number}  ${r.state.padEnd(24)} ${r.reason ?? ''}`);
  }
  store.close();
}

const commands = { serve, poll, status };
if (!commands[command]) {
  console.log('usage: node src/cli.js [serve|poll|status]');
  process.exit(1);
}
await commands[command]();
