import type { Activity, Conversation, Request, Update } from '../../shared/m1';
import { folderKey } from '../discovery/rooms';
import './handoff.css';

type Delivery = Extract<Update, { type: 'delivery' }>;
export const publicReplyHint = '办公室会附加公开回信格式要求，原会话的历史回复可能不可见。';
const steps = {
  implement: '请在当前会话按以下方案组织实现和测试，回复改动与测试结果。',
  revise: '验收未通过。请按以下反馈修复并复测，回复结果。',
  review: '请按原方案验收以下改动和测试结果，回复是否通过、依据及需修复的问题。',
};
const modes = { queue: '排队', steer: '追加', wake: '唤醒', hook: '等待取件', sidecar: '直发', relay: '转达' };
const address = (row: Activity) => JSON.stringify([row.id, row.source, row.delivery?.key]);
function recipient(row: Activity) {
  if (row.source === 'swarm') return 'Swarm 负责人';
  return row.source === 'codex' ? 'Codex 原主会话' : 'Antigravity';
}
function sourceKey(row: Activity) {
  if (!row.project || !row.readable || row.seat !== undefined) return;
  // A Swarm board may expose history even when its desktop thread belongs to another project.
  const route = row.source === 'swarm' ? row.delivery : undefined;
  if (row.source === 'swarm' && (!route?.key || route.mode === 'relay')) return;
  return JSON.stringify([row.id, row.source, row.provider, folderKey(row.project), route?.stable || route?.key]);
}

export function handoff(send: (m: Request) => void, notice: (text: string) => void, all: () => Activity[]) {
  const host = document.getElementById('handoff')!;
  let current: ReturnType<typeof panel> | undefined;

  function panel(source: Activity, key: string) {
    const review = source.provider === 'codex';
    host.innerHTML = `<details><summary>项目交接 → ${review ? 'Antigravity' : 'Codex'}</summary>
      <div class="toolbar">
        <select aria-label="交接阶段"></select>
        <select aria-label="交接目标"></select>
        <button type="button" disabled>确认交接</button>
      </div>
      <p></p>
      <textarea rows="2" aria-label="交接内容" placeholder="选取公开回复或填写交接内容，请先移除敏感信息"></textarea>
      <small></small>
    </details><output></output>`;
    const details = host.querySelector('details')!;
    const [stage, target] = host.querySelectorAll('select');
    const draft = host.querySelector('textarea')!;
    const submit = host.querySelector('button')!;
    const status = host.querySelector('output')!;
    if (review) stage.append(new Option('提交验收', 'review'));
    else stage.append(new Option('方案交付', 'implement'), new Option('退回修复', 'revise'));

    let offline = false, options = '';
    let pending: { id: string; target: string; nonce: string; hook: boolean; label: string; text: string } | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const instruction = () => steps[stage.value as keyof typeof steps] + '仅使用原会话，不新建会话或成员。';
    const text = () => instruction() + '\n' + draft.value;
    function controls() {
      const size = text().length;
      host.querySelector('p')!.textContent = instruction();
      host.querySelector('small')!.textContent = size + '/4000 字' +
        (review ? ' · ' + publicReplyHint : '');
      submit.disabled = offline || !!pending || !target.value || !draft.value.trim() || size > 4000;
    }
    stage.onchange = target.onchange = draft.oninput = controls;
    function candidates() {
      const rows = all();
      if (!rows.some((row) => sourceKey(row) === key)) return [];
      return rows.filter((row) =>
        row.id !== source.id && row.root === row.id && row.seat === undefined &&
        row.project && folderKey(row.project) === folderKey(source.project!) &&
        row.delivery?.key && row.delivery.mode !== 'relay' &&
        (review
          ? row.provider === 'agy' && row.source === 'agy'
          : row.provider === 'codex' && (row.source === 'swarm' || row.source === 'codex')))
        .sort((a, b) => Number(b.source === 'swarm') - Number(a.source === 'swarm'));
    }
    function sync(disconnected: boolean) {
      offline = disconnected;
      if (offline && pending) uncertain();
      const list = candidates().map((row) => ({
        label: recipient(row) + ' · ' + row.id + ' · ' + modes[row.delivery!.mode], value: address(row),
      }));
      const next = JSON.stringify(list);
      if (options !== next) {
        const previous = target.value;
        options = next;
        target.replaceChildren(
          new Option(list.length ? '选择同项目原会话' : '暂无可用的同项目原会话', ''),
          ...list.map((o) => new Option(o.label, o.value)),
        );
        if (list.some((o) => o.value === previous)) target.value = previous;
      }
      if (offline) target.value = '';
      controls();
    }
    function uncertain() {
      if (!pending) return;
      clearTimeout(timer);
      status.textContent = pending.label + ' · 未确认送达，请在目标工位核实。不会自动重发。';
      pending = undefined;
      controls();
    }
    submit.onclick = () => {
      if (current?.key !== key) return;
      controls();
      if (submit.disabled) return;
      const dest = candidates().find((row) => address(row) === target.value);
      if (!dest?.delivery) return notice('目标或轮次已变化，请重新选择。');
      if (!globalThis.crypto?.randomUUID) return notice('当前浏览器无法生成消息编号。');
      const { id, delivery } = dest;
      const nonce = crypto.randomUUID();
      const label = stage.selectedOptions[0].text + ' → ' + recipient(dest) + ' · ' + id;
      pending = { id, nonce, target: delivery.key, hook: delivery.mode === 'hook', label, text: text() };
      status.textContent = label + ' · 等待交接回执…';
      timer = setTimeout(uncertain, 20_000);
      target.value = '';
      controls();
      send({ type: 'intervene', i: -1, id, nonce, target: delivery.key, text: pending.text });
    };
    return {
      key, sync,
      close() { clearTimeout(timer); },
      offer(article: HTMLElement, msg: Conversation['messages'][number]) {
        if (msg.role !== 'assistant' || !msg.text.trim()) return;
        const pick = document.createElement('button');
        pick.className = 'handoff-pick';
        pick.textContent = '用此回复交接';
        pick.onclick = () => {
          if (current?.key !== key) return;
          details.open = true;
          if (draft.value && draft.value !== msg.text) notice('请先清空已有交接内容。');
          else draft.value = msg.text;
          controls();
          draft.focus();
        };
        article.append(pick);
      },
      delivery(m: Delivery) {
        if (!pending || m.nonce !== pending.nonce || m.id !== pending.id || m.target !== pending.target) return;
        clearTimeout(timer);
        const sent = ['accepted', 'queued', 'picked'].includes(m.state);
        status.textContent = pending.label + ' · ' + m.message + (sent ? ' 请到目标工位查看回复。' : '');
        if (m.state === 'queued' && pending.hook) timer = setTimeout(uncertain, 190_000);
        else {
          if (sent && pending.text === text()) draft.value = '';
          pending = undefined;
        }
        controls();
      },
    };
  }
  function close() {
    current?.close();
    current = undefined;
    host.replaceChildren();
  }
  return {
    close,
    sync(row: Activity, offline: boolean) {
      const key = sourceKey(row);
      if (!key) return close();
      if (current && current.key !== key) close();
      if (!current && !all().length) return;
      current ??= panel(row, key);
      current.sync(offline);
    },
    offer(article: HTMLElement, msg: Conversation['messages'][number]) { current?.offer(article, msg); },
    delivery(m: Delivery) { current?.delivery(m); },
  };
}
