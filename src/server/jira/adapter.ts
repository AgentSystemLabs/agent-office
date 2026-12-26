import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { assignJiraIssue, fetchJiraAttachment, fetchJiraBoardData, fetchJiraIssueDetail, getJiraCurrentUser } from './jira-client.js';
import type { BoardCard, BoardCardDetail, CustomBoardDef } from '../../shared/protocol.js';
import type { BoardSource } from '../connectors.js';
import type { JiraConfig } from './types.js';

export class JiraBoardAdapter implements BoardSource {
  private configCache = new Map<string, JiraConfig>();
  private columnsCache = new Map<string, string[]>();

  getBoardDef(): CustomBoardDef {
    const cols = this.columnsCache.values().next().value;
    return {
      id: 'jira',
      label: 'Jira',
      icon: '🎯',
      description: 'Jira User Stories and Issues board',
      columns: cols,
      configFields: [
        {
          key: 'boardUrl',
          label: 'Jira Board URL',
          type: 'url',
          placeholder: 'https://company.atlassian.net/jira/software-projects/PROJ/boards/1',
          required: true,
        },
        {
          key: 'email',
          label: 'Email / Username',
          type: 'text',
          placeholder: 'user@company.com (for Jira Cloud Basic Auth)',
        },
        {
          key: 'apiToken',
          label: 'API Token / PAT',
          type: 'password',
          placeholder: 'Atlassian API token or Personal Access Token',
          helpUrl: 'https://id.atlassian.com/manage-profile/security/api-tokens',
          helpLabel: 'Get API token',
        },
        {
          key: 'jql',
          label: 'Custom JQL (optional)',
          type: 'text',
          placeholder: 'e.g. statusCategory != Done ORDER BY rank ASC',
        },
      ],
    };
  }

  private getConfigFile(floor: { dir: string; id?: string }): string {
    const dir = floor.dir || process.cwd();
    const dotDir = path.join(dir, '.agent-office');
    if (!existsSync(dotDir)) mkdirSync(dotDir, { recursive: true });
    return path.join(dotDir, 'jira.json');
  }

  async getConfig(floor: { dir: string; id?: string }): Promise<JiraConfig | null> {
    const key = floor.id || floor.dir;
    if (this.configCache.has(key)) return this.configCache.get(key)!;

    const file = this.getConfigFile(floor);
    if (!existsSync(file)) return null;
    try {
      const cfg = JSON.parse(readFileSync(file, 'utf8')) as JiraConfig;
      this.configCache.set(key, cfg);
      return cfg;
    } catch {
      return null;
    }
  }

  async saveConfig(floor: { dir: string; id?: string }, config: Record<string, unknown>): Promise<void> {
    const key = floor.id || floor.dir;
    const cfg: JiraConfig = {
      boardUrl: String(config.boardUrl || ''),
      email: config.email ? String(config.email) : undefined,
      apiToken: config.apiToken ? String(config.apiToken) : undefined,
      jql: config.jql ? String(config.jql) : undefined,
      name: config.name ? String(config.name) : undefined,
    };
    const file = this.getConfigFile(floor);
    writeFileSync(file, JSON.stringify(cfg, null, 2), 'utf8');
    this.configCache.set(key, cfg);
  }

  async listCards(floor: { dir: string; id?: string }): Promise<BoardCard[]> {
    const config = await this.getConfig(floor);
    if (!config?.boardUrl) return [];
    const key = floor.id || floor.dir;
    const data = await fetchJiraBoardData(config);
    if (data.columns?.length) {
      this.columnsCache.set(key, data.columns);
    }
    return data.cards;
  }

  async cardDetail(floor: { dir: string; id?: string }, id: string): Promise<BoardCardDetail | null> {
    const config = await this.getConfig(floor);
    if (!config?.boardUrl) return null;
    return fetchJiraIssueDetail(config, id, floor.id);
  }

  async assignCard(floor: { dir: string; id?: string }, id: string, assignee?: string): Promise<BoardCard | null> {
    const config = await this.getConfig(floor);
    if (!config?.boardUrl) return null;
    return assignJiraIssue(config, id, assignee || 'me');
  }

  async getCurrentUser(floor: { dir: string; id?: string }): Promise<{ displayName?: string; email?: string; name?: string } | null> {
    const config = await this.getConfig(floor);
    if (!config?.boardUrl) return null;
    return getJiraCurrentUser(config);
  }

  async attachment(floor: { dir: string; id?: string }, attachmentId: string): Promise<{ type: string; body: Buffer } | null> {
    const config = await this.getConfig(floor);
    if (!config?.boardUrl) return null;
    return fetchJiraAttachment(config, attachmentId);
  }
}
