import { ui as localText } from '../../ui/language';
import type * as THREE from 'three';
import type { WorkerStatus, WorkerTask } from '../../../shared/protocol';
import { isAsleep, type WorkerPr } from '../../../shared/status';
import { cardSprite, textSprite } from '../toon';

// What a worker shows of how it's getting on: its status light, and the bubble or task card over its head.

/** A long profile must not cover the worker at the next desk. Fit whole graphemes,
 * including Japanese combining marks and supplementary CJK characters. */
export function nameSprite(label: string) {
  const options = { bg: '#2b2d42', color: '#fffaf3', size: 36, border: '#fffaf3' };
  const g = document.createElement('canvas').getContext('2d')!;
  g.font = '800 36px Nunito, ui-rounded, system-ui, sans-serif';
  let text = label;
  if (g.measureText(text).width > 455) {
    text = '';
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(label)) {
      if (g.measureText(text + segment + '…').width > 455) break;
      text += segment;
    }
    text = text.trimEnd().replace(/ ·$/, '') + '…';
  }
  return textSprite(text, options);
}

export const STATUS_BULB: Record<string, string> = {
  starting: '#adb5bd',
  idle: '#8ecae6',
  working: '#ffd166',
  needs_input: '#ef476f',
  done: '#06d6a0',
  failed: '#b64a15',
  cancelled: '#636b78',
  untracked: '#646588',
  exited: '#6c757d',
  offline: '#6c757d',
};

/** A worker that needs you: its bubble is the red of its light, in white capitals, and its card is outlined in it (unless a pull request's color is). */
const NEEDS_YOU = { text: localText('🙋 NEEDS YOU'), bg: STATUS_BULB.needs_input, color: '#ffffff', size: 46, card: '#ffc2d1' };

/** Status pill on a worker's task card: [text, background, text color]. */
const TASK_CHIP: Record<string, [string, string, string]> = {
  starting: [localText('⏳ STARTING'), STATUS_BULB.starting, '#2b2d42'],
  idle: [localText('💬 READY'), STATUS_BULB.idle, '#2b2d42'],
  working: [localText('⌨️ WORKING'), STATUS_BULB.working, '#2b2d42'],
  needs_input: [NEEDS_YOU.text, STATUS_BULB.needs_input, '#ffffff'],
  failed: [localText('⚠ FAILED'), STATUS_BULB.failed, '#ffffff'],
  cancelled: [localText('CANCELLED'), STATUS_BULB.cancelled, '#ffffff'],
  untracked: [localText('UNTRACKED'), STATUS_BULB.untracked, '#ffffff'],
  done: [localText('✅ DONE'), STATUS_BULB.done, '#2b2d42'],
  exited: [localText('💤 ASLEEP'), STATUS_BULB.exited, '#ffffff'],
  offline: [localText('💤 ASLEEP'), STATUS_BULB.offline, '#ffffff'],
};

/** The chip (or bubble) of a worker whose worktree was deleted outside the office. */
const LOST_CHIP: [string, string, string] = [localText('🌿 WORKTREE DELETED'), '#ffb703', '#2b2d42'];

/** The outline of a worker's bubble, and its pill, once it has a pull request: GitHub's open green, or the PR board's merged purple. */
const PR_INK: Record<WorkerPr['state'], string> = { open: '#2da44e', merged: '#9d4edd' };
const PR_ICON: Record<WorkerPr['state'], string> = { open: '🔀', merged: '🎉' };

/**
 * The bubble (or the task card) over a worker's head, and a key that changes whenever it would look
 * different: `draw` makes it, or null for none.
 */
export function bubbleFor(status: WorkerStatus, bounce: boolean, task: WorkerTask | undefined, pr: WorkerPr | undefined, lost: boolean): { key: string; draw(): THREE.Sprite | null } {
  const hot = status === 'needs_input' || (status === 'done' && bounce);
  const asking = status === 'needs_input' && !lost;
  const bg = hot ? (status === 'done' ? '#caffbf' : NEEDS_YOU.card) : status === 'working' ? '#ffec99' : '#fffaf3';
  const border = pr ? PR_INK[pr.state] : asking ? NEEDS_YOU.bg : undefined;
  // Not working on or waiting for something more: its pull request in place of ready / done / asleep.
  const prLabel = pr && status !== 'working' && status !== 'needs_input' && status !== 'starting' ? localText`${PR_ICON[pr.state]} PR #${pr.number} ${localText(pr.state)}` : undefined;
  const bubble = lost
    ? localText('🌿 worktree deleted')
    : status === 'failed' || status === 'cancelled' || status === 'untracked' ? TASK_CHIP[status][0]
    : status === 'done' && !pr ? localText('✅ DONE')
    : prLabel ?? (status === 'needs_input' ? NEEDS_YOU.text : status === 'done' && bounce ? localText('✅ done!') : status === 'working' ? localText('⌨️ working') : isAsleep(status) ? '💤' : '');
  const key = `${lost}|${border}|${prLabel}|${task ? `${status}|${bounce}|${task.name}|${task.summary}` : bubble}`;
  return {
    key,
    draw: () => {
      if (task) {
        const [text, chipBg, color] = lost ? LOST_CHIP : prLabel ? [prLabel.toUpperCase(), border!, '#ffffff'] : (TASK_CHIP[status] ?? TASK_CHIP.idle);
        return cardSprite({ chip: { text, bg: chipBg, color }, title: task.name, body: task.summary, bg: isAsleep(status) ? '#e9ecef' : bg, border });
      }
      if (asking) return textSprite(bubble, { bg: NEEDS_YOU.bg, color: NEEDS_YOU.color, size: NEEDS_YOU.size, border: pr && border });
      return bubble ? textSprite(bubble, { bg: lost ? LOST_CHIP[1] : bg, size: 38, border }) : null;
    },
  };
}
