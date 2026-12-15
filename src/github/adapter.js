import { graphql, rest } from './gh.js';
import { normalizePullRequest, normalizeRuns } from './normalize.js';

const SEARCH_QUERY = `
query($q: String!) {
  search(query: $q, type: ISSUE, first: 100) {
    nodes { ... on PullRequest { id } }
  }
}`;

const SNAPSHOT_QUERY = `
query($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on PullRequest {
      id number title url state isDraft
      author { login }
      headRefOid baseRefName baseRefOid
      isCrossRepository maintainerCanModify
      mergeStateStatus reviewDecision
      autoMergeRequest { mergeMethod }
      repository { nameWithOwner autoMergeAllowed }
      reviews(last: 50) {
        nodes { databaseId state author { login } commit { oid } }
      }
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              state
              contexts(first: 100) {
                nodes {
                  __typename
                  ... on CheckRun { name status conclusion checkSuite { workflowRun { databaseId } } }
                  ... on StatusContext { context state }
                }
              }
            }
          }
        }
      }
    }
  }
}`;

const UPDATE_BRANCH_MUTATION = `
mutation($id: ID!, $oid: GitObjectID!, $method: PullRequestBranchUpdateMethod!) {
  updatePullRequestBranch(input: { pullRequestId: $id, expectedHeadOid: $oid, updateMethod: $method }) {
    pullRequest { id }
  }
}`;

const MERGE_PR_MUTATION = `
mutation($id: ID!, $oid: GitObjectID!, $method: PullRequestMergeMethod!) {
  mergePullRequest(input: { pullRequestId: $id, expectedHeadOid: $oid, mergeMethod: $method }) {
    pullRequest { id merged }
  }
}`;

const ENABLE_AUTO_MERGE_MUTATION = `
mutation($id: ID!, $oid: GitObjectID!, $method: PullRequestMergeMethod!) {
  enablePullRequestAutoMerge(input: { pullRequestId: $id, expectedHeadOid: $oid, mergeMethod: $method }) {
    pullRequest { id }
  }
}`;

const DISABLE_AUTO_MERGE_MUTATION = `
mutation($id: ID!) {
  disablePullRequestAutoMerge(input: { pullRequestId: $id }) {
    pullRequest { id }
  }
}`;

const BATCH = 20;

/**
 * The only module that talks to GitHub. Everything else works with normalized snapshots.
 * Reads use GraphQL (batched) plus REST for Actions endpoints GraphQL does not expose.
 */
export class GitHubAdapter {
  #viewer = null;

  async viewerLogin() {
    if (!this.#viewer) {
      const data = await graphql('query { viewer { login } }');
      this.#viewer = data.viewer.login;
    }
    return this.#viewer;
  }

  /** Open PRs reviewed by OR authored by the authenticated user. Approval status is checked later from snapshots. */
  async discoverCandidates(watch) {
    const ids = new Set();
    for (const repo of watch) {
      for (const qualifier of ['reviewed-by:@me', 'author:@me']) {
        const data = await graphql(SEARCH_QUERY, { q: `is:pr is:open ${qualifier} repo:${repo}` });
        for (const node of data.search.nodes) if (node?.id) ids.add(node.id);
      }
    }
    return [...ids];
  }

  /** Map of nodeId -> normalized snapshot. Missing keys mean GitHub returned null (deleted or inaccessible). */
  async fetchSnapshots(ids) {
    const viewer = await this.viewerLogin();
    const out = new Map();
    for (let i = 0; i < ids.length; i += BATCH) {
      const data = await graphql(SNAPSHOT_QUERY, { ids: ids.slice(i, i + BATCH) });
      for (const node of data.nodes) {
        if (node?.number) out.set(node.id, normalizePullRequest(node, viewer));
      }
    }
    return out;
  }

  async getHeadSha(repo, number) {
    const pr = await rest('GET', `repos/${repo}/pulls/${number}`);
    return pr.head.sha;
  }

  async listRunsForSha(repo, sha) {
    const data = await rest('GET', `repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`);
    return normalizeRuns(data.workflow_runs);
  }

  async approveRun(repo, runId) {
    await rest('POST', `repos/${repo}/actions/runs/${runId}/approve`);
  }

  async rerunFailedRun(repo, runId) {
    await rest('POST', `repos/${repo}/actions/runs/${runId}/rerun-failed-jobs`);
  }

  async updateBranch({ prNodeId, expectedHeadSha, method }) {
    await graphql(UPDATE_BRANCH_MUTATION, { id: prNodeId, oid: expectedHeadSha, method });
  }

  async mergePullRequest({ prNodeId, expectedHeadSha, mergeMethod }) {
    await graphql(MERGE_PR_MUTATION, { id: prNodeId, oid: expectedHeadSha, method: mergeMethod });
  }

  async enableAutoMerge({ prNodeId, expectedHeadSha, mergeMethod }) {
    await graphql(ENABLE_AUTO_MERGE_MUTATION, { id: prNodeId, oid: expectedHeadSha, method: mergeMethod });
  }

  async disableAutoMerge(prNodeId) {
    await graphql(DISABLE_AUTO_MERGE_MUTATION, { id: prNodeId });
  }
}
