import type { WorkerInfo } from '../../shared/protocol';
import { alertDetail } from '../../shared/status';
import { t, zh } from './language';

/** Only presentation labels get translated. Desk signs, commands and other user text are not labels. */
export function placeLabel(label: string): string {
  if (!zh()) return label;
  return t(label).replace(/^Desk (\d+)$/, '辦公桌 $1').replace(/^Bean bag (\d+)$/, '懶骨頭 $1').replace(/^Meeting chair (\d+)$/, '會議座位 $1');
}

export function activityText(w: WorkerInfo): string | undefined {
  return w.native?.activityCode && w.native.activityCode === w.activity ? t(w.native.activityCode) : w.activity;
}

export function alertText(w: WorkerInfo) {
  return w.status === 'needs_input' && w.activity ? activityText(w) : alertDetail(w);
}
