import './isometric.css';
import { ISOMETRIC_PATH } from '../../../shared/office-views';
import type { DeskDef } from '../../../shared/layout';
import type { AgentEffort, AgentProvider, WorkerInfo } from '../../../shared/protocol';
import type { Net } from '../../net';
import { repoChoices } from '../../shared/hiring';
import { store } from '../../state';
import { openAsk } from '../../ui/ask';
import { $, h, onModalChange, STATUS_LABEL } from '../../ui/dom';
import { floorBoxes, overviewBounds, overviewSeats } from './layout';
import { IsometricScene } from './scene';

interface Actions {
  openWorker(id: string): void;
  hire(desk: string, prompt: string, worktree: boolean, provider?: AgentProvider, model?: string, effort?: AgentEffort, repos?: string[]): void;
}

export function mountIsometric(net: Net, actions: Actions) {
  document.body.classList.add('isometric');
  document.querySelector('[href="' + ISOMETRIC_PATH + '"]')?.setAttribute('aria-current', 'page');
  const main = document.querySelector('main')!;
  const heading = h('h2', { id: 'isometric-heading' }, 'Floor plan');
  const summary = h('p.iso-summary', {});
  const empty = h('div.iso-notice', {}, 'Choose a project floor to see its desks.');
  const canvas = h('canvas.iso-canvas', { 'aria-hidden': 'true' });
  const seats = h('div.iso-seats', { role: 'group', 'aria-label': 'Desks on this floor' });
  const stage = h('div.iso-stage', {}, canvas, seats, empty);
  const minus = h('button.iso-zoom', { type: 'button', 'aria-label': 'Zoom out', onclick: () => setZoom(zoom - 0.25) }, '−');
  const plus = h('button.iso-zoom', { type: 'button', 'aria-label': 'Zoom in', onclick: () => setZoom(zoom + 0.25) }, '+');
  const fit = h('button.iso-zoom.fit', { type: 'button', title: 'Fit the full floor', onclick: reset }, 'Fit');
  const zoomControls = h('div.iso-zoom-controls', { role: 'group', 'aria-label': 'Floor zoom' }, minus, fit, plus);
  const legend = h('div.iso-legend', {},
    h('span', {}, h('i.iso-dot', { 'data-state': 'working' }), 'Working'),
    h('span', {}, h('i.iso-dot', { 'data-state': 'needs_input' }), 'Needs input'),
    h('span', {}, h('i.iso-dot', { 'data-state': 'idle' }), 'At desk'),
    h('span', {}, h('i.iso-dot', {}), 'Available'),
  );
  const panel = h('section.iso-panel', { 'aria-labelledby': heading.id },
    h('header.iso-panel-header', {}, h('div', {}, heading, summary), zoomControls),
    stage,
    h('footer.iso-panel-footer', {}, legend, h('span.iso-hint', {}, 'Select a desk to open it')),
  );

  const list = $('workers');
  const workersHeading = $('waiting-now').parentElement!;
  const side = h('aside.iso-workers', {}, workersHeading, $('elsewhere'), list);
  main.replaceChildren($('floor-meta'), h('div.iso-workspace', {}, panel, side));

  let scene: IsometricScene;
  function unavailable() {
    canvas.hidden = true;
    seats.hidden = true;
    zoomControls.hidden = true;
    empty.hidden = false;
    empty.replaceChildren('The 3D floor is unavailable in this browser. ', h('a', { href: '/lite' }, 'Open the 2D view'));
    observer?.disconnect();
  }
  let observer: ResizeObserver | undefined;
  try {
    scene = new IsometricScene(canvas);
  } catch {
    unavailable();
    return;
  }
  canvas.addEventListener('webglcontextlost', unavailable, { once: true });

  const markers = new Map<string, { desk: DeskDef; button: HTMLButtonElement; text: HTMLSpanElement }>();
  let view = store.plan();
  let wing = store.floorPlan.wing;
  let floor = store.floor;
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let frame = 0;
  let geometryKey = '';
  let previousPlan: typeof view | undefined;
  let width = 0;
  let height = 0;
  let focusDesk: HTMLButtonElement | undefined;

  function reset() {
    zoom = 1;
    panX = panY = 0;
    schedule();
  }

  function clampPan(value: number, size: number) {
    const limit = size * (zoom - 1) / 2;
    return Math.max(-limit, Math.min(limit, value));
  }

  function setZoom(value: number) {
    zoom = Math.min(2.5, Math.max(1, value));
    panX = clampPan(panX, width);
    panY = clampPan(panY, height);
    schedule();
  }

  function openDesk(desk: DeskDef, button: HTMLButtonElement) {
    const worker = store.workerAtDesk(desk.id);
    if (!store.project || (!worker && (desk.station || desk.room))) return;
    focusDesk = button;
    if (worker) {
      actions.openWorker(worker.id);
      return;
    }
    const projectFloor = store.floor;
    const stillFree = () => store.floor === projectFloor && !store.workerAtDesk(desk.id);
    openAsk({
      title: store.floorPlan.labels[desk.id]?.text ?? desk.label,
      newDesk: desk.label,
      workers: [],
      worktreeOption: !!store.project.branch,
      providerOption: true,
      repoOptions: repoChoices(),
      onShell: () => {
        if (stillFree()) net.send({ t: 'worker.spawn', deskId: desk.id, kind: 'shell' });
      },
      onSubmit: (prompt, _to, worktree, provider, model, effort, repos) => {
        if (stillFree()) actions.hire(desk.id, prompt, worktree, provider, model, effort, repos);
      },
    });
  }
  onModalChange((open) => {
    if (!open && focusDesk?.isConnected) focusDesk.focus({ preventScroll: true });
    if (!open) focusDesk = undefined;
  });

  function syncMarkers(regular: readonly DeskDef[], occupied: ReadonlyMap<string, WorkerInfo>) {
    const used = [...view.stations, ...view.meeting, ...view.overflow].filter((d) => occupied.has(d.id));
    const shown = [...regular, ...used];
    const visible = new Set(shown.map((d) => d.id));
    for (const [id, marker] of markers) {
      if (!visible.has(id)) {
        marker.button.remove();
        markers.delete(id);
      }
    }
    for (const desk of shown) {
      let marker = markers.get(desk.id);
      if (!marker) {
        const text = h('span.iso-desk-name', {});
        const button = h('button.iso-desk', { type: 'button', 'data-desk': desk.id, onclick: () => openDesk(view.byId.get(desk.id) ?? desk, button) },
          h('i.iso-dot', { 'aria-hidden': 'true' }), text);
        marker = { desk, button, text };
        markers.set(desk.id, marker);
        seats.append(button);
      }
      marker.desk = desk;
      const { button, text } = marker;
      const worker = occupied.get(desk.id);
      const label = store.floorPlan.labels[desk.id]?.text;
      const state = worker ? STATUS_LABEL[worker.status] ?? worker.status : 'Available';
      const name = label ?? worker?.name;
      const title = [desk.label, name, state].filter(Boolean).join(' · ');
      button.setAttribute('aria-label', title);
      button.title = title;
      button.dataset.state = worker?.status ?? 'available';
      text.textContent = desk.id.startsWith('desk-') ? desk.id.slice(5) : '•';
    }
  }

  function render() {
    frame = 0;
    if (canvas.hidden) return;
    view = store.plan();
    wing = store.floorPlan.wing;
    if (floor !== store.floor) {
      floor = store.floor;
      zoom = 1;
      panX = panY = 0;
    }
    const ready = !!store.project;
    empty.hidden = ready;
    seats.hidden = !ready;
    zoomControls.hidden = !ready;
    if (!ready) {
      summary.textContent = '';
      return;
    }

    const regular = overviewSeats(view, wing);
    const occupied = new Map([...store.workers.values()].map((w) => [w.deskId, w]));
    const used = regular.filter((d) => occupied.has(d.id)).length;
    summary.textContent = used + ' of ' + regular.length + ' desks occupied';
    const shape = wing + ':' + view.overflow.filter((d) => occupied.has(d.id)).map((d) => d.id).join(',');
    const nextWidth = stage.clientWidth;
    const nextHeight = stage.clientHeight;
    if (!nextWidth || !nextHeight) return;
    const resized = nextWidth !== width || nextHeight !== height;
    if (resized) {
      width = nextWidth;
      height = nextHeight;
      scene.resize(width, height);
    }
    const changed = previousPlan !== view || shape !== geometryKey;
    if (changed) {
      scene.layout(floorBoxes(view, wing, new Set(occupied.keys())));
      previousPlan = view;
      geometryKey = shape;
    }
    const cameraState = [zoom, panX, panY].join(',');
    if (changed || resized || cameraState !== lastCamera) {
      scene.draw(overviewBounds(view, wing), zoom, panX, panY);
      lastCamera = cameraState;
    }
    syncMarkers(regular, occupied);
    for (const { desk, button } of markers.values()) {
      // Project desk controls onto their chairs so opposite rows keep separate click targets.
      const offset = desk.beanbag || desk.station ? 0 : 1.15;
      const p = scene.screen(desk.x + Math.sin(desk.rotY) * offset, 0.83, desk.z + Math.cos(desk.rotY) * offset);
      button.style.left = p.x + 'px';
      button.style.top = p.y + 'px';
      button.hidden = p.x < 10 || p.x > width - 10 || p.y < 10 || p.y > height - 10;
    }
    minus.disabled = zoom <= 1;
    plus.disabled = zoom >= 2.5;
    stage.classList.toggle('iso-pannable', zoom > 1);
  }

  let lastCamera = '';
  function schedule() {
    if (!frame) frame = requestAnimationFrame(render);
  }
  observer = new ResizeObserver(schedule);
  observer.observe(stage);
  for (const topic of ['map', 'floorPlan', 'floor', 'project', 'workers'] as const) store.on(topic, schedule);

  let drag: { id: number; x: number; y: number } | undefined;
  stage.addEventListener('pointerdown', (event) => {
    if (zoom <= 1 || event.button !== 0 || (event.target as HTMLElement).closest('button, a')) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    stage.setPointerCapture(event.pointerId);
  });
  stage.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    panX = clampPan(panX + event.clientX - drag.x, width);
    panY = clampPan(panY + event.clientY - drag.y, height);
    drag.x = event.clientX;
    drag.y = event.clientY;
    schedule();
  });
  stage.addEventListener('lostpointercapture', () => { drag = undefined; });
  schedule();
}
