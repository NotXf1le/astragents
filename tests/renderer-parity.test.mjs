import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const cloudRequire = createRequire(new URL('../cloud/package.json', import.meta.url));
const { build } = await import(pathToFileURL(cloudRequire.resolve('vite')).href);

const root = process.cwd();

function baseSnapshot() {
  return {
    settings: {
      usageSharePercent: 10,
      scheduleEnabled: false,
      startTime: '22:00',
      endTime: '06:00',
      backgroundRunnerEnabled: false,
      mode: 'live',
      sourceMode: 'cloud_assigned',
      hasBabamulToken: true,
      packetSecretReady: true,
    },
    runtime: {
      desktop: true,
      codexInstalled: true,
      appServerReady: true,
      chatgptConnected: true,
      modelAvailable: true,
      exactModel: 'gpt-5.6-luna',
      reasoningEffort: 'max',
      pythonReady: true,
      pipelineReady: true,
      babamulConfigured: true,
      cloud: {
        state: 'CONNECTED',
        assignmentIssuanceEnabled: true,
      },
      checking: false,
      errors: [],
    },
    session: {
      id: 'parity-session',
      status: 'idle',
      mode: 'live',
      processedCandidates: 0,
      consumedUsagePercent: 0,
      usageSharePercent: 10,
      agents: [],
      logs: [],
    },
    history: [],
    localSubmissionEvents: [
      {
        eventId: 'awaiting-event',
        submissionId: '10000000-0000-4000-8000-000000000001',
        assignmentId: '20000000-0000-4000-8000-000000000001',
        packetId: 'private-awaiting-packet',
        at: '2026-07-29T10:00:00.000Z',
        state: 'awaiting_validation',
        reportSha256: 'a'.repeat(64),
      },
      {
        eventId: 'rejected-event',
        submissionId: '10000000-0000-4000-8000-000000000002',
        assignmentId: '20000000-0000-4000-8000-000000000002',
        packetId: 'private-rejected-packet',
        at: '2026-07-29T09:00:00.000Z',
        state: 'not_published',
        reportSha256: 'b'.repeat(64),
        reasonCategory: 'validation_rejected',
      },
    ],
    profile: {
      name: 'Ada Observer',
      handle: 'ada_observer',
      palette: ['#ff765c', '#7148db', '#ffd85f'],
    },
    browserPreview: false,
  };
}

function communityFixture() {
  const result = {
    id: 1,
    publicResultId: '30000000-0000-4000-8000-000000000001',
    image: '',
    object: 'ZTF26public',
    status: 'WATCH',
    date: '2026-07-29',
    summary: 'A canonical public Cloud Result.',
    supported: 2,
    reportSha256: 'c'.repeat(64),
    author: 'ada_observer',
    name: 'Ada Observer',
    palette: ['#ff765c', '#7148db', '#ffd85f'],
    caption: 'Published evidence.',
    minutesAgo: 5,
  };
  return {
    mode: 'live',
    feed: [result],
    ownResults: [result],
    leaderboard: [{
      rank: 1,
      handle: 'ada_observer',
      name: 'Ada Observer',
      palette: ['#ff765c', '#7148db', '#ffd85f'],
      score: 2,
      results: 1,
      supported: 2,
    }],
    activities: [],
    currentUser: {
      completedCount: 1,
      consensusContributionCount: 2,
      calibrationScore: 0,
      rank: 1,
    },
  };
}

function browserWindow(pathname, hash = '') {
  return {
    location: { pathname, hash, search: '' },
    history: {
      pushState() {},
      replaceState() {},
    },
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
  };
}

async function loadRenderer() {
  const output = await mkdtemp(path.join(tmpdir(), 'astragents-renderer-parity-'));
  try {
    await build({
      configFile: false,
      logLevel: 'silent',
      build: {
        ssr: path.join(root, 'web-frontend/src/App.tsx'),
        outDir: output,
        emptyOutDir: true,
        rollupOptions: {
          output: {
            entryFileNames: 'app.mjs',
            paths: {
              react: import.meta.resolve('react'),
              'react/jsx-runtime': import.meta.resolve('react/jsx-runtime'),
              'agent-avatars': import.meta.resolve('agent-avatars'),
            },
          },
        },
      },
    });
    const module = await import(`${pathToFileURL(path.join(output, 'app.mjs')).href}?v=${Date.now()}`);
    return {
      App: module.default,
      AccountSettingsModal: module.AccountSettingsModal,
      exactAnalysisPost: module.exactAnalysisPost,
      readCommunityRoute: module.readCommunityRoute,
      beginLatestRequest: module.beginLatestRequest,
      cancelLatestRequest: module.cancelLatestRequest,
      startRunnerStatusPolling: module.startRunnerStatusPolling,
      cloudRunnerTaskStatus: module.cloudRunnerTaskStatus,
      canIssueCloudRunnerControl: module.canIssueCloudRunnerControl,
      createCloudRunnerControlCoordinator: module.createCloudRunnerControlCoordinator,
      CloudResearchWorkspace: module.CloudResearchWorkspace,
      resultRenderKey: module.resultRenderKey,
      mergeCommunityContent: module.mergeCommunityContent,
      cleanup: () => rm(output, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(output, { recursive: true, force: true });
    throw error;
  }
}
test('latest Candidate request ignores reverse responses and commits nothing after Back', async (t) => {
  const { beginLatestRequest, cancelLatestRequest, cleanup } = await loadRenderer();
  t.after(cleanup);
  const requestRef = { current: { generation: 0, controller: null } };
  const commits = [];
  let resolveFirst;
  let resolveSecond;
  let resolveAfterBack;
  const firstResult = new Promise((resolve) => { resolveFirst = resolve; });
  const secondResult = new Promise((resolve) => { resolveSecond = resolve; });
  const afterBackResult = new Promise((resolve) => { resolveAfterBack = resolve; });

  const first = beginLatestRequest(requestRef);
  const firstCommit = firstResult.then((value) => {
    if (first.isCurrent()) commits.push(value);
  });
  const second = beginLatestRequest(requestRef);
  assert.equal(first.controller.signal.aborted, true);
  const secondCommit = secondResult.then((value) => {
    if (second.isCurrent()) commits.push(value);
  });

  resolveSecond('second');
  await secondCommit;
  resolveFirst('first');
  await firstCommit;
  assert.deepEqual(commits, ['second']);

  const afterBack = beginLatestRequest(requestRef);
  const afterBackCommit = afterBackResult.then((value) => {
    if (afterBack.isCurrent()) commits.push(value);
  });
  cancelLatestRequest(requestRef);
  assert.equal(afterBack.controller.signal.aborted, true);
  resolveAfterBack('after-back');
  await afterBackCommit;
  assert.deepEqual(commits, ['second']);
});

test('direct Candidate route outside initial Feed preserves exact round and analysis IDs', async (t) => {
  const { readCommunityRoute, cleanup } = await loadRenderer();
  t.after(cleanup);
  const originalWindow = globalThis.window;
  t.after(() => {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  });
  const publicResultId = '30000000-0000-4000-8000-000000000099';
  const roundId = '50000000-0000-4000-8000-000000000099';
  const analysisId = '60000000-0000-4000-8000-000000000099';
  globalThis.window = browserWindow(`/candidate/${publicResultId}`);
  globalThis.window.location.search = `?round=${roundId}&analysis=${analysisId}`;
  const community = communityFixture();
  community.feed = [];
  community.ownResults = [];

  assert.deepEqual(readCommunityRoute(community, undefined, 'browser-history'), {
    view: 'candidate',
    candidate: null,
    profile: null,
    roundId,
    analysisId,
  });
});

test('public UUIDs with the same 32-bit prefix remain distinct React identities', async (t) => {
  const { App, resultRenderKey, cleanup } = await loadRenderer();
  t.after(cleanup);
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => { errors.push(args.map(String).join(' ')); };
  t.after(() => { console.error = originalError; });

  const base = communityFixture().feed[0];
  const first = {
    ...base,
    id: Number.parseInt('aaaaaaaa', 16),
    publicResultId: 'aaaaaaaa-0000-4000-8000-000000000001',
    object: 'ZTF26collision-first',
  };
  const second = {
    ...base,
    id: Number.parseInt('aaaaaaaa', 16),
    publicResultId: 'aaaaaaaa-0000-4000-8000-000000000002',
    object: 'ZTF26collision-second',
  };
  globalThis.window = browserWindow('/feed');
  assert.equal(resultRenderKey(first), first.publicResultId);
  assert.equal(resultRenderKey(second), second.publicResultId);
  assert.notEqual(resultRenderKey(first), resultRenderKey(second));
  const firstAnalysis = {
    ...first,
    analysisId: 'bbbbbbbb-0000-4000-8000-000000000001',
    object: 'ZTF26analysis-first',
  };
  const secondAnalysis = {
    ...first,
    analysisId: 'bbbbbbbb-0000-4000-8000-000000000002',
    object: 'ZTF26analysis-second',
  };
  assert.notEqual(resultRenderKey(firstAnalysis), resultRenderKey(secondAnalysis));
  assert.equal(
    resultRenderKey({ ...first, publicResultId: undefined, id: 7 }),
    'local:7',
  );
  const markup = renderToStaticMarkup(React.createElement(App, {
    host: {
      publicOrigin: 'https://astragents.test',
      account: { management: 'inline' },
      community: { source: 'cloud' },
      navigation: { kind: 'browser-history' },
    },
    communityContent: {
      ...communityFixture(),
      feed: [first, second],
      ownResults: [],
    },
  }));

  // The retired community feed must never render historical results.
  // Active publication identity is tested in web-publication-ui.test.mjs.
  assert.doesNotMatch(markup, /ZTF26collision-first|ZTF26collision-second/u);
  assert.match(markup, /No public results yet/u);

  globalThis.window = browserWindow('/profile');
  const profileMarkup = renderToStaticMarkup(React.createElement(App, {
    host: {
      publicOrigin: 'https://astragents.test',
      account: { management: 'inline' },
      community: { source: 'cloud' },
      navigation: { kind: 'browser-history' },
    },
    initialSnapshot: baseSnapshot(),
    communityContent: {
      ...communityFixture(),
      feed: [],
      ownResults: [firstAnalysis, secondAnalysis],
    },
  }));
  assert.match(profileMarkup, /ZTF26analysis-first/u);
  assert.match(profileMarkup, /ZTF26analysis-second/u);
  assert.equal(
    errors.some((message) => /same key|unique ["']key["']/iu.test(message)),
    false,
  );
});
test('account settings render user-facing sections before any account action', async (t) => {
  const { AccountSettingsModal, cleanup } = await loadRenderer();
  t.after(cleanup);
  const accountMarkup = renderToStaticMarkup(React.createElement(AccountSettingsModal, {
    actions: {
      loadNodeSessions: async () => [],
      activateNodeSession: async () => {},
      revokeNodeSession: async () => {},
      rotateRecoveryCode: async () => 'unused',
      logout: async () => {},
      deleteAccount: async () => {},
    },
    handle: 'researcher',
    initialSessions: [],
    onSessionsChange() {},
    onClose() {},
    onRecoveryCode() {},
  }));
  assert.doesNotMatch(accountMarkup, /Connected computers/u);
  assert.match(accountMarkup, /Access &amp; security/u);
  assert.match(accountMarkup, /Delete account/u);
  assert.match(accountMarkup, /Log out/u);
  assert.doesNotMatch(accountMarkup, /Create new code|Use this computer/u);
});

test('profile shows canonical public Results without unpublished local events', async (t) => {
  const { App, cleanup } = await loadRenderer();
  t.after(cleanup);
  globalThis.window = browserWindow('/', '#/profile');
  const markup = renderToStaticMarkup(React.createElement(App, {
    host: {
      publicOrigin: 'https://astragents.test',
      account: { management: 'external' },
      community: { source: 'cloud' },
      navigation: { kind: 'hash-history' },
    },
    initialSnapshot: baseSnapshot(),
    communityContent: communityFixture(),
  }));

  const publicRegion = markup.match(/<section class="results-section" data-common-region="public-results">[\s\S]*?<\/section>/u)?.[0];
  assert.ok(publicRegion);
  assert.equal((publicRegion.match(/class="result-tile"/gu) ?? []).length, 1);
  assert.match(publicRegion, /ZTF26public/);
  assert.doesNotMatch(publicRegion, /private-awaiting-packet|private-rejected-packet/);
  assert.doesNotMatch(markup, /private-awaiting-packet|private-rejected-packet/);
});

test('Cloud freshness survives partial refresh and keeps successful slices', async (t) => {
  const { App, mergeCommunityContent, cleanup } = await loadRenderer();
  t.after(cleanup);
  const staleAt = '2026-07-29T08:00:00.000Z';
  const previous = {
    ...communityFixture(),
    freshness: {
      public: { stale: false, fetchedAt: staleAt },
    },
  };
  const merged = mergeCommunityContent(previous, {
    mode: 'live',
    feed: [],
    ownResults: [],
    leaderboard: [],
    activities: [],
    availabilityIssues: ['PUBLIC_RESULTS_UNAVAILABLE'],
  });
  assert.equal(merged.feed[0].object, 'ZTF26public');
  assert.equal(merged.leaderboard[0].handle, 'ada_observer');
  assert.deepEqual(merged.freshness.public, { stale: true, fetchedAt: staleAt });

  globalThis.window = browserWindow('/profile');
  const markup = renderToStaticMarkup(React.createElement(App, {
    host: {
      publicOrigin: 'https://astragents.test',
      account: { management: 'inline' },
      community: { source: 'cloud' },
      navigation: { kind: 'browser-history' },
    },
    initialSnapshot: baseSnapshot(),
    communityContent: {
      ...communityFixture(),
      freshness: {
        personal: { stale: true, fetchedAt: staleAt },
      },
    },
  }));
  assert.match(markup, /Offline · showing data from/);
  assert.match(markup, /ZTF26public/);
});

test('guest Candidate renders the public research-round selector', async (t) => {
  const { App, cleanup } = await loadRenderer();
  t.after(cleanup);
  const result = {
    ...communityFixture().feed[0],
    currentRoundId: '50000000-0000-4000-8000-000000000002',
    rounds: [
      {
        id: '50000000-0000-4000-8000-000000000002',
        packetId: 'agpkt_current',
        triggerCandid: '200',
        triggerJd: 2460001.5,
        acceptedSubmissionCount: 2,
        state: 'ACTIVE',
        createdAt: '2026-07-30T10:00:00.000Z',
        closedAt: null,
      },
      {
        id: '50000000-0000-4000-8000-000000000001',
        packetId: 'agpkt_history',
        triggerCandid: '100',
        triggerJd: 2460000.5,
        acceptedSubmissionCount: 1,
        state: 'UNRESOLVED',
        createdAt: '2026-07-29T10:00:00.000Z',
        closedAt: '2026-07-29T11:00:00.000Z',
      },
    ],
  };
  globalThis.window = browserWindow(`/candidate/${result.publicResultId}`);
  const markup = renderToStaticMarkup(React.createElement(App, {
    host: {
      publicOrigin: 'https://astragents.test',
      account: { management: 'inline' },
      community: { source: 'cloud' },
      navigation: { kind: 'browser-history' },
    },
    communityContent: {
      ...communityFixture(),
      feed: [result],
      ownResults: [],
    },
  }));
  assert.match(markup, /aria-label="Select research round"/u);
  assert.match(markup, /Current round/u);
  assert.match(markup, /Round 1/u);
});
