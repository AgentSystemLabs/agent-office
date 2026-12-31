import './acknowledge-button.css';
import { store } from '../state';
import { h } from './dom';
import { acknowledge } from '../acknowledge';

export function acknowledgeButton(workerId: () => string | undefined) {
  return h('button.needs-you-ack', {
    type: 'button',
    title: 'Clear this alert in your browser until this worker asks again. No answer is sent.',
    onclick: (event) => {
      event.stopPropagation();
      const w = store.workers.get(workerId() ?? '');
      if (!w || w.status !== 'needs_input') return;
      acknowledge(w);
      store.emit('workers');
    },
  }, 'Acknowledge');
}
