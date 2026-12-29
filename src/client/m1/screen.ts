import { paintScreen } from '../features/workers/laptop';
import type { ScreenState } from '../state/store';
import type { Activity, Picture, Seat } from '../../shared/m1';
import { names } from '../../shared/m1';
import type { Desk } from './room';
import { monitorSteps } from './activity';

export function newDesk(): Desk {
  const screen = document.createElement('canvas');
  screen.width = 1152;
  screen.height = 648;
  return { name: '', subtitle: '', status: '', busy: false, screen };
}
export function renderFrame(desk: Desk, frame: Picture, last?: ScreenState): ScreenState {
  const lines = frame.full || !last ? [] : last.lines;
  for (const [y, runs] of Object.entries(frame.lines)) lines[Number(y)] = runs;
  const view = { cols: frame.cols, rows: frame.rows, cursor: frame.cursor, lines, version: (last?.version || 0) + 1 };
  const c = desk.screen;
  paintScreen(c.getContext('2d')!, c.width, c.height, view, undefined, 24);
  return view;
}

export function describe(desk: Desk, index: number, seat?: Seat, event?: Activity, hasImage = false) {
  desk.occupied = !!event || seat?.state === 'running' || seat?.state === 'starting';
  desk.name = seat ? names[seat.provider] : event?.name || '空闲工位';
  const mode = event?.delivery?.mode;
  const access = mode
    ? {
        steer: '可插话',
        wake: '直接发送',
        sidecar: '原会话唤醒',
        queue: '可排队',
        hook: '下次调用',
        relay: '负责人转达',
      }[mode]
    : '只读';
  desk.subtitle = seat ? '本机终端' : event ? names[event.provider] + ' · ' + access : '可启动会话';
  desk.status = seat && seat.state !== 'running' ? seat.message : event?.status || seat?.message || '等待会话';
  desk.busy =
    !!event &&
    (event.live ?? /执行|处理|思考|开始|工作中|运行中/.test(event.status)) &&
    (!seat || seat.state === 'running');
  if (seat && hasImage) return;
  const ctx = desk.screen.getContext('2d')!;
  ctx.fillStyle = '#0b192b';
  ctx.fillRect(0, 0, 1152, 648);
  const accent = index === 0 ? '#8bf3ce' : index === 1 ? '#a5bfff' : event ? '#ffae84' : '#8199b6';
  ctx.fillStyle = accent;
  ctx.fillRect(60, 55, 18, 18);
  ctx.font = '600 26px Consolas, monospace';
  ctx.fillText(
    '0' + (index + 1) + '   /   ' + (seat ? 'LOCAL PTY' : event?.source === 'swarm' ? 'SWARM' : 'DESKTOP'),
    98,
    75,
  );
  ctx.fillStyle = '#e6edf7';
  if (event?.steps?.length) {
    ctx.font = '600 48px Segoe UI, Microsoft YaHei';
    ctx.fillText(desk.name, 50, 150, 712);
    ctx.fillStyle = accent;
    ctx.font = '35px Microsoft YaHei';
    ctx.fillText(desk.status, 804, 148, 300);
    monitorSteps(ctx, event.steps);
  } else {
    ctx.font = '600 64px Segoe UI, Microsoft YaHei, sans-serif';
    ctx.fillText(desk.name, 60, 210, 1030);
    ctx.fillStyle = accent;
    ctx.font = '38px Microsoft YaHei, sans-serif';
    ctx.fillText(desk.status, 60, 298, 1010);
    ctx.font = '32px Microsoft YaHei, sans-serif';
    ctx.fillStyle = '#b1c7dc';
    const detail = event?.detail || (seat ? '按 E 查看终端与启动选项' : '按 E 选择 Codex 或反重力，启动独立会话');
    for (let i = 0; i < 3; i++) ctx.fillText(detail.slice(i * 31, (i + 1) * 31), 60, 377 + i * 48, 1020);
  }
  ctx.fillStyle = '#213a56';
  ctx.fillRect(60, 540, 1030, 2);
  ctx.fillStyle = accent;
  ctx.font = '28px Consolas, Microsoft YaHei';
  ctx.fillText(desk.subtitle + (event ? '   /   E 查看工作详情' : ''), 60, 595);
  if (event) ctx.fillText(new Date(event.at).toLocaleTimeString(), 840, 595);
}
