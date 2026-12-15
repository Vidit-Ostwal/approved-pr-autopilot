# PR Shepherd

An autonomous, zero-dependency local daemon that **takes responsibility for getting pull requests merged after you approve them**.

## The Real Use Case

If you maintain an active open-source repository, approving a PR is rarely the end of your work. After clicking **Approve**, you still have to babysit every PR through a repetitive checklist:

1. **Approve GitHub Actions workflows** for first-time / outside contributors.
2. **Wait for CI**, and re-run flaky jobs when a transient failure happens.
3. **Update the branch** (rebase on `main`, or fall back to a merge commit) when `main` moves ahead.
4. **Enable auto-merge** once checks are green and the branch is up to date.
5. **Drop it** if the contributor pushes new unreviewed commits, introduces a merge conflict, or CI genuinely keeps failing.

**PR Shepherd** automates all of that using your existing `gh` CLI login. Every 5 minutes it polls your watched repositories, pulls every PR you've approved into its working memory (SQLite), diagnoses where each PR is stuck, and executes the next safe step until the PR is either **merged** or **stopped for human attention**.

---

## Screenshots

### Active Working Memory
Tracks every approved PR, its current state (`WAITING_CI`, `APPROVING_WORKFLOWS`, `UPDATING_BRANCH`, `AUTO_MERGE_ARMED`, etc.), blocking checks, and SHA integrity.

![Active Working Memory](docs/screenshots/active-tab.png)

### Actions Log
A simple audit table of every PR against the exact actions PR Shepherd took (workflow approvals, rebases / merge updates, CI re-runs, auto-merge).

![Actions Taken](docs/screenshots/actions-tab.png)

---

## How It Works

Every 5 minutes (configurable), PR Shepherd runs a reconciliation loop:

1. **Discover** open PRs you have approved and pin each PR to the exact `approved_sha` you reviewed.
2. **Diagnose** each active PR top-to-bottom:
   - **Merged / Closed** → Evict from working memory (`Done` tab).
   - **New commits pushed after approval** or **approval revoked** → Immediately **stop tracking** (and disarm auto-merge if armed) so unreviewed code is never run or merged.
   - **Merge conflict (`DIRTY`)** → Stop tracking (`Stopped` tab).
   - **Outside-contributor workflows awaiting approval** → Approve workflow runs on the pinned commit.
   - **CI failed** → Re-run failed jobs up to `maxCiReruns` times (default: `2`). If it still fails, assume something is wrong and stop tracking.
   - **Branch behind base** → Rebase onto base first (`REBASE`); if rebase isn't possible, fall back to a merge commit (`MERGE`), re-pin the new commit SHA, and keep tracking.
   - **Checks green & up to date** → Enable auto-merge (`SQUASH` by default).
3. **Tombstone stopped PRs** by review ID so future 5-minute polls never re-add a stopped PR until you submit a new approval (or click **Resume** in the UI).

---

## Quick Start

### Prerequisites
- Node.js `>= 22.13` (uses built-in `node:sqlite`, zero `npm install` needed)
- [GitHub CLI (`gh`)](https://cli.github.com/) authenticated with your maintainer account (`gh auth status`)

### 1. Configure watched repositories
Copy the example config and edit `watch` and any per-repo overrides:

```bash
cp config/pr-shepherd.example.json config/pr-shepherd.json
```

```json
{
  "watch": ["your-org/your-repo"],
  "intervalMinutes": 5,
  "port": 4777,
  "dbPath": "data/pr-shepherd.sqlite",
  "defaults": {
    "dryRun": false,
    "autoApproveWorkflows": true,
    "updateBranchMethod": "REBASE_OR_MERGE",
    "updateCooldownMinutes": 10,
    "maxBranchUpdates": 3,
    "maxCiReruns": 2,
    "autoMergeMethod": "SQUASH",
    "ignoreChecksPattern": null
  },
  "repos": {}
}
```

> Tip: Set `"dryRun": true` on a repo first if you want to preview planned actions in the **Actions** tab before letting it mutate GitHub.

### 2. Run it

```bash
# Start the 5-minute reconciliation daemon + local UI at http://127.0.0.1:4777
npm run serve

# Or run a single reconciliation pass from the CLI
npm run poll

# Print current working memory in the terminal
npm run status

# Run the test suite
npm test
```

---

## Project Structure

```text
src/
├── cli.js                  # Entrypoint: serve | poll | status
├── config.js               # Config loader & per-repo policy resolution
├── core/
│   ├── states.js           # Lifecycle states & action types
│   └── diagnose.js         # Pure, I/O-free decision engine
├── engine/
│   ├── reconciler.js       # Discovery + snapshot + per-PR reconciliation
│   ├── executor.js         # SHA-pinned GitHub mutation executor
│   └── scheduler.js        # Non-overlapping 5-minute loop
├── github/
│   ├── gh.js               # Thin `gh api` wrapper (uses your gh auth)
│   ├── adapter.js          # Batched GraphQL + targeted REST calls
│   └── normalize.js        # Raw GitHub payload normalizers
├── storage/
│   └── store.js            # SQLite working memory, tombstones, audit log
└── server/
    ├── http.js             # Local HTTP + SSE control plane API
    └── public/index.html   # Live tracking dashboard
```
