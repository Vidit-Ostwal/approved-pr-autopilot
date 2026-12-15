import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Per-repo policy defaults. Every repo can override any of these under `repos`. */
export const DEFAULTS = Object.freeze({
  dryRun: false,
  autoApproveWorkflows: true,
  updateBranchMethod: 'REBASE_OR_MERGE', // REBASE_OR_MERGE | REBASE | MERGE | OFF
  updateCooldownMinutes: 10,
  maxBranchUpdates: 3,
  maxCiReruns: 2,
  autoMergeMethod: 'SQUASH', // SQUASH | MERGE | REBASE | OFF
  ignoreChecksPattern: null, // regex; matching check names never block
});

const UPDATE_METHODS = ['REBASE_OR_MERGE', 'MERGE', 'REBASE', 'OFF'];
const AUTO_MERGE_METHODS = ['SQUASH', 'MERGE', 'REBASE', 'OFF'];
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;

export function loadConfig(path = process.env.PR_SHEPHERD_CONFIG ?? resolve(ROOT, 'config/pr-shepherd.json')) {
  const file = existsSync(path) ? path : resolve(ROOT, 'config/pr-shepherd.example.json');
  const raw = JSON.parse(readFileSync(file, 'utf8'));

  const config = {
    source: file,
    watch: raw.watch ?? [],
    intervalMinutes: raw.intervalMinutes ?? 60,
    reconcileIntervalMinutes: raw.reconcileIntervalMinutes ?? 1,
    port: raw.port ?? 4777,
    dbPath: resolve(ROOT, raw.dbPath ?? 'data/pr-shepherd.sqlite'),
    defaults: { ...DEFAULTS, ...(raw.defaults ?? {}) },
    repos: raw.repos ?? {},
  };

  if (!config.watch.length) throw new Error('config.watch must list at least one owner/repo');
  for (const repo of config.watch) {
    if (!REPO_RE.test(repo)) throw new Error(`invalid repo in watch: ${repo}`);
  }
  for (const [repo, overrides] of Object.entries(config.repos)) {
    validatePolicy({ ...config.defaults, ...overrides }, repo);
  }
  validatePolicy(config.defaults, 'defaults');
  return config;
}

function validatePolicy(p, where) {
  if (!UPDATE_METHODS.includes(p.updateBranchMethod)) throw new Error(`${where}: updateBranchMethod must be ${UPDATE_METHODS.join('|')}`);
  if (!AUTO_MERGE_METHODS.includes(p.autoMergeMethod)) throw new Error(`${where}: autoMergeMethod must be ${AUTO_MERGE_METHODS.join('|')}`);
  if (p.ignoreChecksPattern) new RegExp(p.ignoreChecksPattern); // throws if invalid
}

/** Resolve the effective policy for one repo. */
export function policyFor(config, repo) {
  return { ...config.defaults, ...(config.repos[repo] ?? {}) };
}
