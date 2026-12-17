// The office's built-in integrations: what used to be plugins, wired into the core directly.
// OpenFox (projects as floors, tasks on the boards and queue, dev servers, the openfox agent
// provider), GitHub & GitLab projects (multi-repo issues and pull requests on a floor's boards),
// and Jira boards (a custom board on a floor).
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { FloorDef } from './building.js';
import type { Floor } from './floor.js';
import type { FloorInfo, GhIssue, ServiceInfo } from '../shared/protocol.js';
import type { BoardSource, FloorLike, IssuesSource, PullsSource, QueueSource } from './connectors.js';
import { GitProjectsAdapter, type GitProjectConfig } from './git-projects/index.js';
import { JiraBoardAdapter } from './jira/adapter.js';
import { createOpenFox, type OpenFox } from './openfox/index.js';

/** What OpenFox brings the office: its projects as floors, tasks, dev servers and agent provider. */
export class Integrations {
  readonly openfox: OpenFox;
  readonly git: GitProjectsAdapter;
  readonly jira: JiraBoardAdapter;
  /** A floor's issues: OpenFox's tasks, and the floor's GitHub & GitLab projects. */
  readonly issues: IssuesSource;
  /** A floor's pull requests: the floor's GitHub & GitLab projects. */
  readonly pulls: PullsSource;
  /** A floor's task queue: OpenFox's task board. */
  readonly queue: QueueSource;
  /** The custom boards on the walls (see protocol/boards.ts): Jira's. */
  readonly boardAdapters: BoardSource[];

  constructor(openfox: OpenFox = createOpenFox()) {
    this.openfox = openfox;
    this.git = new GitProjectsAdapter();
    this.jira = new JiraBoardAdapter();
    const sources: IssuesSource[] = [this.openfox.issues, this.git];
    this.issues = {
      listIssues: async (floor) => {
        const results = await Promise.allSettled(sources.map((s) => s.listIssues(floor)));
        const all: GhIssue[] = [];
        for (const r of results) if (r.status === 'fulfilled' && Array.isArray(r.value)) all.push(...r.value);
        return all;
      },
      issueDetail: async (floor, n, me) => {
        for (const s of sources) {
          const found = s.issueDetail ? await s.issueDetail(floor, n, me) : null;
          if (found) return found;
        }
        return null;
      },
    };
    this.pulls = this.git;
    this.queue = this.openfox.queue;
    this.boardAdapters = [this.jira];
  }

  /** The floors OpenFox's projects make (a project per floor). */
  listFloors(): Promise<FloorDef[]> {
    return this.openfox.floors.listFloors();
  }

  sortFloors(floors: FloorInfo[]): FloorInfo[] {
    return this.openfox.floors.sortFloors(floors);
  }

  /** What a floor's row in the elevator says about its OpenFox project (its id and where to open it). */
  decorateFloor(floor: Floor, info: FloorInfo): void {
    this.openfox.floors.decorateFloorInfo(floor, info);
  }

  /** A new floor's OpenFox project, or null when OpenFox isn't there to make it. */
  createFloor(req: { repo?: string; dir?: string }): Promise<{ repo: string; dir: string; name: string } | null> {
    return this.openfox.floors.createFloor(req);
  }

  /** A floor's Services board: OpenFox's dev servers (and multi-repo services) for that checkout. */
  async listServices(floor: FloorLike): Promise<ServiceInfo[]> {
    return await this.openfox.services.listServices(floor);
  }

  async startService(floor: FloorLike, serviceName?: string): Promise<boolean> {
    try {
      await this.openfox.services.startService(floor, serviceName);
      return true;
    } catch {
      return false;
    }
  }

  async stopService(floor: FloorLike, serviceName?: string): Promise<boolean> {
    try {
      await this.openfox.services.stopService(floor, serviceName);
      return true;
    } catch {
      return false;
    }
  }

  async getServiceLogs(floor: FloorLike, serviceName?: string): Promise<string[]> {
    try {
      return (await this.openfox.services.getServiceLogs(floor, serviceName)) ?? [];
    } catch {
      return [];
    }
  }

  /** The GitHub & GitLab projects configured for a floor (its .agent-office/git-projects.json, else its multi-repo file). */
  listProjects(floor: FloorLike): GitProjectConfig[] {
    return this.git.getFloorProjects({ id: floor.id || 'floor', dir: floor.dir });
  }

  /** Keeps a floor's GitHub & GitLab projects in its .agent-office/git-projects.json. */
  saveProjects(floor: FloorLike, projects: GitProjectConfig[]): void {
    const dir = floor.dir || process.cwd();
    const dotDir = path.join(dir, '.agent-office');
    if (!existsSync(dotDir)) mkdirSync(dotDir, { recursive: true });
    writeFileSync(path.join(dotDir, 'git-projects.json'), JSON.stringify(projects, null, 2), 'utf8');
  }
}
