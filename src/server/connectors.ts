// What the office's floor-level sources answer with: a floor as they see it (its checkout and id),
// and the pieces they contribute to its boards, queue and services.
import type { BoardCard, BoardCardDetail, CustomBoardDef, GhIssue, GhIssueDetail, GhPull, GhPullDetail, QueueTask, ServiceInfo } from '../shared/protocol.js';

/** A floor as the sources see it: the checkout and the floor's own id. */
export interface FloorLike {
  id: string;
  dir: string;
  def?: { dir: string; name?: string };
}

/** A source of issues for a floor's board. */
export interface IssuesSource {
  listIssues(floor: FloorLike): Promise<GhIssue[]>;
  issueDetail?(floor: FloorLike, n: number, me?: string): Promise<GhIssueDetail | null>;
}

/** A source of pull requests for a floor's board. */
export interface PullsSource {
  listPulls(floor: FloorLike): Promise<GhPull[]>;
  pullDetail?(floor: FloorLike, n: number, me?: string): Promise<GhPullDetail | null>;
  pullDiff?(floor: FloorLike, n: number): Promise<string | null>;
}

/** What a floor's task queue syncs with (the OpenFox task board). */
export interface QueueSource {
  listTasks?(floor: FloorLike): Promise<QueueTask[]>;
  onTaskCreated?(floor: FloorLike, prompt: string): Promise<void>;
  onTaskDeleted?(floor: FloorLike, taskId: string): Promise<void>;
}

/** What a floor's Services board lists besides the office's own port scan. */
export interface ServicesSource {
  listServices(floor: FloorLike): Promise<ServiceInfo[]>;
  startService?(floor: FloorLike, serviceName?: string): Promise<void>;
  stopService?(floor: FloorLike, serviceName?: string): Promise<void>;
  getServiceLogs?(floor: FloorLike, serviceName?: string, lines?: number): Promise<string[]>;
}

/** A custom board on the wall (Jira's user stories and issues). */
export interface BoardSource {
  getBoardDef(): CustomBoardDef;
  listCards(floor: FloorLike): Promise<BoardCard[]>;
  cardDetail?(floor: FloorLike, id: string): Promise<BoardCardDetail | null>;
  assignCard?(floor: FloorLike, id: string, assignee?: string): Promise<BoardCard | null>;
  getCurrentUser?(floor: FloorLike): Promise<{ displayName?: string; email?: string; name?: string } | null>;
  getConfig?(floor: FloorLike): Promise<Record<string, unknown> | null>;
  saveConfig?(floor: FloorLike, config: Record<string, unknown>): Promise<void>;
  /** An attachment's bytes, fetched with the board's own credentials (Jira, say). */
  attachment?(floor: FloorLike, attachmentId: string): Promise<{ type: string; body: Buffer } | null>;
}
