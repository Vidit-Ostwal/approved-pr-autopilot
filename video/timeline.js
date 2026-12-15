// Shared by the scene page (browser) and the audio synth (node). 120 BPM => 1 beat = 0.5s.
(function (root) {
  const T = {};
  T.dur = 51;
  T.fps = 60;
  T.bpm = 120;
  T.scenes = {
    s1: [0, 5.0],      // approve -> chores
    s2: [5.0, 9.5],    // the wall of babysitting
    s3: [9.5, 14.5],   // reveal
    s4: [14.5, 29.0],  // real dashboard
    s5a: [29.0, 35.0], // decision engine
    s5b: [35.0, 40.5], // SHA pinning safety
    s6: [40.5, 44.5],  // features
    s7: [44.5, 51.0],  // CTA
  };

  // ---- Scene 1 cues (absolute seconds)
  T.s1 = { cursorClick: 1.2, chores: [3.0, 3.5, 4.0, 4.5], text2: 2.3 };

  // ---- Dashboard (scene 4). Times are LOCAL to scene start (14.5).
  T.d = {
    pollClick: 1.1,
    openRowClick: 4.6,
    stoppedTabClick: 9.4,
    actionsTabClick: 11.6,
    prs: [
      {
        id: 'A', repo: 'crewAIInc/crewAI', number: 10553, mine: false,
        title: 'fix(rag): decode percent-encoded credentials in MySQL/Postgres loader URIs',
        appear: 1.6, sha: '0a23980',
        stages: [
          { at: 1.6, state: 'APPROVING_WORKFLOWS', reason: 'Approving 3 workflow run(s) on the approved commit.', blocking: ['awaiting workflow approval: 3 run(s)'], ci: 0, upd: 0 },
          { at: 2.9, state: 'WAITING_CI', reason: '32 check(s) still running.', blocking: ['pending: tests (3.10)', 'pending: tests (3.11)', 'pending: tests (3.12)', 'pending: tests (3.13)'], ci: 0, upd: 0 },
          { at: 5.2, state: 'WAITING_CI', reason: '4 check(s) still running.', blocking: ['pending: tests (3.13)', 'pending: type-checker'], ci: 0, upd: 0 },
          { at: 6.4, state: 'AUTO_MERGE_ARMED', reason: 'Auto-merge armed (SQUASH). GitHub merges once requirements are met.', blocking: [], ci: 0, upd: 0, autoMerge: true },
          { at: 8.2, state: 'MERGED', reason: 'Merged.', blocking: [], ci: 0, upd: 0, done: true },
        ],
      },
      {
        id: 'B', repo: 'crewAIInc/crewAI', number: 10552, mine: false,
        title: 'fix(tools): keep ArxivPaperTool PDF filenames within the 255-byte limit',
        appear: 1.9, sha: 'd7ca4f9',
        stages: [
          { at: 1.9, state: 'UPDATING_BRANCH', reason: 'Updating branch via rebase.', blocking: [], ci: 0, upd: 0 },
          { at: 3.4, state: 'UPDATING_BRANCH', reason: 'Updating branch via rebase.', blocking: [], ci: 0, upd: 1, head: '91be2c4', repin: true },
          { at: 4.0, state: 'WAITING_CI', reason: '37 check(s) still running.', blocking: ['pending: Analyze (python)', 'pending: tests (3.10)', 'pending: type-checker'], ci: 0, upd: 1, head: '91be2c4' },
          { at: 5.6, state: 'RERUNNING_CI', reason: 'Re-running failed jobs (attempt 1 of 2): tests (3.11).', blocking: ['failed: tests (3.11)'], ci: 1, upd: 1, head: '91be2c4' },
          { at: 7.2, state: 'WAITING_CI', reason: '12 check(s) still running.', blocking: ['pending: tests (3.11)', 'pending: Analyze (python)'], ci: 1, upd: 1, head: '91be2c4' },
          { at: 8.8, state: 'AUTO_MERGE_ARMED', reason: 'Auto-merge armed (SQUASH). GitHub merges once requirements are met.', blocking: [], ci: 1, upd: 1, head: '91be2c4', autoMerge: true },
        ],
      },
      {
        id: 'C', repo: 'crewAIInc/crewai-community-tools', number: 418, mine: false,
        title: 'feat(serper): support localized search via gl and hl parameters',
        appear: 2.2, sha: '6be10c2',
        stages: [
          { at: 2.2, state: 'WAITING_CI', reason: '9 check(s) still running.', blocking: ['pending: lint', 'pending: tests (3.11)', 'pending: tests (3.12)'], ci: 0, upd: 0 },
          { at: 5.0, state: 'READY_TO_ARM', reason: 'Checks green and up to date.', blocking: [], ci: 0, upd: 0 },
          { at: 5.7, state: 'AUTO_MERGE_ARMED', reason: 'Auto-merge armed (SQUASH). GitHub merges once requirements are met.', blocking: [], ci: 0, upd: 0, autoMerge: true },
        ],
      },
      {
        id: 'D', repo: 'crewAIInc/crewAI', number: 10548, mine: false,
        title: 'refactor(llm): unify provider retry handling across adapters',
        appear: 2.5, sha: '5c1e0aa',
        stages: [
          { at: 2.5, state: 'WAITING_CI', reason: '21 check(s) still running.', blocking: ['pending: tests (3.10)', 'pending: tests (3.12)', 'pending: type-checker'], ci: 0, upd: 0 },
          { at: 6.7, state: 'WAITING_CI', reason: '21 check(s) still running.', blocking: ['pending: tests (3.10)', 'pending: tests (3.12)'], ci: 0, upd: 0, head: 'b83f4d2', headMoved: true, autoMerge: true },
          { at: 7.4, state: 'STOPPED_NEW_COMMITS', reason: 'Head moved after your approval (approved 5c1e0aa, now b83f4d2) and review is not approved. Review the new commits and approve again.', blocking: [], ci: 0, upd: 0, head: 'b83f4d2', headMoved: true, stopped: true },
        ],
      },
    ],
    actions: [
      { at: 11.95, repo: 'crewAIInc/crewAI', number: 10548, title: 'refactor(llm): unify provider retry handling across adapters', action: 'DISABLE_AUTO_MERGE', msg: 'Head moved after approval. Auto-merge disarmed.', status: 'done' },
      { at: 12.25, repo: 'crewAIInc/crewAI', number: 10552, title: 'fix(tools): keep ArxivPaperTool PDF filenames within the 255-byte limit', action: 'ENABLE_AUTO_MERGE', msg: 'Enabled auto-merge (SQUASH) on 91be2c4.', status: 'done' },
      { at: 12.55, repo: 'crewAIInc/crewAI', number: 10552, title: 'fix(tools): keep ArxivPaperTool PDF filenames within the 255-byte limit', action: 'RERUN_FAILED_CHECKS', msg: 'Re-ran failed jobs: tests (3.11).', status: 'done' },
      { at: 12.85, repo: 'crewAIInc/crewAI', number: 10552, title: 'fix(tools): keep ArxivPaperTool PDF filenames within the 255-byte limit', action: 'UPDATE_BRANCH', msg: 'Rebased onto main. New head 91be2c4.', status: 'done' },
      { at: 13.15, repo: 'crewAIInc/crewAI', number: 10553, title: 'fix(rag): decode percent-encoded credentials in MySQL/Postgres loader URIs', action: 'APPROVE_WORKFLOWS', msg: 'Approved 3 workflow run(s) on 0a23980.', status: 'done' },
    ],
    events: [
      { at: 4.9, type: 'STATE_CHANGE', msg: 'Discovered. Pinned to approved sha d7ca4f9.' },
      { at: 5.3, type: 'ACTION_DONE', msg: 'Branch was behind main. Rebased onto main, new head 91be2c4.' },
      { at: 6.4, type: 'ACTION_DONE', msg: 'tests (3.11) failed. Re-ran failed jobs (attempt 1 of 2).' },
      { at: 7.4, type: 'STATE_CHANGE', msg: 'Checks green, up to date. Auto-merge armed (SQUASH).' },
    ],
  };

  // ---- Scene 5a/5b/6/7 cue times (absolute)
  T.s5a = { rules: [29.9, 30.4, 30.9, 31.4, 31.9, 32.4, 32.9] };
  T.s5b = { approve: 35.9, push: 37.2, flip: 37.6, stop: 38.1 };
  T.s6 = { cards: [41.0, 41.3, 41.6, 41.9, 42.2, 42.5] };
  T.s7 = { type0: 45.0, type1: 47.0, ready: 47.5, logo: 48.0, url: 49.0 };

  root.T = T;
  if (typeof module !== 'undefined') module.exports = T;
})(typeof window !== 'undefined' ? window : globalThis);
