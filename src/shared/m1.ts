import type { Run } from './protocol.js';

export type Provider = 'codex' | 'agy';
export const ROOM_SLOTS = 512;
export interface Conversation {
  history?: 'desktop' | 'partial' | 'swarm';
  skipped?: boolean;
  messages: { at: number; role: 'user' | 'assistant'; text: string; board?: 'member' | 'mention' }[];
  before?: number;
}
export interface WorkStep {
  at: number;
  kind: 'task' | 'progress' | 'tool' | 'result' | 'file';
  text: string;
}
export const stepNames = { task: '任务', progress: '进展', tool: '操作', result: '结果', file: '文件' };
export interface Activity {
  codexIdle?: boolean;
  delivery?: { key: string; stable?: string; mode: 'queue' | 'hook' | 'relay' | 'steer' | 'wake' | 'sidecar' };
  setupSidecar?: boolean;
  blocked?: string;
  setup?: boolean;
  readable?: boolean;
  steps?: WorkStep[];
  id: string;
  root: string;
  name: string;
  provider: Provider;
  status: string;
  detail: string;
  at: number;
  seat?: number;
  project?: string;
  source?: 'codex' | 'agy' | 'swarm';
  live?: boolean;
  /** Local correlation only. Always removed before sending a snapshot. */
  thread?: string;
}
export const COLS = 96,
  ROWS = 28;
export const names = { codex: 'Codex', agy: 'Antigravity' };
export interface Seat {
  provider: Provider;
  state: 'idle' | 'starting' | 'running' | 'stopping' | 'exit';
  message: string;
  control: 'free' | 'mine' | 'other';
}
export interface Picture {
  cols: number;
  rows: number;
  lines: Record<number, Run[]>;
  cursor: [number, number];
  full: boolean;
}
export type Update =
  | {
      type: 'delivery';
      id: string;
      target: string;
      nonce: string;
      state: 'queued' | 'accepted' | 'failed' | 'unknown' | 'expired' | 'picked';
      message: string;
    }
  | { type: 'conversation'; id: string; request: number; page: Conversation; error?: string }
  | { type: 'init'; project: string; folder: string }
  | { type: 'status'; i: number; seat: Seat }
  | {
      type: 'activity';
      items: Activity[];
      spaces?: [string, number][];
      observing: boolean;
      lost: boolean;
      errors?: string[];
      scanning?: boolean;
    }
  | { type: 'screen'; i: number; frame: Picture }
  | { type: 'reset' | 'data'; i: number; text: string }
  | { type: 'notice'; message: string };

export type Request = {
  i: number;
  type:
    | 'start'
    | 'acquire'
    | 'release'
    | 'stop'
    | 'interrupt'
    | 'input'
    | 'hooks'
    | 'observe'
    | 'conversation'
    | 'intervene'
    | 'enable-bridge'
    | 'enable-sidecar'
    | 'open-original';
  target?: string;
  nonce?: string;
  id?: string;
  request?: number;
  before?: number;
  folder?: string;
  provider?: Provider;
  text?: string;
};
