import { workerLabel } from '../shared/worker-profile';
import { alertText } from './ui/work-labels';
import { ui as localText, zh } from './ui/language';
// Getting your attention when the office isn't the tab you're looking at: desktop notifications
// for workers that need input or finish (the tab title counts them too, see main.ts).

import type { WorkerInfo } from '../shared/protocol';

export type NotifyPermission = NotificationPermission | 'unsupported';

/** What the browser says about notifications from the office. They need https or localhost. */
export function notifyPermission(): NotifyPermission {
  if (!('Notification' in window) || !window.isSecureContext) return 'unsupported';
  return Notification.permission;
}

/** Shows the browser's permission prompt; call it from a click or key press. */
export async function askNotifyPermission(): Promise<NotifyPermission> {
  if (notifyPermission() !== 'default') return notifyPermission();
  try {
    await Notification.requestPermission();
  } catch {
    // an old Safari that only takes a callback, or the prompt was blocked
  }
  return notifyPermission();
}

/** Waiting on a person: needs input, or finished its turn and nobody has looked yet. */
export function waitingOnSomeone(w: WorkerInfo): w is WorkerInfo & { status: 'needs_input' | 'done' } {
  return w.status === 'needs_input' || (w.status === 'done' && !w.acked);
}

type NoticeWorker = WorkerInfo & { status:'needs_input'|'done'|'failed'|'cancelled' };

/** Native completion is a transition, never an unanswered request. Restoring an old outcome
 * on reconnect must not announce it again or place the employee in the waiting line. */
export function shouldNotify(w: WorkerInfo, before?: string): w is NoticeWorker {
  if (!before || before === w.status) return false;
  if (waitingOnSomeone(w)) return true;
  return !!w.native && (before === 'working' || before === 'needs_input') &&
    (w.status === 'done' || w.status === 'failed' || w.status === 'cancelled');
}

export function noticeCopy(w: NoticeWorker) {
  const name = workerLabel(w);
  const title = w.status === 'done' ? localText`✅ ${name} is done` : w.status === 'needs_input' ? localText`🙋 ${name} needs you`
    : w.status === 'failed' ? name + (zh() ? ' 的工作失敗' : ' could not complete the task')
    : name + (zh() ? ' 的工作已取消' : ' — task cancelled');
  // A desktop popup may be visible on a lock screen. Keep prompts and approvals in the office.
  const body = w.native ? (w.status === 'needs_input'
    ? zh() ? '請回辦公室核對原生要求。' : 'Review the native request in Office.'
    : zh() ? '請回辦公室查看工作結果。' : 'Check the result in Office.')
    : [w.task?.name, alertText(w)].filter(Boolean).join('\n');
  return { title, body };
}

export class DesktopNotifier {
  /** The notification up for each worker, to take down once it's handled. */
  private shown = new Map<string, { popup: Notification; status: NoticeWorker['status']; label: string }>();

  constructor(
    private enabled: () => boolean,
    /** What a click on a worker's notification does: in the 3D office, over to its desk with its terminal open. */
    private openWorker: (workerId: string) => void,
  ) {
    // Back in the office, which shows who's waiting by itself.
    window.addEventListener('focus', () => this.closeAll());
  }

  /** A worker just started waiting on input, or finished its turn. */
  alert(w: NoticeWorker, silent = false) {
    if (!this.enabled() || notifyPermission() !== 'granted') return;
    if (!document.hidden && document.hasFocus()) return;
    const { title, body } = noticeCopy(w);
    this.shown.get(w.id)?.popup.close();
    // Needs input blocks the worker, so that one stays up until you deal with it.
    const n = this.show(title, { body, ...(silent && { silent: true }), tag: `worker-${w.id}`, requireInteraction: w.status === 'needs_input' });
    if (!n) return;
    n.onclick = () => {
      window.focus();
      n.close();
      this.openWorker(w.id);
    };
    n.onclose = () => {
      if (this.shown.get(w.id)?.popup === n) this.shown.delete(w.id);
    };
    this.shown.set(w.id, { popup: n, status: w.status, label: workerLabel(w) });
  }

  /** Takes down notifications for workers nobody needs to get to any more (someone else did). */
  sync(workers: Map<string, WorkerInfo>) {
    for (const [id, { popup, status, label }] of [...this.shown]) {
      const w = workers.get(id);
      const current = w && w.status === status && (w.native || waitingOnSomeone(w));
      if (current && workerLabel(w) === label) continue;
      popup.close();
      this.shown.delete(id);
      if (current) this.alert({ ...w, status }, true);
    }
  }

  /** What one looks like, from ⚙️ Settings. */
  sample() {
    const n = this.show(localText('🔔 Notifications are on'), { body: localText('This is how a worker that needs you or is done gets your attention while you are in another tab. Click one to go straight to that worker.') });
    if (!n) return;
    n.onclick = () => {
      window.focus();
      n.close();
    };
  }

  private closeAll() {
    for (const n of this.shown.values()) n.popup.close();
    this.shown.clear();
  }

  private show(title: string, opts: NotificationOptions): Notification | null {
    try {
      return new Notification(title, { icon: '/favicon.svg', ...opts });
    } catch {
      // Chrome on Android only shows them from a service worker
      return null;
    }
  }
}
