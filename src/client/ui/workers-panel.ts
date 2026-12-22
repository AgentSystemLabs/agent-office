import type { Net } from '../net';
import { profileButton } from './worker-profile';
import { workerLabel } from '../../shared/worker-profile';
import { activityText } from './work-labels';
import { ui as localText } from './language';
// The workers list in the sidebar: every worker on your floor, what it's on, and what it has spent.
// One that needs you goes to the top, in red, saying what it's asking and for how long.

import { bi, phaseLabel } from './native/api';
import { needyFirst } from '../nextup';
import { store } from '../state';
import { DESK_BY_ID } from '../../shared/layout';
import { $, h, STATUS_LABEL, timeAgo } from './dom';
import { usageLabel, usageTitle } from './usage';
import { providerLabel, providerUsageState, providerWaitingLabel, resolvedProvider, modelBadge } from './provider';

export function renderWorkers(onOpen: (id: string) => void, net: Net) {
  const ul = $('workers');
  ul.replaceChildren();
  const workers = needyFirst(store.workers.values());
  for (const w of workers) {
    const asking = w.status === 'needs_input' && !w.lost;
    const provider = w.kind === 'agent' ? providerLabel(w.provider, store.project) : null;
    const providerKind = w.kind === 'agent' ? resolvedProvider(w.provider, store.project) : undefined;
    const usageState = w.kind === 'agent' ? providerUsageState(w.provider, store.project, w.usage) : undefined;
    const waiting = usageState === 'waiting' ? providerWaitingLabel(providerKind, store.project) : '';
    const usageNote = usageState === 'untracked' ? localText(' · usage untracked') : waiting ? ` · ${waiting}` : '';
    const badge = w.kind === 'agent' ? modelBadge(w.provider, w.model, w.effort, w.usage?.model) : undefined;
    const sub = [provider && `⚙️ ${provider}${badge ? ` · ${badge}` : ''}${usageNote}`, w.native && phaseLabel(w.native), w.worktree && `🌿 ${w.worktree.branch}`, w.repos?.length && localText`🗂️ ${w.repos.length + 1} repos`, w.pr && localText`🔀 PR #${w.pr.number}`, activityText(w) || w.title || w.prompt].filter(Boolean).join(' · ');
    const task = w.task?.name || w.title || w.prompt;
    const pending = w.native?.uncertain ? bi('請核對是否送達','Check delivery') :
      w.native?.interrupted ? bi('工作中斷，請核對','Review interrupted work') :
      w.native?.paused && w.native.queued ? bi('未送出指示 ' + w.native.queued + ' 筆', w.native.queued + ' unsent prompts') : '';
    const native = w.native ? h('span.desk-details', {},
      badge ? h('b.desk-model', { translate: 'no' }, badge) : null,
      h('span.desk-policy', {}, phaseLabel(w.native)),
      pending ? h('b.desk-pending', {}, pending) : null,
      task ? h('span.sub', { translate: 'no', title: task }, task) : null,
      !asking && w.native.activityCode ? h('span.sub', {}, activityText(w)) : null,
      w.worktree ? h('span.sub', {translate:'no'}, '🌿 ' + w.worktree.branch) : null,
      w.pr ? h('span.sub', {}, localText`🔀 PR #${w.pr.number}`) : null,
      w.usage ? h('span.cost', { title: usageTitle(w.usage, providerKind) }, usageLabel(w.usage, providerKind)) : null,
    ) : null;
    // What it's stopped on, and since when, on a line of its own under its name.
    const ask = asking ? h('span.ask', {}, `🙋 ${activityText(w) ?? localText('Waiting on an answer')}${w.waitingSince ? ` · ${timeAgo(w.waitingSince)}` : ''}`) : null;
    ul.append(
      h(
        'li',
        { class: [asking && 'needs-you-row', native && 'native-row-card'].filter(Boolean).join(' '), onclick: () => onOpen(w.id), title: asking ? localText`${workerLabel(w)} needs you: open its terminal to answer` : localText`Open ${workerLabel(w)}'s terminal` },
        h('span.dot', { style: `background:${w.color}` }),
        h('span.name', {}, h('span', { translate: 'no', title: w.name }, w.name),
          w.jobTitle ? h('span.sub.profile-title', { translate: 'no', title: w.jobTitle }, w.jobTitle) : null,
          w.specialties ? h('span.sub', { translate: 'no', title: w.specialties }, w.specialties) : null,
          w.responsibilities ? h('span.sub.profile-responsibilities', { translate: 'no', title: w.responsibilities }, w.responsibilities) : null,
          native ? h('span.sub', {}, provider) : sub ? h('span.sub', {}, sub) : null,
          !native && usageState === 'tracked' && w.usage ? h('span.cost', { title: usageTitle(w.usage, providerKind) }, usageLabel(w.usage, providerKind)) : null),
        w.lost ? h('span.pill.lost', { title: localText('Its worktree was deleted outside agent-office: open it to fix it') }, localText('worktree deleted')) : h('span.pill', { class: w.status }, asking ? localText('NEEDS YOU') : (STATUS_LABEL[w.status] ?? w.status)),
        w.kind === 'agent' ? profileButton(net, w.id, true) : null,
        native, ask,
      ),
    );
  }
  if (!workers.length) ul.append(h('li.empty', {}, localText('Walk up to a desk and press E to hire one')));
  // The count is the workers hired onto desks and bean bags (and a meeting's table): the board agents
  // standing at the Issues, PR and queue kiosks are listed but aren't counted.
  const hired = workers.filter((w) => !DESK_BY_ID.get(w.deskId)?.station).length;
  $('worker-count').textContent = hired ? String(hired) : '';
  $('workers-panel').classList.toggle('needs-you-panel', workers.some((w) => w.status === 'needs_input'));
}
