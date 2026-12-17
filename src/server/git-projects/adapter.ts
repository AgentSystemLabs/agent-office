import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { IssuesSource, PullsSource } from '../connectors.js';
import type { GhIssue, GhIssueDetail, GhPull, GhPullDetail, GitProjectConfig } from './types.js';
import { parseGitUrl } from './url.js';
import { fetchGitHubIssues, fetchGitHubPulls, fetchGitHubIssueDetail, fetchGitHubPullDetail, fetchGitHubPullDiff } from './github.js';
import { fetchGitLabIssues, fetchGitLabPulls, fetchGitLabIssueDetail, fetchGitLabPullDetail, fetchGitLabPullDiff } from './gitlab.js';

const DEFAULT_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ef4444', '#06b6d4', '#ec4899', '#14b8a6'];

export class GitProjectsAdapter implements IssuesSource, PullsSource {
  private projectsGetter?: (floor: { id: string; dir: string; def?: { dir: string; name?: string } }) => GitProjectConfig[];

  constructor(projectsGetter?: (floor: { id: string; dir: string; def?: { dir: string; name?: string } }) => GitProjectConfig[]) {
    this.projectsGetter = projectsGetter;
  }

  getFloorProjects(floor: { id: string; dir: string; def?: { dir: string; name?: string } }): GitProjectConfig[] {
    if (this.projectsGetter) {
      return this.projectsGetter(floor);
    }
    const dir = floor.dir || floor.def?.dir;
    if (!dir) return [];
    const configFile = path.join(dir, '.agent-office', 'git-projects.json');
    if (existsSync(configFile)) {
      try {
        const raw = JSON.parse(readFileSync(configFile, 'utf8'));
        if (Array.isArray(raw)) return raw;
      } catch {
        // ignore
      }
    }
    const multiRepoFile = path.join(dir, '.openfox', 'openfox-multi-repo.json');
    if (existsSync(multiRepoFile)) {
      try {
        const content = JSON.parse(readFileSync(multiRepoFile, 'utf8'));
        const subProjects = Array.isArray(content?.projects) ? content.projects : [];
        const detected: GitProjectConfig[] = [];
        for (const sp of subProjects) {
          const subPath = typeof sp === 'string' ? sp : sp.path || sp.dir || '.';
          const subDir = path.resolve(dir, subPath);
          const gitConfig = path.join(subDir, '.git', 'config');
          if (existsSync(gitConfig)) {
            const configText = readFileSync(gitConfig, 'utf8');
            const match = configText.match(/\[remote\s+"origin"\][^\[]*?url\s*=\s*([^\s\r\n]+)/);
            if (match && match[1]) {
              const projName = (typeof sp === 'object' && sp.name) || path.basename(subDir);
              detected.push({
                id: projName,
                name: projName,
                url: match[1].trim(),
                issues: true,
                pulls: true,
              });
            }
          }
        }
        if (detected.length > 0) return detected;
      } catch {
        // ignore
      }
    }
    return [];
  }

  async listIssues(floor: { id: string; dir: string; def?: { dir: string; name?: string } }): Promise<GhIssue[]> {
    const projects = this.getFloorProjects(floor);
    if (!projects.length) return [];

    const active = projects.filter((p) => p.issues !== false);
    if (!active.length) return [];

    const tasks = active.map(async (p, idx) => {
      const parsed = parseGitUrl(p.url, p.provider);
      if (!parsed) return [];

      const name = p.name?.trim() || parsed.defaultName;
      const projectColor = p.color || DEFAULT_COLORS[idx % DEFAULT_COLORS.length];
      let items: GhIssue[] = [];

      if (parsed.provider === 'github') {
        items = await fetchGitHubIssues(parsed, p.token, name, projectColor);
      } else {
        items = await fetchGitLabIssues(parsed, p.token, name, projectColor);
      }

      if (active.length > 1) {
        const offset = (idx + 1) * 100000;
        return items.map((it) => ({
          ...it,
          number: offset + it.number,
        }));
      }
      return items;
    });

    const results = await Promise.allSettled(tasks);
    const all: GhIssue[] = [];
    for (const r of results) {
      if (r.status === 'fulfilled') all.push(...r.value);
    }
    return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async listPulls(floor: { id: string; dir: string; def?: { dir: string; name?: string } }): Promise<GhPull[]> {
    const projects = this.getFloorProjects(floor);
    if (!projects.length) return [];

    const active = projects.filter((p) => p.pulls !== false);
    if (!active.length) return [];

    const tasks = active.map(async (p, idx) => {
      const parsed = parseGitUrl(p.url, p.provider);
      if (!parsed) return [];

      const name = p.name?.trim() || parsed.defaultName;
      const projectColor = p.color || DEFAULT_COLORS[idx % DEFAULT_COLORS.length];
      let items: GhPull[] = [];

      if (parsed.provider === 'github') {
        items = await fetchGitHubPulls(parsed, p.token, name, projectColor);
      } else {
        items = await fetchGitLabPulls(parsed, p.token, name, projectColor);
      }

      if (active.length > 1) {
        const offset = (idx + 1) * 100000;
        return items.map((it) => ({
          ...it,
          number: offset + it.number,
        }));
      }
      return items;
    });

    const results = await Promise.allSettled(tasks);
    const all: GhPull[] = [];
    for (const r of results) {
      if (r.status === 'fulfilled') all.push(...r.value);
    }
    return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  private resolveProjectItem(floor: { id: string; dir: string; def?: { dir: string; name?: string } }, n: number, kind: 'issues' | 'pulls'): { project: GitProjectConfig; realNumber: number } | null {
    const projects = this.getFloorProjects(floor);
    if (!projects.length) return null;
    const active = projects.filter((p) => (kind === 'issues' ? p.issues !== false : p.pulls !== false));
    if (!active.length) return null;

    if (active.length > 1) {
      const idx = Math.floor(n / 100000) - 1;
      const realNumber = n % 100000;
      if (idx >= 0 && idx < active.length && realNumber > 0) {
        return { project: active[idx], realNumber };
      }
      return { project: active[0], realNumber: n };
    }
    return { project: active[0], realNumber: n };
  }

  async issueDetail(floor: { id: string; dir: string; def?: { dir: string; name?: string } }, n: number, me?: string): Promise<GhIssueDetail | null> {
    const target = this.resolveProjectItem(floor, n, 'issues');
    if (!target) return null;
    const { project, realNumber } = target;
    const parsed = parseGitUrl(project.url, project.provider);
    if (!parsed) return null;

    if (parsed.provider === 'github') {
      const d = await fetchGitHubIssueDetail(parsed, realNumber, project.token, me);
      if (d) return { ...d, number: n };
      return null;
    } else {
      const d = await fetchGitLabIssueDetail(parsed, realNumber, project.token, me);
      if (d) return { ...d, number: n };
      return null;
    }
  }

  async pullDetail(floor: { id: string; dir: string; def?: { dir: string; name?: string } }, n: number, me?: string): Promise<GhPullDetail | null> {
    const target = this.resolveProjectItem(floor, n, 'pulls');
    if (!target) return null;
    const { project, realNumber } = target;
    const parsed = parseGitUrl(project.url, project.provider);
    if (!parsed) return null;

    if (parsed.provider === 'github') {
      const d = await fetchGitHubPullDetail(parsed, realNumber, project.token, me);
      if (d) return { ...d, number: n };
      return null;
    } else {
      const d = await fetchGitLabPullDetail(parsed, realNumber, project.token, me);
      if (d) return { ...d, number: n };
      return null;
    }
  }

  async pullDiff(floor: { id: string; dir: string; def?: { dir: string; name?: string } }, n: number): Promise<string | null> {
    const target = this.resolveProjectItem(floor, n, 'pulls');
    if (!target) return null;
    const { project, realNumber } = target;
    const parsed = parseGitUrl(project.url, project.provider);
    if (!parsed) return null;

    if (parsed.provider === 'github') {
      return await fetchGitHubPullDiff(parsed, realNumber, project.token);
    } else {
      return await fetchGitLabPullDiff(parsed, realNumber, project.token);
    }
  }
}
