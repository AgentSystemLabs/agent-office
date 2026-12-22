import type { WorkerStatus } from '../shared/protocol.js';
import type { CodexHookEvent } from './codex.js';

export function codexOutcome(event: string) {
  switch (event) {
    case 'Stop': return 'done';
    case 'StopFailure': return 'failed';
    case 'Interrupt':
    case 'StopCancelled': return 'cancelled';
  }
}

/** A late tool/permission hook must never reopen a completed turn or replace a newer one. */
export class CodexTurns {
  active?: string;
  private closed = new Set<string>();

  finish() {
    if (!this.active) return;
    if (this.closed.size >= 64) this.closed.delete(this.closed.values().next().value!);
    this.closed.add(this.active);
    this.active = undefined;
  }

  accept(report: CodexHookEvent, status: WorkerStatus): boolean {
    const { event, turnId } = report;
    if (event === 'SessionStart') {
      if (report.source !== 'compact') this.finish();
      return true;
    }
    if (event === 'UserPromptSubmit') {
      if (this.active !== turnId) this.finish();
      if (turnId) this.closed.delete(turnId);
      this.active = turnId;
      return true;
    }
    if (turnId) {
      if (this.closed.has(turnId) || (this.active && turnId !== this.active)) return false;
      this.active = turnId;
    } else if (status === 'done' || status === 'failed' || status === 'cancelled') {
      // Legacy hooks without a turn id require a new prompt before we can trust them again.
      return false;
    }
    if (codexOutcome(event)) this.finish();
    return true;
  }
}
