export interface ParsedRepo {
  provider: 'github' | 'gitlab';
  host: string;
  apiBase: string;
  defaultName: string;
  owner?: string;
  repo?: string;
  projectPath?: string;
  encodedPath?: string;
}

export function parseGitUrl(rawUrl: string, explicitProvider?: 'github' | 'gitlab'): ParsedRepo | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed.startsWith('http://') || trimmed.startsWith('https://') ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  let pathname = parsed.pathname.replace(/^\/+/, '').replace(/\/+$/, '');
  if (pathname.endsWith('.git')) pathname = pathname.slice(0, -4);
  pathname = pathname.replace(/\/-.*$/, '').replace(/\/(issues|pulls|merge_requests).*$/, '');

  const parts = pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;

  const isGitLab =
    explicitProvider === 'gitlab' ||
    (explicitProvider !== 'github' &&
      (host.includes('gitlab') ||
        host.startsWith('git.') ||
        host.includes('.git.') ||
        trimmed.includes('/-/') ||
        trimmed.includes('merge_requests') ||
        !host.includes('github')));

  if (isGitLab) {
    const projectPath = parts.join('/');
    const defaultName = parts[parts.length - 1] ?? 'project';
    const apiBase = `${parsed.protocol}//${parsed.host}/api/v4`;
    return {
      provider: 'gitlab',
      host,
      apiBase,
      projectPath,
      encodedPath: encodeURIComponent(projectPath),
      defaultName,
    };
  }

  const owner = parts[0]!;
  const repo = parts[1]!;
  const isEnterprise = host !== 'github.com';
  const apiBase = isEnterprise ? `${parsed.protocol}//${parsed.host}/api/v3` : 'https://api.github.com';

  return {
    provider: 'github',
    host,
    apiBase,
    owner,
    repo,
    defaultName: repo,
  };
}
