import { adfToMarkdown } from './adf.js';
import type { AdfMediaResolver } from './adf.js';
import { jiraFetch } from './http.js';
import type { BoardAttachment, BoardCard, BoardCardDetail } from '../../shared/protocol.js';
import type { JiraConfig } from './types.js';
import { parseJiraBoardUrl } from './url.js';

export function getAuthHeader(email?: string, token?: string): string | undefined {
  if (!token) return undefined;
  if (email && email.trim()) {
    const creds = `${email.trim()}:${token.trim()}`;
    return `Basic ${Buffer.from(creds).toString('base64')}`;
  }
  return `Bearer ${token.trim()}`;
}

export interface JiraBoardData {
  cards: BoardCard[];
  columns: string[];
}

export async function fetchJiraBoardData(config: JiraConfig): Promise<JiraBoardData> {
  const parsed = parseJiraBoardUrl(config.boardUrl);
  if (!parsed) throw new Error(`Invalid Jira board URL: "${config.boardUrl}"`);

  const origin = parsed.origin;
  const auth = getAuthHeader(config.email, config.apiToken);
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (auth) headers['Authorization'] = auth;

  const statusToCol = new Map<string, string>();
  const columns: string[] = [];

  // 1. Fetch column configuration if boardId is available
  if (parsed.boardId) {
    try {
      const configUrl = `${origin}/rest/agile/1.0/board/${parsed.boardId}/configuration`;
      const configRes = await jiraFetch(configUrl, { headers });
      if (configRes.ok) {
        const bConfig = await configRes.json();
        const rawCols = bConfig.columnConfig?.columns;
        if (Array.isArray(rawCols)) {
          for (const col of rawCols) {
            columns.push(col.name);
            if (Array.isArray(col.statuses)) {
              for (const s of col.statuses) {
                if (s.id) statusToCol.set(String(s.id), col.name);
                if (s.name) statusToCol.set(s.name.toLowerCase(), col.name);
              }
            }
          }
        }
      } else if (configRes.status === 401 || configRes.status === 403) {
        throw new Error(`Jira authentication failed (${configRes.status}): Please check your email and API token.`);
      }
    } catch (err) {
      if ((err as Error).message.includes('authentication failed')) throw err;
    }
  }

  let issuesRaw: any[] = [];

  // 2. If boardId is available, check for active sprints first (Scrum board)
  if (parsed.boardId) {
    try {
      const sprintsUrl = `${origin}/rest/agile/1.0/board/${parsed.boardId}/sprint?state=active`;
      const sprintsRes = await jiraFetch(sprintsUrl, { headers });
      if (sprintsRes.ok) {
        const sprintsData = await sprintsRes.json();
        if (Array.isArray(sprintsData.values) && sprintsData.values.length > 0) {
          for (const sp of sprintsData.values) {
            const spIssuesUrl = `${origin}/rest/agile/1.0/sprint/${sp.id}/issue?maxResults=100`;
            const spIssuesRes = await jiraFetch(spIssuesUrl, { headers });
            if (spIssuesRes.ok) {
              const spData = await spIssuesRes.json();
              if (Array.isArray(spData.issues)) {
                issuesRaw.push(...spData.issues);
              }
            }
          }
        }
      }
    } catch {
      // Fall through
    }

    // 3. If no sprint issues (Kanban board or no active sprint), fetch board issues
    if (!issuesRaw.length) {
      try {
        const agileUrl = `${origin}/rest/agile/1.0/board/${parsed.boardId}/issue?maxResults=100`;
        const res = await jiraFetch(agileUrl, { headers });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.issues)) {
            issuesRaw = data.issues;
          }
        } else if (res.status === 401 || res.status === 403) {
          throw new Error(`Jira authentication failed (${res.status}): Please check your email and API token.`);
        }
      } catch (err) {
        if ((err as Error).message.includes('authentication failed')) throw err;
      }
    }
  }

  // 4. Fallback to Search API (JQL)
  if (!issuesRaw.length) {
    let jql = config.jql?.trim();
    if (!jql) {
      if (parsed.projectKey) {
        jql = `project = "${parsed.projectKey}" ORDER BY updated DESC`;
      } else {
        jql = 'ORDER BY updated DESC';
      }
    }

    const jqlSearchUrl = `${origin}/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=50`;
    let res = await jiraFetch(jqlSearchUrl, { headers });
    if (!res.ok && res.status !== 401 && res.status !== 403) {
      const v2Url = `${origin}/rest/api/2/search?jql=${encodeURIComponent(jql)}&maxResults=50`;
      res = await jiraFetch(v2Url, { headers });
    }

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new Error(`Jira authentication failed (${res.status}): Please check your email and API token.`);
      }
      const errText = await res.text().catch(() => res.statusText);
      throw new Error(`Jira API request failed (${res.status}): ${errText}`);
    }

    const data = await res.json();
    if (Array.isArray(data.issues)) {
      issuesRaw = data.issues;
    }
  }

  // Deduplicate issues by key
  const seen = new Set<string>();
  const uniqueIssues = issuesRaw.filter((it) => {
    if (!it.key || seen.has(it.key)) return false;
    seen.add(it.key);
    return true;
  });

  // Map to cards and determine column
  const cards: BoardCard[] = [];
  for (const it of uniqueIssues) {
    const sId = it.fields?.status?.id ? String(it.fields.status.id) : '';
    const sName = it.fields?.status?.name || '';
    const colName =
      (sId && statusToCol.get(sId)) ||
      (sName && statusToCol.get(sName.toLowerCase())) ||
      sName ||
      'To Do';

    // If board has defined columns and this issue's status is NOT mapped to any column on the board, skip it
    if (columns.length > 0 && sId && !statusToCol.has(sId) && !statusToCol.has(sName.toLowerCase())) {
      continue;
    }

    const card = mapJiraIssueToCard(origin, it, colName);
    cards.push(card);
  }

  if (columns.length > 0) {
    const colIndex = new Map(columns.map((c, i) => [c.toLowerCase(), i]));
    cards.sort((a, b) => {
      const ia = colIndex.get((a.column || '').toLowerCase()) ?? 999;
      const ib = colIndex.get((b.column || '').toLowerCase()) ?? 999;
      return ia - ib;
    });
  }

  return {
    cards,
    columns: columns.length > 0 ? columns : [...new Set(cards.map((c) => c.column || 'Items'))],
  };
}

export async function fetchJiraBoardIssues(config: JiraConfig): Promise<BoardCard[]> {
  const data = await fetchJiraBoardData(config);
  return data.cards;
}

export async function fetchJiraIssueDetail(
  config: JiraConfig,
  issueKey: string,
  floorId?: string,
): Promise<BoardCardDetail | null> {
  const parsed = parseJiraBoardUrl(config.boardUrl);
  if (!parsed) return null;

  const origin = parsed.origin;
  const auth = getAuthHeader(config.email, config.apiToken);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (auth) headers['Authorization'] = auth;

  let res = await jiraFetch(`${origin}/rest/api/3/issue/${encodeURIComponent(issueKey)}`, { headers });
  if (!res.ok && res.status !== 401 && res.status !== 403) {
    res = await jiraFetch(`${origin}/rest/api/2/issue/${encodeURIComponent(issueKey)}`, { headers });
  }

  if (!res.ok) return null;
  const raw = await res.json();

  const attachments: BoardAttachment[] = [];
  if (Array.isArray(raw.fields?.attachment)) {
    for (const a of raw.fields.attachment) {
      if (!a?.id) continue;
      attachments.push({
        id: String(a.id),
        filename: String(a.filename || 'attachment'),
        mimeType: a.mimeType ? String(a.mimeType) : undefined,
        size: typeof a.size === 'number' ? a.size : undefined,
        createdAt: a.created,
        author: a.author?.displayName || a.author?.name,
        url: a.content ? String(a.content) : undefined,
        src: attachmentUrl(String(a.id), floorId),
      });
    }
  }

  const mediaResolver: AdfMediaResolver = {
    mediaUrl: (m) => {
      const byName = m.filename ? attachments.find((a) => a.filename === m.filename) : undefined;
      const byId = m.id ? attachments.find((a) => a.id === m.id) : undefined;
      const found = byName || byId;
      return found ? found.src : undefined;
    },
  };

  const card = mapJiraIssueToCard(origin, raw, undefined, mediaResolver);

  const commentsList: Array<{ author: string; avatarUrl?: string; body: string; createdAt: string }> = [];
  const comments = raw.fields?.comment?.comments;
  if (Array.isArray(comments)) {
    for (const c of comments) {
      const cAvatar =
        c.author?.avatarUrls?.['24x24'] ||
        c.author?.avatarUrls?.['32x32'] ||
        c.author?.avatarUrls?.['48x48'];
      commentsList.push({
        author: c.author?.displayName || c.author?.name || 'User',
        avatarUrl: cAvatar,
        body: adfToMarkdown(c.body, mediaResolver),
        createdAt: c.created || '',
      });
    }
  }

  return {
    ...card,
    commentsList,
    attachments,
  };
}

/** Office URL that serves a Jira issue attachment, so pictures render without a Jira session. */
export function attachmentUrl(id: string, floorId?: string): string {
  const floor = floorId ? `&floor=${encodeURIComponent(floorId)}` : '';
  return `/api/boards/attachment?board=jira&id=${encodeURIComponent(id)}${floor}`;
}

/** Downloads an issue attachment's bytes from Jira (with the board's credentials). */
export async function fetchJiraAttachment(
  config: JiraConfig,
  attachmentId: string,
): Promise<{ type: string; body: Buffer } | null> {
  const parsed = parseJiraBoardUrl(config.boardUrl);
  if (!parsed) return null;
  const auth = getAuthHeader(config.email, config.apiToken);
  const headers: Record<string, string> = { Accept: '*/*' };
  if (auth) headers['Authorization'] = auth;

  const id = encodeURIComponent(attachmentId);
  let res = await jiraFetch(`${parsed.origin}/rest/api/3/attachment/content/${id}`, { headers });
  if (!res.ok && res.status !== 401 && res.status !== 403) {
    res = await jiraFetch(`${parsed.origin}/rest/api/2/attachment/content/${id}`, { headers });
  }
  if (!res.ok) return null;
  const body = await res.bytes();
  const type = (res.header('content-type') || '').split(';')[0].trim() || 'application/octet-stream';
  return { type, body };
}

function mapJiraIssueToCard(
  origin: string,
  it: any,
  assignedColumn?: string,
  media?: AdfMediaResolver,
): BoardCard {
  const f = it.fields || {};
  const statusCat = f.status?.statusCategory?.key?.toLowerCase();
  const col = assignedColumn || f.status?.name || 'To Do';
  const isDone = statusCat === 'done' || col.toLowerCase().includes('termin') || col.toLowerCase() === 'done';

  const numMatch = /-?(\d+)$/.exec(it.key || '');
  const number = numMatch ? parseInt(numMatch[1], 10) : undefined;

  const labels = Array.isArray(f.labels) ? f.labels.map((l: string) => ({ name: l })) : [];
  if (f.issuetype?.name) {
    labels.unshift({ name: f.issuetype.name, color: '#3b82f6' });
  }

  const authorAvatarUrl =
    f.reporter?.avatarUrls?.['24x24'] ||
    f.reporter?.avatarUrls?.['32x32'] ||
    f.reporter?.avatarUrls?.['48x48'];
  const assigneeAvatarUrl =
    f.assignee?.avatarUrls?.['24x24'] ||
    f.assignee?.avatarUrls?.['32x32'] ||
    f.assignee?.avatarUrls?.['48x48'];

  let parent: { id: string; key?: string; title?: string; url?: string } | undefined;
  if (f.parent) {
    parent = {
      id: f.parent.id ? String(f.parent.id) : f.parent.key,
      key: f.parent.key,
      title: f.parent.fields?.summary || f.parent.key,
      url: `${origin}/browse/${f.parent.key}`,
    };
  } else if (f.customfield_10014 && typeof f.customfield_10014 === 'string') {
    parent = {
      id: f.customfield_10014,
      key: f.customfield_10014,
      title: f.customfield_10014,
      url: `${origin}/browse/${f.customfield_10014}`,
    };
  }

  const storyPoints =
    typeof f.customfield_10034 === 'number'
      ? f.customfield_10034
      : typeof f.customfield_10016 === 'number'
      ? f.customfield_10016
      : undefined;

  return {
    id: it.key,
    number,
    title: f.summary || it.key,
    body: adfToMarkdown(f.description, media),
    column: col,
    state: isDone ? 'CLOSED' : 'OPEN',
    author: f.reporter?.displayName || f.reporter?.name || 'Unknown',
    authorAvatarUrl,
    assignees: f.assignee ? [f.assignee.displayName || f.assignee.name] : [],
    assigneeAvatarUrl,
    parent,
    storyPoints,
    url: `${origin}/browse/${it.key}`,
    labels,
    comments: f.comment?.total ?? (f.comment?.comments?.length ?? 0),
    priority: f.priority?.name,
    type: f.issuetype?.name || 'Story',
    createdAt: f.created,
    updatedAt: f.updated,
  };
}

export async function assignJiraIssue(
  config: JiraConfig,
  issueKey: string,
  assignee = 'me',
): Promise<BoardCardDetail | null> {
  const parsed = parseJiraBoardUrl(config.boardUrl);
  if (!parsed) return null;

  const origin = parsed.origin;
  const auth = getAuthHeader(config.email, config.apiToken);
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (auth) headers['Authorization'] = auth;

  let accountId: string | null = null;
  let userName: string | null = null;

  if (assignee === 'me') {
    const myRes = await jiraFetch(`${origin}/rest/api/3/myself`, { headers });
    if (myRes.ok) {
      const myself = await myRes.json();
      accountId = myself.accountId || null;
      userName = myself.name || null;
    } else {
      const myV2Res = await jiraFetch(`${origin}/rest/api/2/myself`, { headers });
      if (myV2Res.ok) {
        const myself = await myV2Res.json();
        accountId = myself.accountId || null;
        userName = myself.name || null;
      }
    }
  } else if (assignee) {
    accountId = assignee;
    userName = assignee;
  }

  const body = JSON.stringify(accountId ? { accountId } : { name: userName });
  let assignRes = await jiraFetch(`${origin}/rest/api/3/issue/${encodeURIComponent(issueKey)}/assignee`, {
    method: 'PUT',
    headers,
    body,
  });
  if (!assignRes.ok && assignRes.status !== 401 && assignRes.status !== 403) {
    assignRes = await jiraFetch(`${origin}/rest/api/2/issue/${encodeURIComponent(issueKey)}/assignee`, {
      method: 'PUT',
      headers,
      body,
    });
  }

  if (!assignRes.ok) {
    const errText = await assignRes.text().catch(() => assignRes.statusText);
    throw new Error(`Failed to assign issue (${assignRes.status}): ${errText}`);
  }

  return fetchJiraIssueDetail(config, issueKey);
}

export async function getJiraCurrentUser(
  config: JiraConfig,
): Promise<{ displayName?: string; email?: string; name?: string } | null> {
  const parsed = parseJiraBoardUrl(config.boardUrl);
  if (!parsed) return null;

  const origin = parsed.origin;
  const auth = getAuthHeader(config.email, config.apiToken);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (auth) headers['Authorization'] = auth;

  try {
    let res = await jiraFetch(`${origin}/rest/api/3/myself`, { headers });
    if (!res.ok) {
      res = await jiraFetch(`${origin}/rest/api/2/myself`, { headers });
    }
    if (!res.ok) return null;
    const myself = await res.json();
    return {
      displayName: myself.displayName,
      email: myself.emailAddress,
      name: myself.name,
    };
  } catch {
    return null;
  }
}
