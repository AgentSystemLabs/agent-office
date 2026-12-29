import type { Activity, Request, Update, Conversation } from '../../shared/m1';
import { names } from '../../shared/m1';
import './thread.css';

type Delivery = Extract<Update, { type: 'delivery' }>;
type Receipt = Pick<Delivery, 'id' | 'target' | 'nonce'> & {
  hook: boolean;
  text: string;
  message: string;
  state: 'waiting' | Delivery['state'];
  timer?: ReturnType<typeof setTimeout>;
};
function waiting(receipt?: Receipt) {
  return receipt?.state === 'waiting' || (receipt?.state === 'queued' && receipt.hook);
}
const routes = {
  queue: '排入原会话，等待处理',
  hook: '等待原会话下次调用模型时取件',
  relay: '交给原会话负责人排队转达',
  steer: '向正在进行的对话追问',
};
function address({ id, provider, delivery }: Activity) {
  if (!delivery) return '';
  const { key, stable } = delivery;
  return JSON.stringify([id, provider, stable ? 'stable' : 'target', stable || key]);
}

export function threadViewer(
  send: (request: Request) => void,
  notice: (text: string) => void,
  cancelVoice?: () => void,
) {
  const el = (id: string) => document.getElementById(id)!;
  const chat = el('chat'),
    messages = el('messages'),
    draft = el('draft') as HTMLTextAreaElement,
    submit = el('sendDraft') as HTMLButtonElement,
    speak = el('speakDraft') as HTMLButtonElement,
    enable = el('enableBridge') as HTMLButtonElement,
    status = el('delivery');
  const drafts = new Map<string, string>();
  const receipts = new Map<string, Receipt>();
  let key = '';
  let row: Activity | undefined;
  let seq = 0,
    busy = false,
    pending = false,
    offline = false,
    work = false,
    older = false,
    requested: number | undefined,
    newestBefore: number | undefined,
    newestCount = 0,
    before: number | undefined;
  let items: Conversation['messages'] = [];
  function show(log: boolean) {
    work = log;
    chat.hidden = log;
    el('messagesTab').setAttribute('aria-pressed', String(!log));
    el('workTab').setAttribute('aria-pressed', String(log));
    el('desk').classList.toggle('chatMode', !!row && !work);
  }
  function request(previous = false, cursor = previous ? before : undefined) {
    if (!row?.readable) return;
    if (busy || offline) {
      if (!previous) pending = true;
      return;
    }
    if (!cursor) pending = false;
    busy = true;
    older = previous;
    requested = cursor;
    send({ type: 'conversation', id: row.id, request: ++seq, i: -1, before: cursor });
  }
  el('messagesTab').onclick = () => {
    show(false);
    request();
  };
  el('workTab').onclick = () => show(true);
  el('earlier').onclick = () => request(true);
  el('original').onclick = () => {
    if (row) send({ type: 'open-original', id: row.id, i: -1 });
  };
  function controls() {
    if (!row) return;
    const receipt = receipts.get(key);
    const over = draft.value.length > 4000;
    enable.hidden = row.provider !== 'agy' || row.setup !== true;
    enable.disabled = offline;
    el('route').textContent = row.delivery
      ? '发给 ' + row.name + ' · ' + routes[row.delivery.mode]
      : row.blocked || '只读 · 当前会话没有可用的输入通道';
    el('draftBar').hidden = el('draftHint').hidden = !row.delivery;
    speak.disabled = !row.delivery || offline || receipt?.state === 'waiting';
    submit.disabled = speak.disabled || waiting(receipt) || !draft.value.trim() || over;
    const message = over
      ? '消息超过 4000 个字符，请缩短后再发送。'
      : offline
        ? '连接中断，发送已暂停。'
        : receipt?.message || '';
    if (status.textContent !== message) status.textContent = message;
    status.hidden = !message;
    const warning = over || offline || ['failed', 'unknown', 'expired'].includes(receipt?.state || '');
    status.setAttribute('data-warning', String(warning));
  }
  function uncertain(k: string, receipt: Receipt) {
    if (!waiting(receipt)) return;
    updateReceipt(k, receipt, 'unknown', '未收到最终回执，请先在原会话核实。不会自动重发。');
  }
  function updateReceipt(k: string, receipt: Receipt, state: Delivery['state'], message: string) {
    const queued = receipt.state === 'queued';
    if (queued && !['picked', 'expired', 'unknown'].includes(state)) return;
    if (!queued && !['waiting', 'unknown'].includes(receipt.state)) return;
    clearTimeout(receipt.timer);
    receipt.state = state;
    receipt.message = message;
    // Antigravity allows one ticket per conversation and expires it after three minutes.
    if (state === 'queued' && receipt.hook) receipt.timer = setTimeout(uncertain, 190_000, k, receipt);
    const value = k === key ? draft.value : drafts.get(k);
    if (state === 'queued' || state === 'accepted' || state === 'picked') {
      if (!queued && value === receipt.text) {
        drafts.delete(k);
        if (k === key) draft.value = '';
      }
    } else if (!value) {
      if (k === key) draft.value = receipt.text;
      else drafts.set(k, receipt.text);
    }
    if (key === k) controls();
  }
  function deliver() {
    if (!row?.delivery || offline || !draft.value.trim() || draft.value.length > 4000) return;
    const last = receipts.get(key);
    if (waiting(last)) return;
    if (last?.state === 'unknown' && last.text === draft.value && !confirm('上次发送结果待核实，仍要再次发送吗？'))
      return;
    if (!globalThis.crypto?.randomUUID) return notice('当前浏览器无法生成消息编号，请在本机安全环境中打开办公室。');
    cancelVoice?.();
    const receipt: Receipt = {
      id: row.id,
      target: row.delivery.key,
      hook: row.delivery.mode === 'hook',
      nonce: crypto.randomUUID(),
      text: draft.value,
      state: 'waiting',
      message: '正在发送，等待回执…',
    };
    receipts.set(key, receipt);
    receipt.timer = setTimeout(uncertain, 20_000, key, receipt);
    controls();
    send({ type: 'intervene', i: -1, id: row.id, target: row.delivery.key, nonce: receipt.nonce, text: receipt.text });
  }
  submit.onclick = deliver;
  draft.oninput = controls;
  draft.onkeydown = (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey)
      return;
    e.preventDefault();
    if (!e.repeat) deliver();
  };
  enable.onclick = () => {
    if (offline || row?.provider !== 'agy' || row.setup !== true) return;
    if (
      confirm(
        '将为当前用户的 Antigravity 启用 PreInvocation 钩子，影响所有项目。仅指定会话会在下次模型调用前取件。确认启用？',
      )
    )
      send({ type: 'enable-bridge', i: -1 });
  };
  function close() {
    if (row) cancelVoice?.();
    if (key && draft.value) drafts.set(key, draft.value);
    else drafts.delete(key);
    key = '';
    row = undefined;
    draft.value = '';
    seq++;
    busy = false;
    pending = false;
    items = [];
    before = undefined;
    messages.replaceChildren();
    el('threadPanel').hidden = true;
    show(false);
  }
  function open(item: Activity) {
    close();
    row = item;
    key = address(row);
    el('threadPanel').hidden = false;
    el('messagesTab').hidden = !row.readable;
    el('original').hidden = !row.readable || row.provider !== 'codex';
    el('earlier').hidden = true;
    el('oversized').hidden = true;
    draft.value = drafts.get(key) ?? '';
    controls();
    show(!row.readable);
    messages.textContent = '正在读取此会话…';
    if (!work) request();
  }
  return {
    close,
    open,
    disconnected() {
      cancelVoice?.();
      seq++;
      busy = false;
      offline = true;
      pending = true;
      for (const [k, receipt] of receipts) uncertain(k, receipt);
      controls();
    },
    delivery(m: Delivery) {
      const match = [...receipts].find(([, r]) => r.nonce === m.nonce && r.id === m.id && r.target === m.target);
      if (match) updateReceipt(...match, m.state, m.message);
    },
    sync(item?: Activity) {
      offline = false;
      if (!row) return;
      if (!item || item.id !== row.id) {
        close();
        return;
      }
      if (key !== address(item) || row.readable !== item.readable) return open(item);
      if (row.delivery?.key !== item.delivery?.key) cancelVoice?.();
      const changed = row.at !== item.at;
      row = item;
      controls();
      if ((changed || pending) && !work) request();
    },
    receive(m: Extract<Update, { type: 'conversation' }>) {
      if (!row || row.id !== m.id || m.request !== seq) return;
      busy = false;
      if (m.error) {
        messages.textContent = m.error;
        if (pending && !work) request();
        return;
      }
      const height = chat.scrollHeight,
        top = chat.scrollTop,
        tail = height - top - chat.clientHeight < 45;
      const first = !items.length;
      const incoming = m.page.messages;
      if (m.page.skipped) el('oversized').hidden = false;
      if (!incoming.length && m.page.before && (!requested || m.page.before < requested)) {
        request(older, m.page.before);
        return;
      }
      if (older) {
        items = [...incoming, ...items];
        before = m.page.before;
      } else {
        // Identical messages can share timestamps. Only a matching page boundary proves continuity.
        if (first || newestBefore !== m.page.before) {
          items = incoming;
          before = m.page.before;
        } else items = [...items.slice(0, items.length - newestCount), ...incoming];
        newestBefore = m.page.before;
        newestCount = incoming.length;
      }
      el('earlier').hidden = !before;
      messages.replaceChildren(
        ...items.map((msg) => {
          const article = document.createElement('article');
          article.className = msg.role;
          const title = document.createElement('b');
          title.textContent =
            (msg.role === 'user' ? '你' : names[row!.provider]) + '　' + new Date(msg.at).toLocaleString();
          const body = document.createElement('p');
          body.textContent = msg.text;
          article.append(title, body);
          return article;
        }),
      );
      if (!items.length) messages.textContent = '此页没有可显示的公开消息，可查看工作记录。';
      if (row.provider === 'agy') {
        const tip = document.createElement('small');
        tip.textContent = '此来源仅能确认用户输入，模型操作请查看工作记录。';
        messages.prepend(tip);
      }
      if (older) chat.scrollTop = top + chat.scrollHeight - height;
      else if (tail || first) chat.scrollTop = chat.scrollHeight;
      if (pending && !work) request();
    },
  };
}
