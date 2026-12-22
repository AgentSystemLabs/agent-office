// A worker's record as the manager keeps it (see Worker in types.ts): what a new one is called, its
// colour, and the record itself, fresh from hiring or from workers.json.
import { randomBytes } from 'node:crypto';
import type { WorkerInfo } from '../../shared/protocol.js';
import { providerAdapter } from '../providers/index.js';
import type { UsageTracker } from '../usage.js';
import type { Worker, WorkerHandle } from './types.js';

export { NAMES } from '../../shared/worker-names.js';
export const COLORS = ['#ff8a5b', '#5bc0eb', '#9bc53d', '#fde74c', '#c3423f', '#b388eb', '#f7aef8', '#72ddf7', '#ffb400', '#00a6a6'];

export function newWorker(info: WorkerInfo, tracker: UsageTracker, hookToken = randomBytes(16).toString('hex')): Worker {
  return {
    info,
    viewers: new Map(),
    screenDirty: true,
    lastLines: [],
    leftNeedsInputAt: 0,
    keyframeAt: 0,
    hookToken,
    state: providerAdapter(info.provider)?.createState?.(),
    failStreak: 0,
    prompts: [],
    tools: [],
    toolsSinceNamed: 0,
    namedAt: 0,
    taskEpoch: 0,
    tracker,
  };
}

type HandleActions = Pick<WorkerHandle, 'setStatus' | 'emit' | 'persist' | 'notePrompt' | 'noteTool' | 'notePr' | 'clearTask' | 'scheduleScan' | 'prompt'>;

/** Keep getters live when the terminal is replaced. */
export function workerHandle(w: Worker, actions: HandleActions): WorkerHandle {
  return {
    get info() {
      return w.info;
    },
    get state() {
      return w.state;
    },
    get running() {
      return !!w.pty;
    },
    get bootBlocked() {
      return !!w.bootBlocked;
    },
    set bootBlocked(v) {
      w.bootBlocked = v;
    },
    get leftNeedsInputAt() {
      return w.leftNeedsInputAt;
    },
    set leftNeedsInputAt(v) {
      w.leftNeedsInputAt = v;
    },
    get failStreak() {
      return w.failStreak;
    },
    set failStreak(v) {
      w.failStreak = v;
    },
    get tracker() {
      return w.tracker;
    },
    get pendingPrompt() {
      return w.pendingPrompt;
    },
    set pendingPrompt(v) {
      w.pendingPrompt = v;
    },
    ...actions,
  };
}
