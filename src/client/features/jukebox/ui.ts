import { ui as localText } from '../../ui/language';
import './ui.css';
import { JUKEBOX_TUNES, STREAM, checkStreamUrl, trackTitle, tuneById } from '../../../shared/jukebox';
import type { Net } from '../../net';
import { store } from '../../state';
import { h, openModal, toast } from '../../ui/dom';

/** The jukebox: what's on, the tunes to pick from, skip and stop, and a box for a stream. */
export function openJukebox(net: Net, openVolume: () => void) {
  const close = h('button.btn.close', { 'aria-label': localText('Close') }, '✕');
  const now = h('div.jb-now');
  const list = h('ul.svc-list');
  const url = h('input', { type: 'text', placeholder: 'https://… internet radio, or a link to an .mp3', 'aria-label': localText('Stream or audio file link'), spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
  const playUrl = h('button.btn.primary', { type: 'button' }, localText('📻 Play'));
  const volume = h('button.btn', { type: 'button' }, localText('🔈 Your volume'));
  const el = h(
    'div.modal.jukebox',
    { role: 'dialog', 'aria-label': localText('Jukebox') },
    h('header', {}, h('h2', {}, localText('🎵 Jukebox')), close),
    h(
      'div.body',
      {},
      now,
      h('label', { style: 'margin-top:16px' }, localText('Put on a tune')),
      list,
      h('label', { style: 'margin-top:16px' }, localText('Or play a stream')),
      h('div.webhook', {}, url, playUrl),
      h('p.setting-note', {}, localText('Internet radio or an audio file. It plays from the jukebox, for everyone on this floor.')),
    ),
    h('footer', {}, h('span.grow', {}, localText('Everyone on this floor hears the same song, louder the closer they are to the lounge.')), volume),
  );

  const button = (label: string, title: string, send: () => void, primary = false) => h(primary ? 'button.btn.primary' : 'button.btn', { type: 'button', title, onclick: send }, label);

  const render = () => {
    const j = store.jukebox;
    const stream = j.track === STREAM;
    now.replaceChildren(
      h('span.jb-disc', { class: j.on ? 'spin' : '' }, stream ? '📻' : '💿'),
      h(
        'div.svc-main',
        {},
        h('div.svc-title', {}, j.on ? trackTitle(j) : localText('The jukebox is off')),
        h('div.svc-meta', {}, j.on ? [stream ? localText('a stream') : tuneById(j.track)?.mood, j.by && localText`put on by ${j.by}`].filter(Boolean).join(' · ') : j.by ? localText`${j.by} turned it off` : localText('Pick a tune to put it on')),
      ),
      j.on ? button(localText('⏭️ Skip'), localText('On to the next tune'), () => net.send({ t: 'jukebox.skip' })) : button(localText('▶️ Play'), localText`Put ${trackTitle(j)} back on`, () => net.send({ t: 'jukebox.play' }), true),
      j.on ? button(localText('⏹️ Stop'), localText('Turn the jukebox off'), () => net.send({ t: 'jukebox.stop' })) : '',
    );
    list.replaceChildren(
      ...JUKEBOX_TUNES.map((t) => {
        const playing = j.on && j.track === t.id;
        const li = h(
          'li',
          { class: playing ? 'on' : '', tabindex: 0, role: 'button', 'aria-pressed': String(playing), title: playing ? localText('Playing now') : localText`Put on ${t.title}` },
          h('span.jb-icon', {}, playing ? '🔊' : '🎵'),
          h('div.svc-main', {}, h('div.svc-title', {}, t.title), h('div.svc-meta', {}, t.mood)),
        );
        const pick = () => {
          if (!playing) net.send({ t: 'jukebox.play', track: t.id });
        };
        li.addEventListener('click', pick);
        li.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            pick();
          }
        });
        return li;
      }),
    );
  };

  const play = () => {
    const u = checkStreamUrl(url.value);
    if ('error' in u) {
      toast(u.error, 'warn');
      return url.focus();
    }
    net.send({ t: 'jukebox.play', url: u.url });
    url.value = '';
  };
  playUrl.addEventListener('click', play);
  url.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') play();
  });

  const modal = openModal(el, { doing: localText('🎵 at the jukebox'), onClose: store.on('jukebox', render) });
  close.addEventListener('click', () => modal.close());
  volume.addEventListener('click', () => {
    modal.close();
    openVolume();
  });
  render();
}
