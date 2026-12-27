import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import type { GhComment, GhIssue, GhIssueDetail, GhLabel, GhPull, GhPullDetail, GhReviewComment } from './types.js';
import type { ParsedRepo } from './url.js';

const execFileP = promisify(execFile);

function parseLabels(raw: any[]): GhLabel[] {
  return (raw ?? []).map((l) => ({
    name: String(l.name ?? ''),
    color: l.color ? (l.color.startsWith('#') ? l.color : `#${l.color}`) : '#888888',
    description: l.description ? String(l.description) : undefined,
  }));
}

function resolveGitHubToken(token?: string): string | undefined {
  if (token && token.trim()) return token.trim();
  if (process.env.GITHUB_TOKEN && process.env.GITHUB_TOKEN.trim()) return process.env.GITHUB_TOKEN.trim();
  if (process.env.GH_TOKEN && process.env.GH_TOKEN.trim()) return process.env.GH_TOKEN.trim();
  try {
    const out = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
    const trimmed = out.trim();
    if (trimmed) return trimmed;
  } catch {
    // gh CLI not available or not logged in
  }
  return undefined;
}

async function fetchGitHubIssuesViaCli(owner: string, repo: string, projectName?: string): Promise<GhIssue[]> {
  try {
    const fields = 'number,title,state,url,author,labels,assignees,createdAt,updatedAt,body,comments';
    const { stdout } = await execFileP('gh', ['issue', 'list', '--repo', `${owner}/${repo}`, '--state', 'all', '--limit', '100', '--json', fields], {
      encoding: 'utf8',
      timeout: 5000,
    });
    const data = JSON.parse(stdout);
    if (!Array.isArray(data)) return [];
    const badgeColor = '#3b82f6';
    const tagLabel: GhLabel | null = projectName ? { name: projectName.toLowerCase(), color: badgeColor } : null;
    return data.map((item: any) => {
      const baseLabels = parseLabels(item.labels);
      const labels = tagLabel ? [tagLabel, ...baseLabels] : baseLabels;
      return {
        number: Number(item.number),
        title: String(item.title ?? ''),
        state: String(item.state ?? 'OPEN').toUpperCase(),
        url: String(item.url ?? `https://github.com/${owner}/${repo}/issues/${item.number}`),
        author: String(item.author?.login ?? ''),
        labels,
        assignees: Array.isArray(item.assignees) ? item.assignees.map((a: any) => String(a.login || a)) : [],
        createdAt: String(item.createdAt ?? new Date(0).toISOString()),
        updatedAt: String(item.updatedAt ?? new Date(0).toISOString()),
        body: String(item.body ?? '').slice(0, 4000),
        comments: typeof item.comments === 'number' ? item.comments : Array.isArray(item.comments) ? item.comments.length : 0,
      };
    });
  } catch (err) {
    console.error(`[git-projects] gh issue list fallback failed for ${owner}/${repo}:`, (err as Error).message);
    return [];
  }
}

async function fetchGitHubPullsViaCli(owner: string, repo: string, projectName?: string): Promise<GhPull[]> {
  try {
    const fields = 'number,title,state,isDraft,url,author,labels,reviewDecision,headRefName,baseRefName,createdAt,updatedAt,body';
    const { stdout } = await execFileP('gh', ['pr', 'list', '--repo', `${owner}/${repo}`, '--state', 'all', '--limit', '100', '--json', fields], {
      encoding: 'utf8',
      timeout: 5000,
    });
    const data = JSON.parse(stdout);
    if (!Array.isArray(data)) return [];
    const badgeColor = '#3b82f6';
    const tagLabel: GhLabel | null = projectName ? { name: projectName.toLowerCase(), color: badgeColor } : null;
    return data.map((item: any) => {
      const baseLabels = parseLabels(item.labels);
      const labels = tagLabel ? [tagLabel, ...baseLabels] : baseLabels;
      return {
        number: Number(item.number),
        title: String(item.title ?? ''),
        state: String(item.state ?? 'OPEN').toUpperCase(),
        isDraft: Boolean(item.isDraft),
        url: String(item.url ?? `https://github.com/${owner}/${repo}/pull/${item.number}`),
        author: String(item.author?.login ?? ''),
        labels,
        reviewDecision: String(item.reviewDecision ?? ''),
        headRefName: String(item.headRefName ?? ''),
        baseRefName: String(item.baseRefName ?? ''),
        createdAt: String(item.createdAt ?? new Date(0).toISOString()),
        updatedAt: String(item.updatedAt ?? new Date(0).toISOString()),
        additions: 0,
        deletions: 0,
        checks: 'none',
        body: String(item.body ?? '').slice(0, 4000),
        closes: [],
      };
    });
  } catch (err) {
    console.error(`[git-projects] gh pr list fallback failed for ${owner}/${repo}:`, (err as Error).message);
    return [];
  }
}

export async function fetchGitHubIssues(
  parsed: ParsedRepo,
  token?: string,
  projectName?: string,
  color?: string,
): Promise<GhIssue[]> {
  const { apiBase, owner, repo } = parsed;
  if (!owner || !repo) return [];

  const effectiveToken = resolveGitHubToken(token);
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github.v3+json',
    'User-Agent': 'agent-office-plugin-git-projects',
  };
  if (effectiveToken) headers.Authorization = `Bearer ${effectiveToken}`;

  try {
    const res = await fetch(`${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=all&per_page=100`, { headers });
    if (!res.ok) {
      console.warn(`[git-projects] GitHub API fetch failed (${res.status} ${res.statusText}) for ${owner}/${repo}, trying gh CLI fallback`);
      return await fetchGitHubIssuesViaCli(owner, repo, projectName);
    }

    const data = (await res.json()) as any[];
    if (!Array.isArray(data)) {
      return await fetchGitHubIssuesViaCli(owner, repo, projectName);
    }

    const badgeColor = color || '#3b82f6';
    const tagLabel: GhLabel | null = projectName ? { name: projectName.toLowerCase(), color: badgeColor } : null;

    const issues: GhIssue[] = [];
    for (const item of data) {
      if (item.pull_request) continue;
      const baseLabels = parseLabels(item.labels);
      const labels = tagLabel ? [tagLabel, ...baseLabels] : baseLabels;

      issues.push({
        number: Number(item.number),
        title: String(item.title ?? ''),
        state: String(item.state ?? 'open').toUpperCase(),
        url: String(item.html_url ?? ''),
        author: String(item.user?.login ?? ''),
        labels,
        color: badgeColor,
        assignees: Array.isArray(item.assignees) ? item.assignees.map((a: any) => String(a.login)) : [],
        createdAt: String(item.created_at ?? new Date(0).toISOString()),
        updatedAt: String(item.updated_at ?? new Date(0).toISOString()),
        body: String(item.body ?? '').slice(0, 4000),
        comments: Number(item.comments ?? 0),
      });
    }

    return issues;
  } catch (err) {
    console.warn(`[git-projects] GitHub fetch error for ${owner}/${repo}: ${(err as Error).message}, trying gh CLI fallback`);
    return await fetchGitHubIssuesViaCli(owner, repo, projectName);
  }
}

export async function fetchGitHubPulls(
  parsed: ParsedRepo,
  token?: string,
  projectName?: string,
  color?: string,
): Promise<GhPull[]> {
  const { apiBase, owner, repo } = parsed;
  if (!owner || !repo) return [];

  const effectiveToken = resolveGitHubToken(token);
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github.v3+json',
    'User-Agent': 'agent-office-plugin-git-projects',
  };
  if (effectiveToken) headers.Authorization = `Bearer ${effectiveToken}`;

  try {
    const res = await fetch(`${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=all&per_page=100`, { headers });
    if (!res.ok) {
      console.warn(`[git-projects] GitHub API fetch failed (${res.status} ${res.statusText}) for ${owner}/${repo}, trying gh CLI fallback`);
      return await fetchGitHubPullsViaCli(owner, repo, projectName);
    }

    const data = (await res.json()) as any[];
    if (!Array.isArray(data)) {
      return await fetchGitHubPullsViaCli(owner, repo, projectName);
    }

    const badgeColor = color || '#3b82f6';
    const tagLabel: GhLabel | null = projectName ? { name: projectName.toLowerCase(), color: badgeColor } : null;

    const pulls: GhPull[] = [];
    for (const item of data) {
      const baseLabels = parseLabels(item.labels);
      const labels = tagLabel ? [tagLabel, ...baseLabels] : baseLabels;
      const state = item.merged_at ? 'MERGED' : String(item.state ?? 'open').toUpperCase();

      pulls.push({
        number: Number(item.number),
        title: String(item.title ?? ''),
        state,
        isDraft: Boolean(item.draft),
        url: String(item.html_url ?? ''),
        author: String(item.user?.login ?? ''),
        labels,
        color: badgeColor,
        reviewDecision: '',
        headRefName: String(item.head?.ref ?? ''),
        baseRefName: String(item.base?.ref ?? ''),
        createdAt: String(item.created_at ?? new Date(0).toISOString()),
        updatedAt: String(item.updated_at ?? new Date(0).toISOString()),
        additions: 0,
        deletions: 0,
        checks: 'none',
        body: String(item.body ?? '').slice(0, 4000),
        closes: [],
      });
    }

    return pulls;
  } catch (err) {
    console.warn(`[git-projects] GitHub pulls fetch error for ${owner}/${repo}: ${(err as Error).message}, trying gh CLI fallback`);
    return await fetchGitHubPullsViaCli(owner, repo, projectName);
  }
}

export async function fetchGitHubPullDiff(
  parsed: ParsedRepo,
  pullNumber: number,
  token?: string,
): Promise<string> {
  const { apiBase, owner, repo } = parsed;
  if (!owner || !repo) return '';

  const effectiveToken = resolveGitHubToken(token);
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github.v3.diff',
    'User-Agent': 'agent-office-plugin-git-projects',
  };
  if (effectiveToken) headers.Authorization = `Bearer ${effectiveToken}`;

  try {
    const res = await fetch(`${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}`, { headers });
    if (res.ok) {
      return await res.text();
    }
  } catch {
    // fallback to CLI
  }

  try {
    const { stdout } = await execFileP('gh', ['pr', 'diff', String(pullNumber), '--repo', `${owner}/${repo}`, '--color', 'never'], {
      encoding: 'utf8',
      timeout: 10000,
    });
    return stdout;
  } catch (err) {
    console.error(`[git-projects] gh pr diff failed for ${owner}/${repo} #${pullNumber}:`, (err as Error).message);
    return '';
  }
}

export async function fetchGitHubPullDetail(
  parsed: ParsedRepo,
  pullNumber: number,
  token?: string,
  me?: string,
): Promise<GhPullDetail | null> {
  const { apiBase, owner, repo } = parsed;
  if (!owner || !repo) return null;

  const effectiveToken = resolveGitHubToken(token);
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github.v3+json',
    'User-Agent': 'agent-office-plugin-git-projects',
  };
  if (effectiveToken) headers.Authorization = `Bearer ${effectiveToken}`;

  try {
    const [prRes, commentsRes, reviewCommentsRes] = await Promise.all([
      fetch(`${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}`, { headers }),
      fetch(`${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${pullNumber}/comments?per_page=100`, { headers }),
      fetch(`${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}/comments?per_page=100`, { headers }),
    ]);

    if (!prRes.ok) return null;
    const p = ((await prRes.json()) as any) || {};
    const rawComments = commentsRes.ok ? ((await commentsRes.json()) as any[]) : [];
    const rawReviewComments = reviewCommentsRes.ok ? ((await reviewCommentsRes.json()) as any[]) : [];

    const comments: GhComment[] = (Array.isArray(rawComments) ? rawComments : []).map((c: any) => ({
      id: String(c.id),
      author: String(c.user?.login ?? 'ghost'),
      body: String(c.body ?? ''),
      createdAt: String(c.created_at ?? ''),
      url: c.html_url,
    }));

    const reviewComments: GhReviewComment[] = (Array.isArray(rawReviewComments) ? rawReviewComments : []).map((c: any) => ({
      id: Number(c.id),
      replyTo: c.in_reply_to_id ? Number(c.in_reply_to_id) : undefined,
      author: String(c.user?.login ?? 'ghost'),
      body: String(c.body ?? ''),
      createdAt: String(c.created_at ?? ''),
      url: String(c.html_url ?? ''),
      path: String(c.path ?? ''),
      line: c.line ?? c.original_line ?? null,
      side: c.side === 'LEFT' ? 'LEFT' : 'RIGHT',
      diffHunk: typeof c.diff_hunk === 'string' ? c.diff_hunk : undefined,
    }));

    return {
      number: pullNumber,
      body: String(p.body ?? ''),
      state: p.merged_at ? 'MERGED' : String(p.state ?? 'open').toUpperCase(),
      isDraft: Boolean(p.draft),
      reviewDecision: '',
      headRefName: String(p.head?.ref ?? ''),
      baseRefName: String(p.base?.ref ?? ''),
      mergeable: p.mergeable === true ? 'MERGEABLE' : p.mergeable === false ? 'CONFLICTING' : 'UNKNOWN',
      mergeStateStatus: String(p.mergeable_state ?? 'UNKNOWN').toUpperCase(),
      commits: Number(p.commits ?? 1),
      comments,
      reviews: [],
      reviewComments,
      checks: [],
      repo: {
        nameWithOwner: `${owner}/${repo}`,
        methods: ['squash', 'merge', 'rebase'],
      },
      viewer: me ?? '',
    };
  } catch (err) {
    console.error(`[git-projects] fetchGitHubPullDetail failed for ${owner}/${repo} #${pullNumber}:`, (err as Error).message);
    return null;
  }
}

export async function fetchGitHubIssueDetail(
  parsed: ParsedRepo,
  issueNumber: number,
  token?: string,
  me?: string,
): Promise<GhIssueDetail | null> {
  const { apiBase, owner, repo } = parsed;
  if (!owner || !repo) return null;

  const effectiveToken = resolveGitHubToken(token);
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github.v3+json',
    'User-Agent': 'agent-office-plugin-git-projects',
  };
  if (effectiveToken) headers.Authorization = `Bearer ${effectiveToken}`;

  try {
    const [issueRes, commentsRes] = await Promise.all([
      fetch(`${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}`, { headers }),
      fetch(`${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}/comments?per_page=100`, { headers }),
    ]);

    if (!issueRes.ok) return null;
    const issue = ((await issueRes.json()) as any) || {};
    const rawComments = commentsRes.ok ? ((await commentsRes.json()) as any[]) : [];

    const comments: GhComment[] = (Array.isArray(rawComments) ? rawComments : []).map((c: any) => ({
      id: String(c.id),
      author: String(c.user?.login ?? 'ghost'),
      body: String(c.body ?? ''),
      createdAt: String(c.created_at ?? ''),
      url: c.html_url,
    }));

    return {
      number: issueNumber,
      state: String(issue.state ?? 'open').toUpperCase(),
      body: String(issue.body ?? ''),
      comments,
      viewer: me ?? '',
    };
  } catch (err) {
    console.error(`[git-projects] fetchGitHubIssueDetail failed for ${owner}/${repo} #${issueNumber}:`, (err as Error).message);
    return null;
  }
}
