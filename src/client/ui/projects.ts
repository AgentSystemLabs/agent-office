import './projects.css';
import { cloneLabel, cloneStep, MAX_FLOORS, normalizeRepo, sameRepo } from '../../shared/floors';
import type { CloneProgress, FloorInfo, RepoChoice, ServerMsg } from '../../shared/protocol';
import type { Net } from '../net';
import { store } from '../state';
import { h, openModal, timeAgo, toast, type Modal } from './dom';
import { confirmDialog } from './prompt';

// The office's projects: pick the one whose boards you look at, and add a project (clone one of the
// repositories the office's gh login can see, or a folder on this machine). Admins can take a
// project off the office here too; its checkout stays on disk.

export interface ProjectsOptions {
  net: Net;
}

/** How many repositories the list shows at once; typing narrows it down. */
const SHOWN = 60;
/** Ask gh's repositories again after this long. */
const REPOS_STALE_MS = 5 * 60_000;
/** The longest the office takes to ask GitHub about a repository before its clone starts. */
const START_MS = 60_000;

/** Panels waiting on a clone; each says whether a `floor.added` answer is for it. */
const addedWaiters = new Set<(msg: Extract<ServerMsg, { t: 'floor.added' }>) => boolean>();

/** A clone that failed while the panel was closed still says why. */
export function routeProjectsMessage(msg: ServerMsg) {
  if (msg.t !== 'floor.added') return;
  let heard = false;
  for (const fn of addedWaiters) heard = fn(msg) || heard;
  if (!heard && msg.error) toast(`🗂️ ${msg.error}`, 'warn');
}

/** How far through its step a clone is, as a bar (none until git gives a percentage). */
function cloneBar(p: CloneProgress | undefined): HTMLElement | null {
  if (p?.percent === undefined) return null;
  return h('span.clone-bar', { role: 'progressbar', 'aria-label': p.step, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(p.percent) }, h('span', { style: `width:${p.percent}%` }));
}

let current: Modal | null = null;

export function projectsPanelOpen(): boolean {
  return !!current;
}

/** Opens the projects panel: pick a project, or add one. */
export function openProjects(opts: ProjectsOptions): void {
  if (current) return;
  const setup = !store.floor;
  const { net } = opts;
  let filter = '';
  let selected: string | undefined;
  let adding: string | undefined;
  /** The office started cloning `adding` (it's in the project list). */
  let seen = false;
  let startTimer: number | undefined;
  let error = '';
  let showAdd = setup || !store.floors.length;
  /** The search box and list are in place (rebuilding them would lose focus mid-typing). */
  let built = false;

  const listEl = h('div.projects-list', { role: 'listbox', 'aria-label': 'Projects' });
  const addEl = h('div.add');
  const input = h('input', { type: 'text', placeholder: 'Search your repositories, or a folder /path', 'aria-label': 'Repository', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
  const repoList = h('div.repo-list', { role: 'listbox', 'aria-label': 'Repositories' });
  const statusEl = h('div');
  const addBtn = h('button.btn.primary', { type: 'button' }, '🗂️ Add project');
  const refreshBtn = h('button.btn', { type: 'button' }, 'GitHub ↻');

  const addingFloor = (): FloorInfo | undefined => (adding ? store.floors.find((f) => sameRepo(f.repo, adding) || sameRepo(f.dir, adding) || sameRepo(f.name, adding)) : undefined);
  const needRepos = () => {
    const r = store.repos;
    if (r.loading || (r.at && Date.now() - r.at < REPOS_STALE_MS && !r.error)) return;
    store.repos = { ...r, loading: true };
    net.send({ t: 'floor.repos' });
  };

  /** What "Add project" would add: the row picked, else what's typed if it's owner/name or a path. */
  const choice = (): string | undefined => selected ?? (filter.trim().startsWith('/') || filter.trim().startsWith('~') ? filter.trim() : normalizeRepo(filter));

  const projectButton = (f: FloorInfo) => {
    const mine = f.id === store.floor;
    const stats: (HTMLElement | string)[] = [];
    if (f.cloning) stats.push(h('span', { title: f.clone?.detail ?? 'Being cloned' }, cloneLabel(f.clone)));
    else {
      if (f.busy) stats.push(h('span', { title: 'Working' }, `👷 ${f.busy}`));
      if (f.waiting) stats.push(h('span.waiting', { title: 'Waiting on someone' }, `🙋 ${f.waiting}`));
      stats.push(h('span', { title: 'Workers' }, `💻 ${f.workers}`));
    }
    const btn = h(
      'button.project-btn',
      { type: 'button', class: mine ? 'here' : '', disabled: f.cloning || mine, title: mine ? "You're looking at this project" : f.cloning ? 'Still being cloned' : `Look at ${f.name}` },
      h('span.project-no', {}, f.cloning ? '⏳' : '📁'),
      h('span.project-text', {}, h('span.project-name', {}, f.name, mine ? h('span.here-tag', {}, 'you here') : null), h('span.project-sub', {}, [f.repo ?? f.dir, f.cloning ? f.clone?.detail : ''].filter(Boolean).join(' · '))),
      h('span.project-stats', {}, ...stats.flatMap((s, j) => (j ? [' ', s] : [s]))),
    );
    btn.addEventListener('click', () => {
      if (mine || f.cloning) return;
      modal.close();
      net.send({ t: 'project.select', project: f.id });
    });
    return btn;
  };

  const confirmRemove = (f: FloorInfo) => {
    const workers = f.workers ? `Its ${f.workers} worker${f.workers === 1 ? '' : 's'} stop${f.workers === 1 ? 's' : ''}. ` : '';
    confirmDialog(`Take ${f.name} off the office?`, `${workers}Its checkout stays on disk and can be added again any time.`, `🗂️ Take ${f.name} off`, () => net.send({ t: 'floor.remove', floor: f.id }));
  };

  /** A project's row, with 🗑 beside it for admins to take it off the office (⏹ to stop it while it's cloned). */
  const projectRow = (f: FloorInfo) => {
    const btn = projectButton(f);
    if (f.cloning) {
      if (!store.me.admin && !(adding && sameRepo(f.repo, adding))) return btn;
      const stop = h('button.btn.project-off', { type: 'button', title: `Stop cloning ${f.repo ?? f.name}`, 'aria-label': `Stop cloning ${f.name}` }, '⏹️');
      stop.addEventListener('click', () => confirmDialog(`Stop cloning ${f.repo ?? f.name}?`, "What's come down so far is thrown away. You can add it again any time.", '⏹️ Stop cloning', () => net.send({ t: 'floor.cancel', floor: f.id })));
      return h('div.project-row', {}, btn, stop);
    }
    if (!store.me.admin) return btn;
    const off = h('button.btn.project-off', { type: 'button', title: `Take ${f.name} off the office`, 'aria-label': `Remove ${f.name}` }, '🗑');
    off.addEventListener('click', () => confirmRemove(f));
    return h('div.project-row', {}, btn, off);
  };

  const renderProjects = () => {
    const floors = store.floors;
    listEl.replaceChildren(...(floors.length ? floors.map(projectRow) : [h('p.empty', {}, 'No projects yet')]));
  };

  const repoRow = (r: RepoChoice) => {
    const floor = store.floors.find((f) => sameRepo(f.repo, r.name) || sameRepo(f.dir, r.name) || sameRepo(f.name, r.name));
    const row = h(
      'div.repo',
      { role: 'option', class: selected && sameRepo(selected, r.name) ? 'sel' : '', 'aria-selected': String(!!selected && sameRepo(selected, r.name)), title: r.description ?? r.name },
      h('span.nm', {}, r.name),
      r.private ? h('span', { title: 'Private' }, '🔒') : null,
      h('span.desc', {}, r.description ?? ''),
      floor ? h('span.pill', {}, floor.id === store.floor ? 'you here' : 'added') : r.pushedAt ? h('span.when', {}, timeAgo(r.pushedAt)) : null,
    );
    row.addEventListener('click', () => {
      if (adding) return;
      if (floor) {
        if (floor.id !== store.floor && !floor.cloning) {
          modal.close();
          net.send({ t: 'project.select', project: floor.id });
        }
        return;
      }
      selected = r.name;
      renderAdd();
    });
    row.addEventListener('dblclick', () => {
      if (!floor) void add(r.name);
    });
    return row;
  };

  const settle = (floor?: string, why?: string) => {
    adding = undefined;
    clearTimeout(startTimer);
    if (floor) {
      modal.close();
      net.send({ t: 'project.select', project: floor });
      return;
    }
    error = why ?? 'The project could not be added';
    renderAdd();
  };

  const onAdded = (msg: Extract<ServerMsg, { t: 'floor.added' }>) => {
    if (!adding || !sameRepo(msg.repo, adding)) return false;
    settle(msg.error ? undefined : msg.floor, msg.error);
    return true;
  };

  /** The project list changed. */
  const checkAdding = () => {
    if (!adding) return;
    const f = addingFloor();
    if (f?.cloning) seen = true;
    else if (seen) settle(f?.id, `Cloning ${adding} stopped before it finished — add it again`);
  };

  const add = async (pick: string) => {
    if (adding || !pick) return;
    error = '';
    adding = pick;
    seen = false;
    renderAdd();
    net.send({ t: 'floor.add', repo: pick });
    startTimer = window.setTimeout(() => {
      if (adding === pick && !seen) settle(undefined, "The office couldn't reach GitHub for it — try again in a moment");
    }, START_MS);
  };

  const renderAdd = () => {
    if (!showAdd) {
      const open = h('button.btn', { type: 'button' }, '➕ Add project');
      open.addEventListener('click', () => {
        showAdd = true;
        needRepos();
        renderAdd();
        setTimeout(() => input.focus(), 0);
      });
      addEl.replaceChildren(open);
      addBtn.classList.add('hidden');
      return;
    }
    addBtn.classList.remove('hidden');
    const r = store.repos;
    const q = filter.trim().toLowerCase();
    const typed = normalizeRepo(filter);
    const matches = r.list.filter((x) => !q || x.name.toLowerCase().includes(q) || (x.description ?? '').toLowerCase().includes(q));
    const rows: HTMLElement[] = [];
    if (typed && !r.list.some((x) => sameRepo(x.name, typed))) rows.push(repoRow({ name: typed, private: false }));
    rows.push(...matches.slice(0, SHOWN).map(repoRow));
    if (!rows.length) rows.push(h('p.empty', {}, r.loading ? 'Asking GitHub…' : r.error ?? 'No repositories match'));
    if (matches.length > SHOWN) rows.push(h('p.empty', {}, `${matches.length - SHOWN} more — type to narrow it down`));
    repoList.replaceChildren(...rows);

    const on = addingFloor();
    const lines = adding
      ? [
          h('p.note.busy', {}, on ? `⏳ Cloning ${on.repo ?? adding} into ${store.projectsDir.dir}/${on.repo ?? adding}` : `⏳ Asking GitHub about ${adding}…`),
          on ? cloneBar(on.clone) : null,
          on ? h('p.note', {}, [cloneStep(on.clone), on.clone?.detail].filter(Boolean).join(' · ')) : null,
          h('p.note', {}, 'You can close this and carry on: everyone hears when the new project opens.'),
        ]
      : [h('p.note', {}, `Cloned into ${store.projectsDir.dir}/<owner>/<repo> on the office’s machine (or a folder already on this machine). Every worker there is in the one room with everyone else’s.`)];
    statusEl.replaceChildren(...lines.filter((l): l is HTMLElement => !!l), ...[r.error, error].filter(Boolean).map((e) => h('p.err', {}, e)));

    const pick = choice();
    addBtn.disabled = !!adding || !pick || store.floors.some((f) => sameRepo(f.repo, pick) || sameRepo(f.dir, pick) || sameRepo(f.name, pick));
    addBtn.textContent = adding ? '⏳ Adding…' : pick ? `🗂️ Add ${pick}` : '🗂️ Add project';
    input.disabled = !!adding;

    if (!built) {
      built = true;
      addEl.replaceChildren(
        h('h3', {}, setup && !store.floors.length ? 'Pick your first project' : '➕ Add a project'),
        h('div.repo-search', {}, input, refreshBtn),
        repoList,
        statusEl,
        h('p.note.max-projects-info', {}, `Up to ${store.projectsDir.maxFloors ?? MAX_FLOORS} projects.`),
      );
      input.addEventListener('input', () => {
        filter = input.value;
        if (selected && !sameRepo(selected, normalizeRepo(filter))) selected = undefined;
        renderAdd();
      });
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.isComposing) return;
        e.preventDefault();
        const pickNow = choice();
        if (pickNow) void add(pickNow);
      });
      addBtn.addEventListener('click', () => {
        const pickNow = choice();
        if (pickNow) void add(pickNow);
      });
      refreshBtn.addEventListener('click', () => {
        store.repos = { ...store.repos, loading: true };
        net.send({ t: 'floor.repos', refresh: true });
      });
    }
  };

  const el = h(
    'div.modal.projects',
    { role: 'dialog', 'aria-label': 'Projects' },
    h('header', {}, h('h2', {}, setup && !store.floors.length ? '📂 Welcome to Agent Office' : '📂 Projects')),
    h(
      'div.body',
      {},
      h('p.intro', {}, setup && !store.floors.length ? 'Pick a project to work in: the office clones it, or adds a folder on this machine. Every project’s workers sit together in the one room.' : 'Pick the project whose boards you look at. Everyone shares the room, whichever project you’re looking at.'),
      listEl,
      h('div.actions', {}, h('span.grow'), addBtn),
      addEl,
    ),
  );

  const unsubs = [
    store.on('floors', () => {
      checkAdding();
      renderProjects();
      renderAdd();
    }),
    store.on('repos', renderAdd),
    store.on('projectsDir', renderAdd),
    store.on('floor', renderProjects),
    store.on('peers', renderProjects),
    store.on('me', () => {
      renderProjects();
      renderAdd();
    }),
  ];
  addedWaiters.add(onAdded);
  const modal = openModal(el, {
    doing: '🗂️ in the projects',
    backdropCloses: !setup,
    onClose: () => {
      current = null;
      clearTimeout(startTimer);
      addedWaiters.delete(onAdded);
      for (const off of unsubs) off();
    },
  });
  current = modal;
  renderProjects();
  if (showAdd) needRepos();
  renderAdd();
  if (showAdd) setTimeout(() => input.focus(), 30);
}
