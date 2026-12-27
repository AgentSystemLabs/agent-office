import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGitUrl } from '../src/server/git-projects/url.js';
import { GitProjectsAdapter } from '../src/server/git-projects/adapter.js';
import { Integrations } from '../src/server/integrations.js';
import { fetchGitHubIssues, fetchGitHubPulls } from '../src/server/git-projects/github.js';
import type { GitProjectConfig } from '../src/server/git-projects/types.js';

test('parseGitUrl parses GitHub URLs accurately', () => {
  const p1 = parseGitUrl('https://github.com/facebook/react');
  assert.ok(p1);
  assert.equal(p1?.provider, 'github');
  assert.equal(p1?.owner, 'facebook');
  assert.equal(p1?.repo, 'react');
  assert.equal(p1?.defaultName, 'react');

  const p2 = parseGitUrl('https://github.com/vercel/next.js.git');
  assert.ok(p2);
  assert.equal(p2?.owner, 'vercel');
  assert.equal(p2?.repo, 'next.js');

  const p3 = parseGitUrl('github.com/my-org/backend/issues/42');
  assert.ok(p3);
  assert.equal(p3?.owner, 'my-org');
  assert.equal(p3?.repo, 'backend');
});

test('parseGitUrl parses GitLab URLs including nested groups and custom hosts', () => {
  const p1 = parseGitUrl('https://gitlab.com/gitlab-org/gitlab');
  assert.ok(p1);
  assert.equal(p1?.provider, 'gitlab');
  assert.equal(p1?.projectPath, 'gitlab-org/gitlab');
  assert.equal(p1?.encodedPath, 'gitlab-org%2Fgitlab');
  assert.equal(p1?.defaultName, 'gitlab');

  const p2 = parseGitUrl('https://gitlab.company.internal/dept/group/subgroup/core-api.git');
  assert.ok(p2);
  assert.equal(p2?.provider, 'gitlab');
  assert.equal(p2?.projectPath, 'dept/group/subgroup/core-api');
  assert.equal(p2?.encodedPath, 'dept%2Fgroup%2Fsubgroup%2Fcore-api');
  assert.equal(p2?.defaultName, 'core-api');

  const p3 = parseGitUrl('https://git.ra1.intra.groupama.fr/hubgpat/lib-vie-workspace');
  assert.ok(p3);
  assert.equal(p3?.provider, 'gitlab');
  assert.equal(p3?.projectPath, 'hubgpat/lib-vie-workspace');
  assert.equal(p3?.encodedPath, 'hubgpat%2Flib-vie-workspace');
  assert.equal(p3?.defaultName, 'lib-vie-workspace');

  const p4 = parseGitUrl('https://git.ra1.intra.groupama.fr/hubgpat/hub-gan-pat-mobile/-/merge_requests');
  assert.ok(p4);
  assert.equal(p4?.provider, 'gitlab');
  assert.equal(p4?.projectPath, 'hubgpat/hub-gan-pat-mobile');
  assert.equal(p4?.encodedPath, 'hubgpat%2Fhub-gan-pat-mobile');
  assert.equal(p4?.defaultName, 'hub-gan-pat-mobile');
});

test('the office wires the multi-repo projects into its issues and pulls', () => {
  const integrations = new Integrations();
  assert.ok(integrations.git);
  assert.ok(integrations.issues);
  assert.ok(integrations.pulls);
});

test('GitProjectsAdapter fetches and tags multi-project issues and pulls', async () => {
  const originalFetch = globalThis.fetch;
  const mockProjects: GitProjectConfig[] = [
    {
      id: 'p1',
      name: 'Frontend',
      url: 'https://github.com/company/frontend',
      token: 'ghp_secret',
      issues: true,
      pulls: true,
    },
    {
      id: 'p2',
      name: 'Backend',
      url: 'https://gitlab.com/company/backend',
      token: 'glpat_secret',
      issues: true,
      pulls: true,
    },
  ];

  try {
    globalThis.fetch = async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.includes('api.github.com/repos/company/frontend/issues')) {
        return {
          ok: true,
          json: async () => [
            {
              number: 101,
              title: 'Fix button style',
              state: 'open',
              html_url: 'https://github.com/company/frontend/issues/101',
              user: { login: 'alice' },
              labels: [{ name: 'bug', color: 'ff0000' }],
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-02T00:00:00Z',
              comments: 2,
            },
            {
              number: 102,
              title: 'A PR wrongly in issues endpoint',
              pull_request: {},
            },
          ],
        } as Response;
      }
      if (urlStr.includes('api.github.com/repos/company/frontend/pulls')) {
        return {
          ok: true,
          json: async () => [
            {
              number: 201,
              title: 'Add dark mode',
              state: 'open',
              draft: false,
              html_url: 'https://github.com/company/frontend/pull/201',
              user: { login: 'bob' },
              labels: [],
              head: { ref: 'feature-dark-mode' },
              base: { ref: 'main' },
              created_at: '2026-01-03T00:00:00Z',
              updated_at: '2026-01-04T00:00:00Z',
            },
          ],
        } as Response;
      }
      if (urlStr.includes('gitlab.com/api/v4/projects/company%2Fbackend/issues')) {
        return {
          ok: true,
          json: async () => [
            {
              iid: 45,
              title: 'Database migration error',
              state: 'opened',
              web_url: 'https://gitlab.com/company/backend/-/issues/45',
              author: { username: 'charlie' },
              labels: ['database'],
              created_at: '2026-01-05T00:00:00Z',
              updated_at: '2026-01-06T00:00:00Z',
              user_notes_count: 5,
            },
          ],
        } as Response;
      }
      if (urlStr.includes('gitlab.com/api/v4/projects/company%2Fbackend/merge_requests')) {
        return {
          ok: true,
          json: async () => [
            {
              iid: 77,
              title: 'Optimize queries',
              state: 'opened',
              draft: true,
              web_url: 'https://gitlab.com/company/backend/-/merge_requests/77',
              author: { username: 'dave' },
              labels: [],
              source_branch: 'opt-queries',
              target_branch: 'master',
              approved: true,
              head_pipeline: { status: 'success' },
              created_at: '2026-01-07T00:00:00Z',
              updated_at: '2026-01-08T00:00:00Z',
            },
          ],
        } as Response;
      }
      return { ok: false, status: 404 } as Response;
    };

    const adapter = new GitProjectsAdapter(() => mockProjects);
    const mockFloor = { id: 'test-floor', dir: '/tmp/test' };

    const issues = await adapter.listIssues(mockFloor);
    assert.equal(issues.length, 2);
    // Project 0 (Frontend) offset = 100000 + 101 = 100101
    // Project 1 (Backend) offset = 200000 + 45 = 200045
    const feIssue = issues.find((i) => i.url.includes('frontend'));
    const beIssue = issues.find((i) => i.url.includes('backend'));
    assert.ok(feIssue);
    assert.ok(beIssue);
    assert.equal(feIssue?.title, 'Fix button style');
    assert.equal(feIssue?.labels[0]?.name, 'frontend');
    assert.equal(beIssue?.title, 'Database migration error');
    assert.equal(beIssue?.labels[0]?.name, 'backend');

    const pulls = await adapter.listPulls(mockFloor);
    assert.equal(pulls.length, 2);
    const fePull = pulls.find((p) => p.url.includes('frontend'));
    const bePull = pulls.find((p) => p.url.includes('backend'));
    assert.ok(fePull);
    assert.ok(bePull);
    assert.equal(fePull?.title, 'Add dark mode');
    assert.equal(fePull?.isDraft, false);
    assert.equal(bePull?.title, 'Optimize queries');
    assert.equal(bePull?.isDraft, true);
    assert.equal(bePull?.checks, 'pass');
    assert.equal(bePull?.reviewDecision, 'APPROVED');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchGitHubIssues uses auth token from env when not passed explicitly', async () => {
  const originalFetch = globalThis.fetch;
  const originalEnvToken = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = 'env-token-test-123';

  let capturedAuthHeader: string | undefined;
  try {
    globalThis.fetch = async (url: string | URL | Request, init?: RequestInit) => {
      capturedAuthHeader = (init?.headers as Record<string, string>)?.Authorization;
      return {
        ok: true,
        json: async () => [],
      } as Response;
    };

    const parsed = parseGitUrl('https://github.com/foo/bar')!;
    await fetchGitHubIssues(parsed, undefined, 'bar');
    assert.equal(capturedAuthHeader, 'Bearer env-token-test-123');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalEnvToken !== undefined) {
      process.env.GITHUB_TOKEN = originalEnvToken;
    } else {
      delete process.env.GITHUB_TOKEN;
    }
  }
});

test('GitProjectsAdapter strictly scopes git-projects.json per project/floor directory', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');

  const floor1Dir = join(tmpdir(), `test-floor1-${Date.now()}`);
  const floor2Dir = join(tmpdir(), `test-floor2-${Date.now()}`);

  await mkdir(join(floor1Dir, '.agent-office'), { recursive: true });
  await mkdir(join(floor2Dir, '.agent-office'), { recursive: true });

  const floor1Projects = [{ id: 'proj1', name: 'Project 1', url: 'https://github.com/foo/p1' }];
  const floor2Projects = [{ id: 'proj2', name: 'Project 2', url: 'https://github.com/foo/p2' }];

  await writeFile(join(floor1Dir, '.agent-office', 'git-projects.json'), JSON.stringify(floor1Projects, null, 2));
  await writeFile(join(floor2Dir, '.agent-office', 'git-projects.json'), JSON.stringify(floor2Projects, null, 2));

  try {
    const adapter = new GitProjectsAdapter();
    const p1 = adapter.getFloorProjects({ dir: floor1Dir } as any);
    const p2 = adapter.getFloorProjects({ dir: floor2Dir } as any);

    assert.equal(p1.length, 1);
    assert.equal(p1[0]?.id, 'proj1');
    assert.equal(p1[0]?.name, 'Project 1');

    assert.equal(p2.length, 1);
    assert.equal(p2[0]?.id, 'proj2');
    assert.equal(p2[0]?.name, 'Project 2');

    // Project with no git-projects.json must return [] and NOT leak from other folders or process.cwd()
    const emptyFloorDir = join(tmpdir(), `test-empty-floor-${Date.now()}`);
    await mkdir(emptyFloorDir, { recursive: true });
    try {
      const pEmpty = adapter.getFloorProjects({ dir: emptyFloorDir } as any);
      assert.deepEqual(pEmpty, []);
    } finally {
      await rm(emptyFloorDir, { recursive: true, force: true });
    }
  } finally {
    await rm(floor1Dir, { recursive: true, force: true });
    await rm(floor2Dir, { recursive: true, force: true });
  }
});

test('Integrations.saveProjects persists strictly to specified floor directory', async () => {
  const { mkdir, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');

  const targetFloorDir = join(tmpdir(), `test-save-floor-${Date.now()}`);
  await mkdir(targetFloorDir, { recursive: true });

  try {
    const integrations = new Integrations();

    const projectsToSave = [
      { id: 'custom-repo', name: 'Custom Repo', url: 'https://github.com/custom/repo', token: 'sec-tok' },
    ];

    integrations.saveProjects({ id: 'floor', dir: targetFloorDir }, projectsToSave);

    const savedRaw = await readFile(join(targetFloorDir, '.agent-office', 'git-projects.json'), 'utf8');
    const saved = JSON.parse(savedRaw);
    assert.deepEqual(saved, projectsToSave);
  } finally {
    await rm(targetFloorDir, { recursive: true, force: true });
  }
});

test('GitLab issues and pulls display the full author name instead of the username', async () => {
  const originalFetch = globalThis.fetch;
  const { fetchGitLabIssues, fetchGitLabPulls, fetchGitLabPullDetail, fetchGitLabPullDiff, fetchGitLabIssueDetail } = await import('../src/server/git-projects/gitlab.js');

  const parsed = parseGitUrl('https://git.ra1.intra.groupama.fr/hubgpat/hub-gan-pat-mobile')!;
  assert.ok(parsed);

  globalThis.fetch = async (url: string | URL | Request) => {
    const urlStr = String(url);
    if (urlStr.includes('/issues?')) {
      return {
        ok: true,
        json: async () => [
          {
            iid: 12,
            title: 'Crash on login',
            state: 'opened',
            web_url: 'https://git.ra1.intra.groupama.fr/hubgpat/hub-gan-pat-mobile/-/issues/12',
            author: { username: 'jdoe', name: 'Jane Doe' },
            assignees: [{ username: 'jdoe', name: 'Jane Doe' }],
            labels: ['bug'],
            created_at: '2026-10-10T09:00:00Z',
            updated_at: '2026-10-10T10:00:00Z',
            description: 'Fix crash',
            user_notes_count: 3,
          },
        ],
      } as Response;
    }
    if (urlStr.includes('/merge_requests?')) {
      return {
        ok: true,
        json: async () => [
          {
            iid: 34,
            title: 'Feature biometric auth',
            state: 'opened',
            web_url: 'https://git.ra1.intra.groupama.fr/hubgpat/hub-gan-pat-mobile/-/merge_requests/34',
            author: { username: 'jdoe', name: 'Jane Doe' },
            labels: ['feature'],
            source_branch: 'feat/bio',
            target_branch: 'develop',
            created_at: '2026-10-11T09:00:00Z',
            updated_at: '2026-10-11T10:00:00Z',
            description: 'Add FaceID',
          },
        ],
      } as Response;
    }
    if (urlStr.includes('/merge_requests/34/notes')) {
      return {
        ok: true,
        json: async () => [
          {
            id: 101,
            body: 'Reviewing this now',
            author: { username: 'jdoe', name: 'Jane Doe' },
            created_at: '2026-10-11T11:00:00Z',
            system: false,
          },
          {
            id: 102,
            body: 'Inline diff note',
            author: { username: 'GSE9999', name: 'DUPONT Jean' },
            created_at: '2026-10-11T12:00:00Z',
            system: false,
            type: 'DiffNote',
            position: {
              new_path: 'src/auth.ts',
              new_line: 42,
            },
          },
          {
            id: 103,
            body: 'marked this merge request as draft',
            system: true,
          },
        ],
      } as Response;
    }
    if (urlStr.includes('/merge_requests/34/raw_diff')) {
      return {
        ok: true,
        text: async () =>
          'diff --git a/src/auth.ts b/src/auth.ts\n--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1,3 +1,4 @@\n+// bio auth\n',
      } as Response;
    }
    if (urlStr.includes('/merge_requests/34')) {
      return {
        ok: true,
        json: async () => ({
          iid: 34,
          title: 'Feature biometric auth',
          state: 'opened',
          description: 'Add FaceID',
          source_branch: 'feat/bio',
          target_branch: 'develop',
          author: { username: 'jdoe', name: 'Jane Doe' },
        }),
      } as Response;
    }
    if (urlStr.includes('/issues/12/notes')) {
      return {
        ok: true,
        json: async () => [
          {
            id: 201,
            body: 'Investigating issue',
            author: { username: 'jdoe', name: 'Jane Doe' },
            created_at: '2026-10-10T12:00:00Z',
            system: false,
          },
        ],
      } as Response;
    }
    if (urlStr.includes('/issues/12')) {
      return {
        ok: true,
        json: async () => ({
          iid: 12,
          title: 'Crash on login',
          state: 'opened',
          description: 'Fix crash',
        }),
      } as Response;
    }
    return { ok: false, status: 404, statusText: 'Not Found' } as Response;
  };

  try {
    const issues = await fetchGitLabIssues(parsed, 'token');
    assert.equal(issues.length, 1);
    assert.equal(issues[0]?.author, 'Jane Doe');
    assert.deepEqual(issues[0]?.assignees, ['Jane Doe']);

    const pulls = await fetchGitLabPulls(parsed, 'token');
    assert.equal(pulls.length, 1);
    assert.equal(pulls[0]?.author, 'Jane Doe');

    const pullDetail = await fetchGitLabPullDetail(parsed, 34, 'token');
    assert.ok(pullDetail);
    assert.equal(pullDetail?.number, 34);
    assert.equal(pullDetail?.comments.length, 1);
    assert.equal(pullDetail?.comments[0]?.author, 'Jane Doe');
    assert.equal(pullDetail?.comments[0]?.body, 'Reviewing this now');
    assert.equal(pullDetail?.reviewComments.length, 1);
    assert.equal(pullDetail?.reviewComments[0]?.author, 'DUPONT Jean');
    assert.equal(pullDetail?.reviewComments[0]?.path, 'src/auth.ts');
    assert.equal(pullDetail?.reviewComments[0]?.line, 42);

    const pullDiff = await fetchGitLabPullDiff(parsed, 34, 'token');
    assert.ok(pullDiff.includes('diff --git a/src/auth.ts b/src/auth.ts'));

    const issueDetail = await fetchGitLabIssueDetail(parsed, 12, 'token');
    assert.ok(issueDetail);
    assert.equal(issueDetail?.number, 12);
    assert.equal(issueDetail?.comments.length, 1);
    assert.equal(issueDetail?.comments[0]?.author, 'Jane Doe');

    // Test GitProjectsAdapter pullDetail, pullDiff, issueDetail integration
    const adapter = new GitProjectsAdapter(() => [
      { id: 'app', name: 'Mobile', url: 'https://git.ra1.intra.groupama.fr/hubgpat/hub-gan-pat-mobile', token: 'token' },
    ]);
    const floor = { id: 'floor', dir: '/tmp' };
    const adPullDetail = await adapter.pullDetail(floor, 34);
    assert.ok(adPullDetail);
    assert.equal(adPullDetail?.number, 34);
    assert.equal(adPullDetail?.comments[0]?.author, 'Jane Doe');

    const adPullDiff = await adapter.pullDiff(floor, 34);
    assert.ok(adPullDiff?.includes('diff --git a/src/auth.ts b/src/auth.ts'));

    const adIssueDetail = await adapter.issueDetail(floor, 12);
    assert.ok(adIssueDetail);
    assert.equal(adIssueDetail?.number, 12);
    assert.equal(adIssueDetail?.comments[0]?.author, 'Jane Doe');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
