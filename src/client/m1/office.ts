import './office.css';
import '../discovery/rooms.css';
import { building, type Suite } from './floor';
import { threadViewer } from './thread';
import { voiceInput } from './voice';
import '@xterm/xterm/css/xterm.css';
import { Terminal } from '@xterm/xterm';
import { TERM_THEME } from '../ui/termtheme';
import {
  COLS,
  ROWS,
  ROOM_SLOTS,
  names,
  type Activity,
  type Request,
  type Update,
  type Seat,
  type Provider,
} from '../../shared/m1';
import { createHall } from '../discovery/hall';
import { reconnect } from './reconnect';
import { displaySteps, headline, mergeHistory } from './activity';
import { describe, newDesk, renderFrame } from './screen';
import type { ScreenState } from '../state/store';

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const world = byId<HTMLCanvasElement>('world'),
  dir = byId<HTMLDialogElement>('directory'),
  desk = byId<HTMLDialogElement>('desk');
const select = byId<HTMLSelectElement>('provider'),
  termBox = byId('term'),
  board = byId<HTMLInputElement>('board');
const buildFloor = building();
const seats: Seat[] = [];
const screens: (ScreenState | undefined)[] = [];
const localDesks: ReturnType<typeof newDesk>[] = [];
const terminals: Terminal[] = [];
let projectFolder: string | undefined;
let projects: Suite[] = [];
let selected: Suite | undefined;
let spaces: [string, number][] = [];
let autoSelect = true;
let activeSlot = -1;
const localSeat = (i: number) =>
  i >= 0 && (focus === i && desk.open ? activeSlot >= 0 : !!selected && selected.base >= 0 && !selected.people[i]);
const viewer = threadViewer(
  send,
  notice,
  () => voice.cancel(),
  () => (connected ? events : []),
);
const voice = voiceInput(notice, (text) => {
  if (owned() && seats[activeSlot].state === 'running') terminals[activeSlot].paste(text);
});
const records = new Map<string, string[]>();
const historyByMember = new Map<string, Activity>();
const filterSteps = byId<HTMLSelectElement>('filterSteps');
filterSteps.onchange = () => updateDesk();
function prepare(i: number) {
  if (seats[i]) return;
  seats[i] = { provider: i % 2 ? 'agy' : 'codex', state: 'idle', message: '未启动', control: 'free' };
  localDesks[i] = newDesk();
  const term = new Terminal({
    cols: COLS,
    rows: ROWS,
    cursorBlink: true,
    theme: TERM_THEME,
    scrollback: 2000,
    fontFamily: 'Consolas, "Microsoft YaHei", monospace',
    disableStdin: true,
    allowProposedApi: false,
  });
  term.attachCustomKeyEventHandler((ev) => ev.key !== 'Escape');
  term.onData((text) => {
    if (i !== activeSlot || !desk.open || !owned() || seats[i].state !== 'running') return;
    for (let n = 0; n < text.length; n += 16000) send({ type: 'input', i, text: text.slice(n, n + 16000) });
  });
  terminals[i] = term;
}
let focus = -1,
  near = -1,
  connected = false,
  observing = false,
  selectedId = '',
  room: ReturnType<typeof createHall> | undefined;
let ws: WebSocket,
  toastTimer = 0;
const owned = () => connected && localSeat(focus) && seats[activeSlot]?.control === 'mine';
const locked = () => document.pointerLockElement === world;
const modal = () => dir.open || desk.open;
function notice(msg: string) {
  const toast = byId('toast');
  (desk.open ? desk : dir.open ? dir : document.body).append(toast);
  toast.textContent = msg;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toast.hidden = true), 4500);
}
function send(m: Request) {
  if (!connected || ws.readyState !== WebSocket.OPEN) {
    notice('本机连接已断开，未发送。');
    return;
  }
  ws.send(JSON.stringify(m));
}
function capture() {
  if (!room || modal() || locked()) return;
  world.focus();
  try {
    world.requestPointerLock()?.catch(() => notice('可按住鼠标拖动视角。'));
  } catch {
    notice('可按住鼠标拖动视角。');
  }
}
function leave(walk = true) {
  voice.cancel();
  if (localSeat(focus) && connected) send({ type: 'release', i: activeSlot });
  if (activeSlot >= 0) terminals[activeSlot].options.disableStdin = true;
  activeSlot = -1;
  viewer.close();
  focus = -1;
  selectedId = '';
  if (desk.open) desk.close();
  if (dir.open) dir.close();
  if (walk) capture();
}
function jump(i: number) {
  leave(false);
  room?.goTo(i);
  if (i === -1) capture();
  else openDesk(i);
}
function row(num: string, title: string, description: string, choose: () => void) {
  const b = document.createElement('button');
  b.className = 'row';
  b.setAttribute('aria-label', '工位 ' + num + ' · ' + title);
  b.setAttribute('aria-description', description);
  const n = document.createElement('b');
  n.textContent = num;
  const label = document.createElement('span');
  label.textContent = title;
  const sub = document.createElement('small');
  sub.textContent = description;
  label.append(sub);
  const mark = document.createElement('span');
  mark.textContent = '↗';
  b.append(n, label, mark);
  b.onclick = choose;
  return b;
}
function list() {
  if (!selected) return;
  const container = byId('rooms');
  if (!container.firstElementChild)
    container.innerHTML = '<div class="room-picker"><select aria-label="切换项目"></select></div><small></small>';
  const picker = container.querySelector('select')!;
  picker.options.length = projects.length;
  projects.forEach((r, i) => {
    const option = picker.options[i];
    const label = r.id + '　' + r.name + ' · ' + r.people.filter(Boolean).length + ' 个桌面会话';
    if (option.text !== label) option.text = label;
    option.value = r.id;
  });
  picker.value = selected.id;
  picker.onchange = () => enter(projects.find((r) => r.id === picker.value)!);
  container.querySelector('small')!.textContent = selected.folder || '项目路径未知';
  byId('manual').hidden = selected.folder !== projectFolder;
  byId('team').replaceChildren(
    ...selected.desks.map((d, i) => {
      const m = selected!.people[i];
      return row(
        '0' + (i + 1),
        m ? m.name + ' · ' + names[m.provider] : d.name,
        m
          ? m.status + '　' + headline(m)
          : selected!.base < 0
            ? '项目路径未知'
            : d.name === '空闲工位'
              ? '启动独立会话 · Codex / Antigravity'
              : d.status + ' · 接管终端',
        () => jump(i),
      );
    }),
  );
  byId('detach').hidden = !observing;
}
function directory() {
  if (dir.open) {
    leave();
    return;
  }
  autoSelect = false;
  leave(false);
  document.exitPointerLock?.();
  list();
  dir.showModal();
}
let events: Activity[] = [];
function refresh(i: number) {
  describe(
    localDesks[i],
    (i % ROOM_SLOTS) % 6,
    seats[i],
    events.find((e) => e.seat === i),
    !!screens[i],
  );
  if (selected && selected.base >= 0 && i >= selected.base && i < selected.base + 6) room?.refresh(i - selected.base);
}
function enter(next: Suite) {
  if (!next) return;
  if (selected?.id !== next.id) near = -1;
  selected = next;
  byId('roomNumber').textContent = next.id;
  byId('name').textContent = next.name;
  byId('overview').textContent = 'AGENT OFFICE　/　' + projects.length + ' 间办公室';
  room?.sync(projects, next.id, (id) => {
    autoSelect = false;
    enter(projects.find((p) => p.id === id)!);
  });
  if (dir.open) list();
  if (desk.open) updateDesk();
}
function arrangeFloor(scanning = true) {
  if (!projectFolder) return;
  projects = buildFloor(projectFolder, events, spaces, seats, localDesks, activeSlot);
  let next = projects.find((p) => p.id === selected?.id);
  if (!next && selected && desk.open) {
    leave();
    notice('项目已离线。');
  }
  if (autoSelect && !scanning && events.some((m) => m.seat === undefined)) {
    next = projects.find((p) => p.people.some((m) => m?.live)) ?? projects.find((p) => p.people.some(Boolean));
    autoSelect = false;
  }
  const running = Object.values(seats).filter((s) => s.state === 'running').length;
  byId('count').textContent =
    projects.length + ' 间房 · ' + (events.filter((m) => m.seat === undefined).length + running) + ' 个会话';
  enter(next ?? projects[0]);
}
function activities(items: Activity[], scanning = false) {
  events = items;
  if (!scanning) viewer.sync(items.find((item) => item.id === selectedId));
  const visible = new Set(items.map((item) => item.id));
  for (const key of records.keys()) if (!visible.has(key)) records.delete(key);
  for (const key of historyByMember.keys()) if (!visible.has(key)) historyByMember.delete(key);
  for (const item of items) {
    if (item.seat === undefined) historyByMember.set(item.id, mergeHistory(item, historyByMember.get(item.id)));
    const log = records.get(item.id) ?? [];
    const entry = new Date(item.at).toLocaleTimeString() + '　' + item.status + '　' + item.detail;
    if (log[0] !== entry) records.set(item.id, [entry, ...log].slice(0, 6));
  }
  byId('summary').textContent =
    'CODEX ' +
    items.filter((a) => a.provider === 'codex' && a.seat === undefined).length +
    '　/　ANTIGRAVITY ' +
    items.filter((a) => a.provider === 'agy' && a.seat === undefined).length;
  for (const e of items) if (e.seat !== undefined && seats[e.seat]) refresh(e.seat);
  arrangeFloor(scanning);
}
function fit() {
  if (!desk.open || !localSeat(focus)) return;
  const term = terminals[activeSlot];
  const size = Math.min(
    18,
    Math.max(
      9,
      Math.floor(Math.min((termBox.clientWidth - 35) / COLS / 0.62, (innerHeight * 0.88 - 250) / ROWS / 1.22)),
    ),
  );
  term.options.fontSize = size;
  term.resize(COLS, ROWS);
}
function openDesk(i: number) {
  if (i < 0 || i >= 6 || modal()) return;
  autoSelect = false;
  if (!selected || (!localSeat(i) && !selected.people[i])) {
    notice('未能确认项目路径，暂不能启动终端。');
    return;
  }
  document.exitPointerLock?.();
  focus = i;
  selectedId = selected.people[i]?.id || '';
  activeSlot = selectedId ? -1 : selected.base + i;
  if (activeSlot >= 0) prepare(activeSlot);
  else viewer.open(selected.people[i]!);
  filterSteps.value = '';
  if (localSeat(i)) select.value = seats[activeSlot].provider;
  desk.showModal();
  termBox.replaceChildren();
  if (localSeat(i)) {
    const term = terminals[activeSlot];
    if (!term.element) term.open(termBox);
    else termBox.append(term.element);
    fit();
    send({ type: 'acquire', i: activeSlot, folder: selected.folder });
  }
  updateDesk();
}
function updateDesk() {
  if (!desk.open || focus < 0) return;
  const i = focus,
    seat = activeSlot >= 0 ? seats[activeSlot] : undefined,
    event = seat ? events.find((e) => e.seat === activeSlot) : events.find((e) => e.id === selectedId);

  byId('label').textContent = '0' + (i + 1) + '　/　' + (seat ? 'LOCAL TERMINAL' : 'DESKTOP SESSION');
  byId('controls').hidden = !seat;
  termBox.hidden = !seat || seat.state === 'idle';
  const pending = seat && owned() && (seat.state === 'idle' || seat.state === 'exit') && select.value !== seat.provider;
  byId('title').textContent = seat
    ? pending
      ? names[select.value as Provider] + '　·　待启动'
      : names[seat.provider] + '　·　' + seat.message
    : event?.name || '成员已离线';
  const history = !seat && event ? historyByMember.get(event.id) : undefined;
  byId('activityBar').hidden = !history?.steps?.length;
  byId('activityCount').textContent = '工作记录　' + (history?.steps?.length || 0) + ' 条';
  displaySteps(byId('timeline'), history, filterSteps.value);
  byId('detail').textContent = event
    ? [
        names[event.provider] + '　' + event.status + '　' + new Date(event.at).toLocaleString(),
        event.detail,
        selected?.folder || '项目路径未知',
        '会话 ' + event.id + (event.root && event.root !== event.id ? '　所属团队 ' + event.root : ''),
        ...(history?.steps?.length || seat
          ? []
          : ['原工具暂未提供工作详情，以下仅显示可用状态。', ...(records.get(event.id)?.slice(1) ?? [])]),
      ].join('\n')
    : seat
      ? '项目目录　' + selected?.folder + '　·　此电脑独立运行一个会话，离开工位后会继续运行。'
      : '已停止接收此成员的活动。';
  if (!seat) {
    byId('hint').textContent = connected ? '桌面会话 · 输入方式取决于当前工位' : '连接中断 · 上方为最后一次同步的活动';
    return;
  }
  const active = ['running', 'starting', 'stopping'].includes(seat.state);
  const writable = owned() && seat.state === 'running';
  byId('speakTerm').hidden = !writable;
  select.disabled = active || !owned();
  byId('take').hidden = owned();
  byId('stop').hidden = !owned() || !active;
  byId('interrupt').hidden = byId('esc').hidden = !writable;
  byId('launch').hidden = !owned() || active;
  byId('hooks').hidden = !owned() || active || selected?.folder !== projectFolder;
  terminals[activeSlot].options.disableStdin = !writable;
  byId('hint').textContent = !connected
    ? '连接中断，输入已锁定'
    : !owned()
      ? '当前只读 · 其他窗口交还后可接管'
      : active
        ? '输入直接送到此终端。Esc 仅交还键盘。'
        : '选择 Agent 后启动，使用原工具的账户与审批设置。';
  if (writable && document.activeElement !== byId('stop')) {
    fit();
    terminals[activeSlot].focus();
  }
}
function receive(m: Update) {
  switch (m.type) {
    case 'init': {
      const next = reconnect(projectFolder, m.folder, -1);
      if (next.type === 'reload') {
        // Discard the old WebGL scene, terminal scrollback and pending input together.
        connected = false;
        leave(false);
        ws.onmessage = null;
        ws.onclose = null;
        ws.close();
        location.reload();
        return;
      }
      projectFolder = m.folder;
      connected = true;
      if (!selected) {
        spaces = [[m.folder, 0]];
        arrangeFloor();
      }
      byId('led').textContent = '本机在线';
      byId('connection').classList.add('online');
      if (!room) {
        try {
          room = createHall(world, m.project, selected!.desks);
          enter(selected!);
          requestAnimationFrame(draw);
        } catch (e) {
          byId('info').textContent = '3D 场景初始化失败，请检查 WebGL 2 与硬件加速。' + String(e);
          return;
        }
      }
      byId('loading').hidden = true;
      if (activeSlot >= 0 && selected) send({ type: 'acquire', i: activeSlot, folder: selected.folder });
      break;
    }
    case 'delivery':
      viewer.delivery(m);
      break;
    case 'conversation':
      viewer.receive(m);
      break;
    case 'status': {
      prepare(m.i);
      const was = seats[m.i];
      seats[m.i] = m.seat;
      refresh(m.i);
      if (was.control !== m.seat.control || was.state !== m.seat.state) arrangeFloor();
      else if (desk.open && activeSlot === m.i) updateDesk();
      break;
    }
    case 'activity':
      if (m.lost && byId('lost').hidden) notice('看板已断开，请在工位目录重新关联。');
      byId('lost').hidden = !m.lost;
      observing = m.observing;
      byId('scan').textContent = m.errors?.length
        ? '暂时无法读取 ' + m.errors.join('、') + '，正在重试。'
        : m.scanning
          ? '正在检查本机桌面会话…'
          : '';
      byId('scan').hidden = !byId('scan').textContent;
      spaces = m.spaces ?? spaces;
      activities(m.items, m.scanning);
      break;
    case 'notice':
      notice(m.message);
      break;
    case 'screen':
      if (seats[m.i].state === 'idle') return;
      if (!m.frame.full && !screens[m.i]) return;
      screens[m.i] = renderFrame(localDesks[m.i], m.frame, screens[m.i]);
      if (selected && selected.base >= 0 && selected.desks.includes(localDesks[m.i]))
        room?.refresh(m.i - selected.base);
      break;
    case 'reset':
      terminals[m.i].reset();
      screens[m.i] = undefined;
      refresh(m.i);
      if (m.text) terminals[m.i].write(m.text);
      break;
    case 'data':
      terminals[m.i].write(m.text);
      break;
  }
}
function connect() {
  ws = new WebSocket('ws://' + location.host + '/ws');
  ws.onmessage = (e) => receive(JSON.parse(e.data));
  ws.onclose = () => {
    voice.cancel();
    viewer.disconnected();
    connected = false;
    byId('connection').classList.remove('online');
    byId('led').textContent = '正在重连';
    if (!room) byId('info').textContent = '请双击“启动办公室.cmd”获取登录链接，或在已启动的服务窗口按回车。';
    for (const seat of Object.values(seats)) seat.control = 'free';
    if (desk.open) updateDesk();
    setTimeout(connect, 2700);
  };
}
let last = 0;
function draw(now: number) {
  const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
  last = now;
  near = room!.update(dt, !modal() && connected);
  const label =
    near >= 0
      ? 'E　' +
        (localSeat(near)
          ? selected!.desks[near].name === '空闲工位'
            ? '启动新会话'
            : '接管 ' + selected!.desks[near].name
          : '打开 ' + selected!.desks[near].name)
      : locked()
        ? ''
        : '点击进入 · 自由走动';
  const btn = byId('action');
  btn.hidden = !label;
  if (btn.textContent !== label) btn.textContent = label;
  requestAnimationFrame(draw);
}
byId('action').onclick = () => (near >= 0 ? openDesk(near) : capture());
byId('list').onclick = directory;
byId('home').onclick = () => jump(-1);
byId('full').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    notice('请使用浏览器的全屏快捷键。');
  }
};
byId('take').onclick = () => send({ type: 'acquire', i: activeSlot, folder: selected?.folder });
select.onchange = updateDesk;
byId('launch').onclick = () => send({ type: 'start', i: activeSlot, provider: select.value as Provider });
byId('hooks').onclick = () => {
  const provider = select.value as Provider;
  if (
    confirm(
      '在此项目新建 ' +
        (provider === 'agy' ? '.agents' : '.codex') +
        '/hooks.json，记录本机工作状态？不会覆盖已有文件。',
    )
  )
    send({ type: 'hooks', i: activeSlot, provider });
};
byId('interrupt').onclick = () => send({ type: 'interrupt', i: activeSlot });
byId('esc').onclick = () => {
  send({ type: 'input', i: activeSlot, text: '\x1b' });
  terminals[activeSlot]?.focus();
};
byId('stop').onclick = () => {
  if (confirm('结束此工位的 Agent 进程？尚未完成的任务可能丢失。')) send({ type: 'stop', i: activeSlot });
};
byId('attach').onsubmit = (e) => {
  e.preventDefault();
  if (board.value.trim()) send({ type: 'observe', i: -1, text: board.value.trim() });
  board.value = '';
};
byId('detach').onclick = () => send({ type: 'observe', i: -1, text: '' });
document.querySelectorAll<HTMLButtonElement>('.close').forEach((b) => (b.onclick = () => leave()));
for (const d of [dir, desk])
  d.oncancel = (e) => {
    e.preventDefault();
    leave();
  };
window.addEventListener('resize', fit);
window.addEventListener(
  'keydown',
  (e) => {
    if (e.isComposing || e.repeat || e.altKey || e.metaKey || e.ctrlKey) return;
    if (modal()) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        leave();
      }
      return;
    }
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(e.code)) autoSelect = false;
    if (e.code === 'Tab') {
      e.preventDefault();
      directory();
    }
    if (e.code === 'KeyE' && near >= 0) {
      e.preventDefault();
      openDesk(near);
    }
  },
  true,
);
let downX = 0,
  downY = 0;
world.onpointerdown = (e) => {
  downX = e.clientX;
  downY = e.clientY;
};
world.onclick = (e) => {
  if (!locked() && Math.hypot(e.clientX - downX, e.clientY - downY) < 6) capture();
};
const key = new URLSearchParams(location.hash.slice(1)).get('key');
if (key) window.history.replaceState(null, '', '/');
async function boot() {
  if (key) await fetch('/api/link', { method: 'POST', body: key });
  connect();
}
boot().catch(() => {
  byId('info').textContent = '本机服务未响应，请重新打开办公室。';
});
