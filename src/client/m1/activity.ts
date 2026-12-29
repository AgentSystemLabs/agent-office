import { stepNames, type Activity, type WorkStep } from '../../shared/m1';

// Keep a short local scrollback while a member stays in the same project.
export function mergeHistory(item: Activity, previous?: Activity): Activity {
  if (!previous || previous.project !== item.project || previous.id !== item.id) return item;
  const steps = [...(item.steps ?? [])];
  const seen = new Set(steps.map((step) => JSON.stringify(step)));
  for (const step of previous.steps ?? []) {
    if (!seen.has(JSON.stringify(step))) steps.push(step);
    if (steps.length >= 120) break;
  }
  return { ...item, steps: steps.sort((a, b) => b.at - a.at) };
}

// Prefer specific work over generic tool notifications on the small 3D monitor.
function highlights(steps: WorkStep[]) {
  const sorted = [...steps].sort((a, b) => Number(b.kind === 'task') - Number(a.kind === 'task'));
  const unique = sorted.filter((s, i) => sorted.findIndex((other) => other.text === s.text) === i);
  const generic = (s: WorkStep) => Number(['工具已返回', '其他工具', '执行代码', '等待结果', '终端'].includes(s.text));
  return unique.sort((a, b) => generic(a) - generic(b));
}
export function headline(item: Activity) {
  return highlights(item.steps ?? [])[0]?.text || item.detail;
}

export function displaySteps(panel: HTMLElement, event?: Activity, filter = '') {
  const entries = event?.steps ?? [];
  panel.hidden = !entries.length;
  if (!entries.length) {
    panel.replaceChildren();
    delete panel.dataset.member;
    delete panel.dataset.stamp;
    return;
  }
  const key = event!.id + ':' + filter;
  const previous = panel.dataset.member === key ? panel.scrollTop : 0;
  const task = entries.find((step) => step.kind === 'task');
  const lines = filter
    ? entries.filter((s) => s.kind === filter)
    : task
      ? [task, ...entries.filter((s) => s !== task)]
      : entries;
  const stamp = JSON.stringify(lines);
  if (panel.dataset.member === key && panel.dataset.stamp === stamp) return;
  panel.dataset.member = key;
  panel.dataset.stamp = stamp;
  const oldHeight = panel.scrollHeight;
  panel.replaceChildren(
    ...lines.map((step) => {
      const row = document.createElement('p');
      row.dataset.kind = step.kind;
      const time = document.createElement('time');
      time.textContent = new Date(step.at).toTimeString().slice(0, 8);
      const label = document.createElement('b');
      label.textContent = stepNames[step.kind];
      const content = document.createElement('span');
      content.textContent = step.text;
      row.append(time, label, content);
      return row;
    }),
  );
  if (!lines.length) {
    const empty = document.createElement('p');
    empty.textContent = '暂无该类记录';
    empty.style.display = 'block';
    panel.append(empty);
  }
  panel.scrollTop = previous > 0 ? previous + panel.scrollHeight - oldHeight : 0;
}

export function monitorSteps(ctx: CanvasRenderingContext2D, steps: WorkStep[]) {
  const lines = highlights(steps);
  let y = 224;
  for (const step of lines) {
    if (y > 508) break;
    ctx.font = 'bold 33px Microsoft YaHei';
    ctx.fillStyle = step.kind === 'task' ? '#ffb88a' : '#86f2d1';
    ctx.fillText(stepNames[step.kind], 50, y);
    ctx.font = '34px Consolas, Microsoft YaHei';
    ctx.fillStyle = '#eef5ff';
    let line = '',
      wrapped = false;
    for (const char of step.text.slice(0, 150)) {
      if (ctx.measureText(line + char).width > 920) {
        if (wrapped || y > 450 || step.kind === 'tool') {
          line += '…';
          break;
        }
        ctx.fillText(line, 153, y);
        y += 49;
        wrapped = true;
        line = '';
      }
      line += char;
    }
    ctx.fillText(line, 153, y);
    y += 61;
  }
}
