import http from 'node:http';
import https from 'node:https';
import type { GhComment, GhIssue, GhIssueDetail, GhLabel, GhPull, GhPullDetail, GhReviewComment } from './types.js';
import type { ParsedRepo } from './url.js';

/**
 * Corporate/self-signed GitLab instances need certificate verification turned
 * off, but that must be an explicit opt-in: silently downgrading TLS for every
 * request would leak the user's private token to any attacker able to break
 * the connection. Set GITLAB_INSECURE_TLS=1 (or point NODE_EXTRA_CA_CERTS at
 * your CA, which keeps verification on).
 */
const insecureTlsEnabled = /^(1|true|yes)$/i.test(process.env['GITLAB_INSECURE_TLS']?.trim() ?? '');
let insecureAgent: https.Agent | undefined;
function getInsecureAgent(): https.Agent | undefined {
  if (!insecureTlsEnabled) return undefined;
  insecureAgent ??= new https.Agent({ rejectUnauthorized: false });
  return insecureAgent;
}

/**
 * Single request path shared by the JSON and text helpers. `fetch` is tried
 * first; the node:https fallback only exists for the opted-in insecure-TLS
 * case, where fetch cannot be told to skip certificate verification.
 */
async function requestRaw(
  urlStr: string,
  headers: Record<string, string>,
): Promise<{ status: number; statusText: string; body: string } | null> {
  try {
    const res = await fetch(urlStr, { headers });
    // Some callers (and tests) hand us a minimal Response-like object that
    // only implements json(); normalize both shapes to a text body.
    const body =
      typeof (res as { text?: unknown }).text === 'function'
        ? await res.text()
        : JSON.stringify(await res.json());
    return { status: res.status, statusText: res.statusText, body };
  } catch (fetchErr) {
    const agent = getInsecureAgent();
    if (!agent) {
      console.error(`[git-projects] GitLab request failed for ${urlStr}:`, (fetchErr as Error).message);
      return null;
    }
    try {
      return await new Promise<{ status: number; statusText: string; body: string } | null>((resolve, reject) => {
        const u = new URL(urlStr);
        const mod = u.protocol === 'http:' ? http : https;
        const req = mod.request(u, { headers, agent: u.protocol === 'https:' ? agent : undefined }, (res) => {
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, statusText: res.statusMessage ?? '', body }),
          );
        });
        req.on('error', reject);
        req.end();
      });
    } catch (fallbackErr) {
      console.error(`[git-projects] GitLab request failed for ${urlStr}:`, (fallbackErr as Error).message);
      return null;
    }
  }
}

async function gitlabRequest<T>(urlStr: string, headers: Record<string, string>): Promise<T | null> {
  const res = await requestRaw(urlStr, headers);
  if (!res) return null;
  if (res.status < 200 || res.status >= 300) {
    console.warn(`[git-projects] GitLab API returned ${res.status} ${res.statusText} for ${urlStr}`);
    return null;
  }
  try {
    return JSON.parse(res.body) as T;
  } catch (e) {
    console.error(`[git-projects] GitLab response was not JSON for ${urlStr}:`, (e as Error).message);
    return null;
  }
}

async function gitlabRequestText(urlStr: string, headers: Record<string, string>): Promise<string | null> {
  const res = await requestRaw(urlStr, headers);
  if (!res) return null;
  if (res.status < 200 || res.status >= 300) {
    console.warn(`[git-projects] GitLab text request returned ${res.status} for ${urlStr}`);
    return null;
  }
  return res.body;
}

function parseGitLabLabels(raw: any[]): GhLabel[] {
  return (raw ?? []).map((l) => {
    if (typeof l === 'string') {
      return { name: l, color: '#e24329' };
    }
    return {
      name: String(l.name ?? ''),
      color: l.color ? (l.color.startsWith('#') ? l.color : `#${l.color}`) : '#e24329',
      description: l.description ? String(l.description) : undefined,
    };
  });
}

export function formatGitLabChangesToDiff(changes: any[]): string {
  const hunks: string[] = [];
  for (const c of changes) {
    const oldPath = c.old_path || c.new_path;
    const newPath = c.new_path || c.old_path;
    hunks.push(`diff --git a/${oldPath} b/${newPath}`);
    if (c.new_file) {
      hunks.push(`new file mode ${c.b_mode || '100644'}`);
      hunks.push('--- /dev/null');
      hunks.push(`+++ b/${newPath}`);
    } else if (c.deleted_file) {
      hunks.push(`deleted file mode ${c.a_mode || '100644'}`);
      hunks.push(`--- a/${oldPath}`);
      hunks.push('+++ /dev/null');
    } else if (c.renamed_file) {
      hunks.push(`rename from ${oldPath}`);
      hunks.push(`rename to ${newPath}`);
      hunks.push(`--- a/${oldPath}`);
      hunks.push(`+++ b/${newPath}`);
    } else {
      hunks.push(`--- a/${oldPath}`);
      hunks.push(`+++ b/${newPath}`);
    }
    if (c.diff) {
      hunks.push(c.diff);
    }
  }
  return hunks.join('\n');
}

export async function fetchGitLabIssues(
  parsed: ParsedRepo,
  token?: string,
  projectName?: string,
  color?: string,
): Promise<GhIssue[]> {
  const { apiBase, encodedPath } = parsed;
  if (!encodedPath) return [];

  const headers: Record<string, string> = {
    'User-Agent': 'agent-office-plugin-git-projects',
  };
  const effectiveToken = token?.trim() || process.env.GITLAB_TOKEN?.trim() || process.env.GL_TOKEN?.trim();
  if (effectiveToken) {
    headers['PRIVATE-TOKEN'] = effectiveToken;
  }

  const data = await gitlabRequest<any[]>(`${apiBase}/projects/${encodedPath}/issues?scope=all&per_page=100`, headers);
  if (!data || !Array.isArray(data)) return [];

  const badgeColor = color || '#fc6d26';
  const tagLabel: GhLabel | null = projectName ? { name: projectName.toLowerCase(), color: badgeColor } : null;

  const issues: GhIssue[] = [];
  for (const item of data) {
    const baseLabels = parseGitLabLabels(item.labels);
    const labels = tagLabel ? [tagLabel, ...baseLabels] : baseLabels;
    const isClosed = item.state === 'closed';

    issues.push({
      number: Number(item.iid ?? item.id),
      title: String(item.title ?? ''),
      state: isClosed ? 'CLOSED' : 'OPEN',
      url: String(item.web_url ?? ''),
      author: String(item.author?.name || item.author?.username || ''),
      labels,
      color: badgeColor,
      assignees: Array.isArray(item.assignees) ? item.assignees.map((a: any) => String(a.name || a.username)) : [],
      createdAt: String(item.created_at ?? new Date(0).toISOString()),
      updatedAt: String(item.updated_at ?? new Date(0).toISOString()),
      body: String(item.description ?? '').slice(0, 4000),
      comments: Number(item.user_notes_count ?? 0),
    });
  }

  return issues;
}

export async function fetchGitLabPulls(
  parsed: ParsedRepo,
  token?: string,
  projectName?: string,
  color?: string,
): Promise<GhPull[]> {
  const { apiBase, encodedPath } = parsed;
  if (!encodedPath) return [];

  const headers: Record<string, string> = {
    'User-Agent': 'agent-office-plugin-git-projects',
  };
  const effectiveToken = token?.trim() || process.env.GITLAB_TOKEN?.trim() || process.env.GL_TOKEN?.trim();
  if (effectiveToken) {
    headers['PRIVATE-TOKEN'] = effectiveToken;
  }

  const data = await gitlabRequest<any[]>(`${apiBase}/projects/${encodedPath}/merge_requests?scope=all&per_page=100`, headers);
  if (!data || !Array.isArray(data)) return [];

  const badgeColor = color || '#fc6d26';
  const tagLabel: GhLabel | null = projectName ? { name: projectName.toLowerCase(), color: badgeColor } : null;

  const pulls: GhPull[] = [];
  for (const item of data) {
    const baseLabels = parseGitLabLabels(item.labels);
    const labels = tagLabel ? [tagLabel, ...baseLabels] : baseLabels;
    const state = item.state === 'merged' ? 'MERGED' : item.state === 'opened' ? 'OPEN' : 'CLOSED';
    const isDraft = Boolean(
      item.draft || item.work_in_progress || (typeof item.title === 'string' && (item.title.startsWith('Draft:') || item.title.startsWith('WIP:'))),
    );

    let checks: GhPull['checks'] = 'none';
    if (item.head_pipeline?.status) {
      const ps = String(item.head_pipeline.status).toLowerCase();
      if (ps === 'success') checks = 'pass';
      else if (['failed', 'canceled'].includes(ps)) checks = 'fail';
      else if (['running', 'pending'].includes(ps)) checks = 'pending';
    }

    pulls.push({
      number: Number(item.iid ?? item.id),
      title: String(item.title ?? ''),
      state,
      isDraft,
      url: String(item.web_url ?? ''),
      author: String(item.author?.name || item.author?.username || ''),
      labels,
      color: badgeColor,
      reviewDecision: item.approved ? 'APPROVED' : '',
      headRefName: String(item.source_branch ?? ''),
      baseRefName: String(item.target_branch ?? ''),
      createdAt: String(item.created_at ?? new Date(0).toISOString()),
      updatedAt: String(item.updated_at ?? new Date(0).toISOString()),
      additions: 0,
      deletions: 0,
      checks,
      body: String(item.description ?? '').slice(0, 4000),
      closes: [],
    });
  }

  return pulls;
}

export async function fetchGitLabPullDetail(
  parsed: ParsedRepo,
  mrIid: number,
  token?: string,
  me?: string,
): Promise<GhPullDetail | null> {
  const { apiBase, encodedPath } = parsed;
  if (!encodedPath) return null;

  const headers: Record<string, string> = {
    'User-Agent': 'agent-office-plugin-git-projects',
  };
  const effectiveToken = token?.trim() || process.env.GITLAB_TOKEN?.trim() || process.env.GL_TOKEN?.trim();
  if (effectiveToken) {
    headers['PRIVATE-TOKEN'] = effectiveToken;
  }

  const [mr, notes] = await Promise.all([
    gitlabRequest<any>(`${apiBase}/projects/${encodedPath}/merge_requests/${mrIid}`, headers),
    gitlabRequest<any[]>(`${apiBase}/projects/${encodedPath}/merge_requests/${mrIid}/notes?per_page=100&sort=asc`, headers),
  ]);
  if (!mr) return null;

  const comments: GhComment[] = [];
  const reviewComments: GhReviewComment[] = [];

  for (const note of notes || []) {
    if (note.system) continue;
    const author = String(note.author?.name || note.author?.username || 'ghost');
    if (note.type === 'DiffNote' || note.position) {
      reviewComments.push({
        id: Number(note.id),
        replyTo: undefined,
        author,
        body: String(note.body ?? ''),
        createdAt: String(note.created_at ?? ''),
        url: `${mr.web_url}#note_${note.id}`,
        path: String(note.position?.new_path || note.position?.old_path || ''),
        line: note.position?.new_line ?? note.position?.old_line ?? null,
        side: note.position?.old_line ? 'LEFT' : 'RIGHT',
      });
    } else {
      comments.push({
        id: String(note.id),
        author,
        body: String(note.body ?? ''),
        createdAt: String(note.created_at ?? ''),
        url: `${mr.web_url}#note_${note.id}`,
      });
    }
  }

  let checks: GhPullDetail['checks'] = [];
  if (mr.head_pipeline?.status) {
    const ps = String(mr.head_pipeline.status).toLowerCase();
    let state: 'pass' | 'fail' | 'pending' = 'pending';
    if (ps === 'success') state = 'pass';
    else if (['failed', 'canceled'].includes(ps)) state = 'fail';
    checks = [{ name: 'GitLab CI', state, url: mr.head_pipeline.web_url }];
  }

  const state = mr.state === 'merged' ? 'MERGED' : mr.state === 'opened' ? 'OPEN' : 'CLOSED';
  const isDraft = Boolean(
    mr.draft || mr.work_in_progress || (typeof mr.title === 'string' && (mr.title.startsWith('Draft:') || mr.title.startsWith('WIP:'))),
  );

  return {
    number: mrIid,
    body: String(mr.description ?? ''),
    state,
    isDraft,
    reviewDecision: mr.approved ? 'APPROVED' : '',
    headRefName: String(mr.source_branch ?? ''),
    baseRefName: String(mr.target_branch ?? ''),
    mergeable: mr.has_conflicts ? 'CONFLICTING' : mr.merge_status === 'can_be_merged' ? 'MERGEABLE' : 'UNKNOWN',
    mergeStateStatus: mr.has_conflicts ? 'DIRTY' : 'CLEAN',
    commits: Number(mr.commits_count ?? 1),
    comments,
    reviews: [],
    reviewComments,
    checks,
    repo: {
      nameWithOwner: parsed.projectPath || 'project',
      methods: ['merge', 'squash'],
    },
    viewer: me ?? '',
  };
}

export async function fetchGitLabPullDiff(
  parsed: ParsedRepo,
  mrIid: number,
  token?: string,
): Promise<string> {
  const { apiBase, encodedPath } = parsed;
  if (!encodedPath) return '';

  const headers: Record<string, string> = {
    'User-Agent': 'agent-office-plugin-git-projects',
  };
  const effectiveToken = token?.trim() || process.env.GITLAB_TOKEN?.trim() || process.env.GL_TOKEN?.trim();
  if (effectiveToken) {
    headers['PRIVATE-TOKEN'] = effectiveToken;
  }

  const rawDiff = await gitlabRequestText(`${apiBase}/projects/${encodedPath}/merge_requests/${mrIid}/raw_diff`, headers);
  if (rawDiff && rawDiff.trim().length > 0) {
    return rawDiff;
  }

  const data = await gitlabRequest<any>(`${apiBase}/projects/${encodedPath}/merge_requests/${mrIid}/changes`, headers);
  if (data?.changes && Array.isArray(data.changes)) {
    return formatGitLabChangesToDiff(data.changes);
  }

  return '';
}

export async function fetchGitLabIssueDetail(
  parsed: ParsedRepo,
  issueIid: number,
  token?: string,
  me?: string,
): Promise<GhIssueDetail | null> {
  const { apiBase, encodedPath } = parsed;
  if (!encodedPath) return null;

  const headers: Record<string, string> = {
    'User-Agent': 'agent-office-plugin-git-projects',
  };
  const effectiveToken = token?.trim() || process.env.GITLAB_TOKEN?.trim() || process.env.GL_TOKEN?.trim();
  if (effectiveToken) {
    headers['PRIVATE-TOKEN'] = effectiveToken;
  }

  const [issue, notes] = await Promise.all([
    gitlabRequest<any>(`${apiBase}/projects/${encodedPath}/issues/${issueIid}`, headers),
    gitlabRequest<any[]>(`${apiBase}/projects/${encodedPath}/issues/${issueIid}/notes?per_page=100&sort=asc`, headers),
  ]);
  if (!issue) return null;

  const comments: GhComment[] = (notes || [])
    .filter((n: any) => !n.system)
    .map((n: any) => ({
      id: String(n.id),
      author: String(n.author?.name || n.author?.username || 'ghost'),
      body: String(n.body ?? ''),
      createdAt: String(n.created_at ?? ''),
      url: `${issue.web_url}#note_${n.id}`,
    }));

  return {
    number: issueIid,
    state: issue.state === 'closed' ? 'CLOSED' : 'OPEN',
    body: String(issue.description ?? ''),
    comments,
    viewer: me ?? '',
  };
}
