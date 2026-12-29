import type { Activity, Request, Update, Conversation } from '../../shared/m1';
import { names } from '../../shared/m1';
import { handoff, publicReplyHint } from './handoff';
import './thread.css';

type Delivery = Extract<Update, { type: 'delivery' }>;
type Receipt = Pick<Delivery, 'id' | 'target' | 'nonce'> & {
  mode: NonNullable<Activity['delivery']>['mode'];
  sentAt: number;
  text: string;
  message: string;
  state: 'waiting' | Delivery['state'];
  timer?: ReturnType<typeof setTimeout>;
};
function waiting(receipt?: Receipt) {
  return receipt?.state === 'waiting' || (receipt?.state === 'queued' && receipt.mode === 'hook');
}
const routes = {
  queue: '排入原会话，等待处理',
  hook: '等待原会话下次调用模型时取件。' + publicReplyHint,
  relay: '交给原会话负责人排队转达',
  steer: '直接追加到原会话当前轮次',
  wake: '直接在原会话发起新一轮',
  sidecar: '通过 Sidecar 直接发送到原会话。' + publicReplyHint,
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
  all: () => Activity[] = () => [],
) {
  const el = (id: string) => document.getElementById(id)!;
  const transfer = handoff(send, notice, all);
  const chat = el('chat'),
    messages = el('messages'),
    draft = el('draft') as HTMLTextAreaElement,
    submit = el('sendDraft') as HTMLButtonElement,
    speak = el('speakDraft') as HTMLButtonElement,
    enable = el('enableBridge') as HTMLButtonElement,
    sidecar = el('enableSidecar') as HTMLButtonElement,
    status = el('delivery');
  const drafts = new Map<string, string>();
  const receipts = new Map<string, Receipt>();
  let key = '';
  let row: Activity | undefined;
  let seq = 0,
    busy = false,
    pending = false,
    loadOlder = false,
    offline = false,
    work = false,
    older = false,
    requested: number | undefined,
    newestBefore: number | undefined,
    newestCount = 0,
    before: number | undefined;
  let items: Conversation['messages'] = [];
  let poll: ReturnType<typeof setTimeout> | undefined;
  let replyAfter = 0;
  let replyHint = '';
  const waitingReply = ' 正在等待新的公开回复…';
  const readingHistory = () => chat.scrollHeight - chat.scrollTop - chat.clientHeight >= 45;
  function unchanged(page: Conversation) {
    if (!items.length || newestBefore !== page.before || newestCount !== page.messages.length) return false;
    return page.messages.every((msg, i) => {
      const prev = items[items.length - newestCount + i];
      return msg.role === prev.role && msg.at === prev.at && msg.text === prev.text;
    });
  }
  function stopPolling(hint = '') {
    clearTimeout(poll);
    poll = undefined;
    replyHint = hint;
  }
  function followReplies(receipt: Receipt) {
    const until = Date.now() + 120_000;
    replyAfter = receipt.mode === 'hook' ? Date.now() : receipt.sentAt;
    replyHint = waitingReply;
    function refresh() {
      if (Date.now() >= until) {
        stopPolling(' 自动刷新已结束，请在原会话核对回复。');
        controls();
        return;
      }
      poll = setTimeout(refresh, 3000);
      if (!work && !busy) request();
    }
    refresh();
  }
  function show(log: boolean) {
    work = log;
    chat.hidden = log;
    el('messagesTab').setAttribute('aria-pressed', String(!log));
    el('workTab').setAttribute('aria-pressed', String(log));
    el('desk').classList.toggle('chatMode', !!row && !work);
  }
  function request(previous = false, cursor = previous ? before : undefined) {
    if (!row?.readable) return;
    if (!previous && poll !== undefined && readingHistory()) return;
    if (busy || offline) {
      if (!previous) pending = true;
      else if (busy && !older) loadOlder = true;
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
    sidecar.hidden = row.provider !== 'agy' || row.setupSidecar !== true;
    sidecar.disabled = enable.disabled = offline;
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
        : (receipt?.message ?? '') + replyHint;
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
    if (state === 'queued' && receipt.mode === 'hook') receipt.timer = setTimeout(uncertain, 190_000, k, receipt);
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
    if (key === k) {
      const directQueue = state === 'queued' && receipt.mode === 'queue';
      if (row?.readable && !offline && (state === 'accepted' || state === 'picked' || directQueue)) followReplies(receipt);
      controls();
    }
  }
  function deliver() {
    if (!row?.delivery || offline || !draft.value.trim() || draft.value.length > 4000) return;
    const last = receipts.get(key);
    if (waiting(last)) return;
    if (last?.state === 'unknown' && last.text === draft.value && !confirm('上次发送结果待核实，仍要再次发送吗？'))
      return;
    if (!globalThis.crypto?.randomUUID) return notice('当前浏览器无法生成消息编号，请在本机安全环境中打开办公室。');
    cancelVoice?.();
    stopPolling();
    const receipt: Receipt = {
      id: row.id,
      target: row.delivery.key,
      mode: row.delivery.mode,
      sentAt: Date.now(),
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
  sidecar.onclick = () => {
    if (offline || row?.provider !== 'agy' || row.setupSidecar !== true) return;
    if (
      confirm(
        '将为当前用户安装全局 Antigravity Sidecar。安装后需在应用的 Automations 页面手动启用，才能直接发送到原会话。本机进程参数可能显示消息正文。确认安装？',
      )
    )
      send({ type: 'enable-sidecar', i: -1 });
  };
  function close() {
    transfer.close();
    stopPolling();
    if (row) cancelVoice?.();
    if (key && draft.value) drafts.set(key, draft.value);
    else drafts.delete(key);
    key = '';
    row = undefined;
    draft.value = '';
    seq++;
    busy = false;
    pending = false;
    loadOlder = false;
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
    transfer.sync(row, offline);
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
      stopPolling();
      seq++;
      busy = false;
      loadOlder = false;
      offline = true;
      pending = true;
      if (row) transfer.sync(row, offline);
      for (const [k, receipt] of receipts) uncertain(k, receipt);
      controls();
    },
    delivery(m: Delivery) {
      transfer.delivery(m);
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
      transfer.sync(row, offline);
      controls();
      if ((changed || pending) && !work) request();
    },
    receive(m: Extract<Update, { type: 'conversation' }>) {
      if (!row || row.id !== m.id || m.request !== seq) return;
      busy = false;
      if (loadOlder) {
        loadOlder = false;
        request(true);
        return;
      }
      if (!older && poll !== undefined && readingHistory()) return;
      if (m.error) {
        if (!items.length) messages.textContent = m.error;
        else if (poll === undefined) notice(m.error);
        else {
          replyHint = ' ' + m.error;
          controls();
        }
        if (pending && !work) request();
        return;
      }
      const height = chat.scrollHeight,
        top = chat.scrollTop,
        tail = !readingHistory();
      const first = !items.length;
      const incoming = m.page.messages;
      if (m.page.skipped) el('oversized').hidden = false;
      if (!incoming.length && m.page.before && (!requested || m.page.before < requested)) {
        request(older, m.page.before);
        return;
      }
      if (!older && poll !== undefined) {
        if (incoming.some((msg) => msg.role === 'assistant' && msg.at > replyAfter))
          stopPolling(' 原会话有新的公开回复。');
        else replyHint = waitingReply;
        controls();
        // Keep the selection and focused message button when a poll returns the same page.
        if (unchanged(m.page)) {
          if (pending && !work) request();
          return;
        }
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
          transfer.offer(article, msg);
          return article;
        }),
      );
      if (!items.length) messages.textContent = '此页没有可显示的公开消息，可查看工作记录。';
      if (row.provider === 'agy') {
        const tip = document.createElement('small');
        tip.textContent = '这里只显示可核实的公开消息。未显示的回复请在 Antigravity 原会话中查看。';
        messages.prepend(tip);
      }
      if (older) chat.scrollTop = top + chat.scrollHeight - height;
      else if (tail || first) chat.scrollTop = chat.scrollHeight;
      if (pending && !work) request();
    },
  };
}
