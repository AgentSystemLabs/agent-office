import type { WorkerInfo } from '../shared/protocol';
/** One wait of a worker's: asking something else later is another one. */
export const waitKey = (w: WorkerInfo) => `${w.id}@${w.waitingSince ?? w.createdAt}`;

// Server acked also changes on a keystroke. Only an explicit click clears this browser's alert.
const key = 'office.acknowledgedWaits';
function load(): Set<string> {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(saved)) return new Set(saved.filter((v) => typeof v === 'string'));
  } catch { /* Storage is optional. */ }
  return new Set();
}
let waits = load();

export function acknowledged(w: WorkerInfo) {
  return w.status === 'needs_input' && waits.has(waitKey(w));
}

export function acknowledge(w: WorkerInfo) {
  if (w.status !== 'needs_input') return;
  waits.add(waitKey(w));
  try {
    localStorage.setItem(key, JSON.stringify([...waits].slice(-512)));
  } catch { /* Keep it for this page. */ }
}

export function syncAcknowledgments(refresh: () => void) {
  window.addEventListener('storage', (event) => {
    if (event.key !== key) return;
    waits = load();
    refresh();
  });
}
