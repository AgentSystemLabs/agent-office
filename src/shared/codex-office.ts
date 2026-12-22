/** Only the local, authenticated dual-Codex office enables this transport. */
import type { AgentEffort, CodexEnvironment } from './providers.js';

export const PERMISSIONS = ['inherit', 'read-only', 'workspace', 'auto-review', 'full'] as const;
export type PermissionMode = typeof PERMISSIONS[number];
export const isPermission = (x: unknown): x is PermissionMode => PERMISSIONS.some(p => p === x);
export const isThreadId = (x: unknown): x is string =>
  typeof x === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(x);

export interface CodexChoice {
  permission: PermissionMode;
  /** A new confirmation for this request. Never stored or applied to another employee. */
  confirmFull?: boolean;
  sessionId?: string;
  cwd?: string;
}

export interface EffectivePermission {
  sandbox: 'readOnly' | 'workspaceWrite' | 'dangerFullAccess' | 'externalSandbox';
  approval: string;
  /** Exact native flags, never a generic "custom" mode for comparisons. */
  granular?: Record<string, boolean>;
  reviewer: string;
  profile?: string;
  network?: boolean;
  writableRoots?: string[];
  excludeTmpdirEnvVar?: boolean;
  excludeSlashTmp?: boolean;
}

export interface NativeInfo {
  permission: PermissionMode;
  /** Empty new threads have no durable Codex history before the first submission. */
  draft?: boolean;
  cwd?: string;
  effective?: EffectivePermission;
  /** Safe counts only. Native hook commands may contain private data. */
  hooks?: { total: number; review: number; disabled: number; sources?: Record<string, number>; modified?: number };
  phase?: 'connecting' | 'connected' | 'released' | 'unavailable';
  problem?: string;
  pending?: number;
  /** Changes when the first active request changes. Never exposes a request key. */
  reviewRevision?: number;
  queued?: number;
  changing?: boolean;
  interrupted?: boolean;
  /** Sending was interrupted before the native service returned a turn ID. Never auto-resend. */
  uncertain?: boolean;
  /** Queued instructions require an explicit continuation after a failure or cancellation. */
  paused?: boolean;
  /** Only known activity codes may be localized. User prompt text always stays literal. */
  activityCode?: string;
  /** Reference only. Starting afresh never deletes, rewrites or replays the previous thread. */
  previousSession?: string;
  lastTurn?: string;
  lastOutcome?: 'done' | 'cancelled' | 'failed';
  confirmed?: boolean;
}

/** Only a released thread, or native history that cannot be loaded, may be replaced
 * without a live desk. A busy session, transport error or profile mismatch is not consent. */
export function canReplaceDetached(n: NativeInfo) {
  return n.phase === 'released' || (n.phase === 'unavailable' && (n.problem === 'missing' || n.problem === 'encrypted'));
}

export interface HistoryItem {
  id: string;
  title?: string;
  cwd: string;
  updated: number;
  model?: string;
  effort?: AgentEffort;
  occupied: boolean;
  source?: string;
}

export interface ReviewRequest {
  key: string;
  kind: 'command' | 'file' | 'permissions' | 'input' | 'other';
  original: string;
  /** Native file change preview, only for this pending approval and never persisted. */
  changes?: string;
  allow: boolean;
  /** Codex sometimes offers cancellation only. Make the consequence explicit before the click. */
  declineEndsTurn?: boolean;
  questions?: { id: string; header: string; question: string; other?: boolean; options: { label: string; description: string }[] }[];
}

export type OfficeCommand =
  | { action: 'release' | 'cancel' | 'continue' | 'acknowledge'; worker: string }
  | { action: 'prompt'; worker: string; text: string }
  | { action: 'discard'; worker: string; key: string; checked: true }
  | { action: 'start-fresh'; worker: string; previous: string; checked: true }
  | { action: 'connect'; worker: string; cwd?: string; model?: string; effort?: AgentEffort; permission?: PermissionMode; confirmFull?: boolean }
  | { action: 'settings'; worker: string; model?: string; effort?: AgentEffort; permission: PermissionMode; confirmFull?: boolean }
  | { action: 'review'; worker: string; key: string; decision: 'accept' | 'decline' | 'answer'; answers?: Record<string, string> };

export interface OfficeCapabilities {
  provider: CodexEnvironment;
  modes: PermissionMode[];
  available: boolean;
  version?: string;
  defaultDir?: string;
}

/** Only this allowlisted view of native usage may reach the office. No account or billing data. */
export interface UsageWindow {
  used: number;
  minutes?: number;
  reset?: number;
}

export interface NativeQuota {
  allowed?: boolean;
  windows: UsageWindow[];
  checked: number;
}
