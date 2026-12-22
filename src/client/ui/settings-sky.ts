import { ui as localText } from './language';
// ⚙️ Settings' Outside, under Building: what the sky's doing, and which clock it keeps, for everyone
// (see server/sky.ts).
import type { Net } from '../net';
import { store } from '../state';
import { h } from './dom';
import { describeSky } from '../world/sky';

/**
 * The setting, made by `frame` from what goes in it: the sky now (`outside`, see describeSky), the
 * real time of day or a whole day and night every hour as buttons, and a note. Kept up to date until `off`.
 */
export function outsideSetting(net: Net, outside: { now: string; live: boolean }, frame: (body: Node[]) => HTMLElement): { section: HTMLElement; off: () => void } {
  const row = h('div.seg', { role: 'radiogroup', 'aria-label': localText('The sky’s clock') });
  const now = h('p.outside-now');
  const note = h('p.setting-note');
  const paint = () => {
    const real = !!store.sky?.realTime;
    now.textContent = store.sky ? describeSky(store.sky) : outside.now;
    row.replaceChildren(
      ...[true, false].map((r) =>
        h(
          'button.btn',
          {
            type: 'button',
            role: 'radio',
            'aria-checked': String(real === r),
            class: real === r ? 'on' : '',
            onclick: () => r !== !!store.sky?.realTime && net.send({ t: 'sky.clock', real: r }),
          },
          r ? localText('🕰️ Real time (24 h)') : localText('⏩ A day every hour'),
        ),
      ),
    );
    note.textContent = localText`Everyone sees the same sky: ${real ? localText('the real time of day') : localText('a whole day and night every hour')}, and ${outside.live ? localText('the live weather where it is.') : localText('weather that comes and goes. Start the office with --city to use a real city’s forecast.')}`;
  };
  paint();
  return { section: frame([now, row, note]), off: store.on('sky', paint) };
}
