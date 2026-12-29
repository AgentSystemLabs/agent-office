import type { Activity, Request, Update, Conversation } from '../../shared/m1';
import { names } from '../../shared/m1';
import { handoff, publicReplyHint } from './handoff';
import './thread.css';

type Delivery = Extract<Update, { type: 'delivery' }>;
type Receipt = Pick<Delivery, 'id' | 'target' | 'nonce'> & {
  mode: NonNullable<Activity['delivery']>['mode'];
  replyAfter: number;
  replyUntil?: number;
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
  relay: '转达请求将发给原负责人，成员是否收到需另行核实',
  steer: '直接追加到原会话当前轮次',
  wake: '直接在原会话发起新一轮',
  sidecar: '通过 Sidecar 直接发送到原会话。' + publicReplyHint,
};
const pageLimit = 20;
const historySources = {
  desktop: '反重力桌面公开索引',
  partial: '反重力 · 仅部分公开记录',
  swarm: '反重力 · 成员公开看板与会话',
};
function isReply(msg: Conversation['messages'][number]) {
  return !msg.board && msg.role === 'assistant';
}
function address({ id, root, provider, delivery }: Activity) {
  if (!delivery) return '';
  const { key, stable, mode } = delivery;
  return JSON.stringify([id, root, provider, mode === 'relay', stable ? 'stable' : 'target', stable || key]);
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
    earlier = el('earlier') as HTMLButtonElement,
    load = el('loadHistory') as HTMLButtonElement,
    draft = el('draft') as HTMLTextAreaElement,
    submit = el('sendDraft') as HTMLButtonElement,
    speak = el('speakDraft') as HTMLButtonElement,
    local = el('localDraft') as HTMLButtonElement,
    file = el('voiceFile') as HTMLInputElement,
    enable = el('enableBridge') as HTMLButtonElement,
    sidecar = el('enableSidecar') as HTMLButtonElement,
    status = el('delivery');
  const drafts = new Map<string, string>();
  const receipts = new Map<string, Receipt>();
  let key = '';
  let row: Activity | undefined;
  let missingId: string | undefined;
  let seq = 0,
    busy: { id: string; request: number } | undefined,
    pending = false,
    loadOlder = false,
    continuous = false,
    paused = false,
    pages = 0,
    history: Conversation['history'],
    offline = false,
    work = false,
    older = false,
    requested: number | undefined,
    newestBefore: number | undefined,
    newestCount = 0,
    before: number | undefined;
  let items: Conversation['messages'] = [];
  let historyTip: HTMLElement | undefined;
  let poll: ReturnType<typeof setTimeout> | undefined;
  let replyHint = '';
  const waitingReply = ' 正在等待新的公开回复…';
  const readingHistory = () => chat.scrollHeight - chat.scrollTop - chat.clientHeight >= 45;
  function historyControls() {
    el('historyBar').hidden = work || !row?.readable;
    earlier.hidden = load.hidden = !before;
    earlier.disabled = offline || continuous || loadOlder || (busy?.request === seq && older);
    load.disabled = !continuous && earlier.disabled;
    load.textContent = continuous ? '暂停加载' : paused ? '继续加载' : '加载全部';
    const source = history ? historySources[history] : row?.provider === 'agy' ? '反重力公开记录' : 'Codex 公开记录';
    const progress = continuous ? ' · 加载中 ' + pages + '/' + pageLimit + ' 页' : paused && before ? ' · 已暂停' : '';
    const summary = source + ' · 已加载 ' + items.length + ' 条' + progress;
    if (el('historyStatus').textContent !== summary) el('historyStatus').textContent = summary;
  }
  function unchanged(page: Conversation) {
    if (!items.length || newestBefore !== page.before || newestCount !== page.messages.length) return false;
    return page.messages.every((msg, i) => {
      const prev = items[items.length - newestCount + i];
      return msg.role === prev.role && msg.board === prev.board && msg.at === prev.at && msg.text === prev.text;
    });
  }
  function stopPolling(hint = '') {
    clearTimeout(poll);
    poll = undefined;
    replyHint = hint;
  }
  function followReplies(receipt?: Receipt) {
    if (!receipt?.replyUntil || !row?.readable || offline) return;
    const until = receipt.replyUntil;
    replyHint = waitingReply;
    let started = false;
    function refresh() {
      if (Date.now() >= until) {
        stopPolling(' 自动刷新已结束，请在原会话核对回复。');
        controls();
        return;
      }
      poll = setTimeout(refresh, 3000);
      if (!work && !busy && (!started || !paused)) {
        started = true;
        request();
      }
    }
    refresh();
  }
  function show(log: boolean) {
    if (work !== log) cancelVoice?.();
    work = log;
    if (log) {
      paused ||= continuous;
      continuous = loadOlder = false;
      seq++;
    }
    historyControls();
    chat.hidden = log;
    el('messagesTab').setAttribute('aria-pressed', String(!log));
    el('workTab').setAttribute('aria-pressed', String(log));
    el('desk').classList.toggle('chatMode', !!row && !work);
  }
  function request(previous = false, cursor = previous ? before : undefined) {
    if (!row?.readable || work) return;
    if (!previous && busy?.request === seq && (older || loadOlder)) return;
    if (!previous && !cursor && items.length && readingHistory()) {
      pending = true;
      return;
    }
    if (busy || offline) {
      if (!previous) pending = true;
      else loadOlder = true;
      historyControls();
      return;
    }
    if (!cursor) {
      pages = 0;
      paused = false;
      pending = false;
    }
    pages++;
    busy = { id: row.id, request: ++seq };
    older = previous;
    requested = cursor;
    historyControls();
    send({ type: 'conversation', ...busy, i: -1, before: cursor });
  }
  chat.onscroll = () => {
    if (pending && !busy && !offline && !readingHistory()) request();
  };
  el('messagesTab').onclick = () => {
    show(false);
    request();
  };
  el('workTab').onclick = () => show(true);
  function more(all: boolean) {
    if (!before || work || offline || earlier.disabled) return;
    pages = 0;
    paused = false;
    continuous = all;
    request(true);
  }
  earlier.onclick = () => more(false);
  load.title = '每次最多连续加载 ' + pageLimit + ' 页，可随时暂停';
  load.onclick = () => {
    if (!continuous) return more(true);
    paused = true;
    continuous = false;
    historyControls();
  };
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
    const relay = row.delivery?.mode === 'relay';
    const direct = row.root !== row.id && row.delivery?.mode !== 'hook';
    const recipient = relay ? '请负责人转达给 ' : direct ? '直达成员 ' : '发给 ';
    submit.textContent = relay ? '请负责人转达' : '发送';
    el('route').textContent = row.delivery
      ? recipient + row.name + ' · ' + routes[row.delivery.mode]
      : row.blocked || '只读 · 当前会话没有可用的输入通道';
    el('draftBar').hidden = el('draftHint').hidden = !row.delivery;
    speak.disabled = local.disabled = file.disabled = !row.delivery || offline || receipt?.state === 'waiting';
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
    const directQueue = state === 'queued' && receipt.mode === 'queue';
    if (receipt.mode !== 'relay' && (state === 'accepted' || state === 'picked' || directQueue)) {
      if (state === 'picked') receipt.replyAfter = Math.max(receipt.replyAfter, Date.now());
      receipt.replyUntil = Date.now() + 120_000;
      // Display the polling state separately so a completed receipt never says it is still waiting.
      receipt.message = message.replace(/，(?:等待(?:公开)?回复|等待处理|请等候原会话响应)。$/, '。');
    }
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
      followReplies(receipt);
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
      replyAfter: Date.now(),
      nonce: crypto.randomUUID(),
      text: draft.value,
      state: 'waiting',
      message: '正在发送，等待回执…',
    };
    for (const msg of items) if (isReply(msg)) receipt.replyAfter = Math.max(receipt.replyAfter, msg.at);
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
  function resetHistory() {
    seq++;
    pending = loadOlder = continuous = paused = false;
    history = before = newestBefore = undefined;
    newestCount = pages = 0;
    items = [];
    messages.replaceChildren();
    el('oversized').hidden = true;
  }
  function close() {
    missingId = undefined;
    transfer.close();
    stopPolling();
    if (row) cancelVoice?.();
    speak.disabled = local.disabled = file.disabled = true;
    if (key && draft.value) drafts.set(key, draft.value);
    else drafts.delete(key);
    key = '';
    row = undefined;
    draft.value = '';
    // The server reads one page per socket. Drain a stale request before opening the next one.
    resetHistory();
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
    draft.value = drafts.get(key) ?? '';
    transfer.sync(row, offline);
    show(!row.readable);
    messages.textContent = '正在读取此会话…';
    if (!work) request();
    followReplies(receipts.get(key));
    controls();
  }
  return {
    close,
    open,
    disconnected() {
      cancelVoice?.();
      stopPolling();
      seq++;
      busy = undefined;
      loadOlder = continuous = false;
      offline = true;
      pending = true;
      historyControls();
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
      if (offline && row) {
        resetHistory();
        messages.textContent = '正在读取此会话…';
        pending = true;
        historyControls();
      }
      offline = false;
      if (!row) {
        if (item && item.id === missingId) open(item);
        return;
      }
      if (!item || item.id !== row.id) {
        // A waking member can disappear for a scan. Retain only the selected ID, never its route.
        const selected = !item ? row.id : undefined;
        close();
        missingId = selected;
        return;
      }
      if (
        key !== address(item) || row.readable !== item.readable || row.provider !== item.provider || row.root !== item.root
      ) return open(item);
      if (row.delivery?.key !== item.delivery?.key || row.delivery?.mode !== item.delivery?.mode) cancelVoice?.();
      pending ||= row.at !== item.at;
      row = item;
      transfer.sync(row, offline);
      controls();
      if (pending && !busy && !work && !paused) request();
    },
    receive(m: Extract<Update, { type: 'conversation' }>) {
      if (!busy || busy.id !== m.id || m.request !== busy.request) return;
      busy = undefined;
      if (loadOlder) {
        loadOlder = false;
        if (paused) historyControls();
        else request(true);
        return;
      }
      if (!row || m.request !== seq) {
        if (pending && !work) request();
        return;
      }
      if (!older && items.length && readingHistory()) {
        pending = true;
        return;
      }
      if (m.error) {
        paused = older && !!before;
        continuous = false;
        historyControls();
        if (!items.length) messages.textContent = m.error;
        else if (poll === undefined) notice(m.error);
        else {
          replyHint = ' ' + m.error;
          controls();
        }
        if (pending && !paused && !work) request();
        return;
      }
      const height = chat.scrollHeight,
        top = chat.scrollTop,
        tail = !readingHistory();
      const first = !items.length;
      const incoming = m.page.messages;
      const next = m.page.before;
      if (next !== undefined && (!Number.isSafeInteger(next) || next <= 0 || (requested && next >= requested))) {
        continuous = false;
        paused = true;
        historyControls();
        if (!items.length) messages.textContent = '历史页码无效，请刷新会话。';
        return;
      }
      if (!requested || !history || m.page.history === 'swarm' || (history !== 'swarm' && m.page.history === 'partial'))
        history = m.page.history;
      if (m.page.skipped) el('oversized').hidden = false;
      if (!incoming.length && next && !paused && pages < pageLimit) {
        request(older, next);
        return;
      }
      const receipt = receipts.get(key);
      if (!older && receipt?.replyUntil) {
        if (incoming.some((msg) => isReply(msg) && msg.at > receipt.replyAfter)) {
          receipt.replyUntil = undefined;
          receipt.message += ' 原会话有新的公开回复。';
          stopPolling();
        } else if (poll !== undefined) replyHint = waitingReply;
        controls();
        // Keep the selection and focused message button when a poll returns the same page.
        if (unchanged(m.page)) {
          historyControls();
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
      if (!before || pages >= pageLimit) {
        paused = !!before && (continuous || !incoming.length);
        continuous = false;
      }
      historyControls();
      const prepend = older && !first;
      const assistant = (row.id === row.root ? '' : row.name + ' · ') + names[row.provider];
      const boardAuthor = { member: row.name + ' · 看板发言', mention: 'Swarm 看板 · 提到此成员' };
      const articles = (prepend ? incoming : items).map((msg) => {
        const article = document.createElement('article');
        article.className = msg.board ? 'board' : msg.role;
        const title = document.createElement('b');
        const author = msg.board ? boardAuthor[msg.board] : msg.role === 'user' ? '你' : assistant;
        title.textContent = author + '　' + new Date(msg.at).toLocaleString();
        const body = document.createElement('p');
        body.textContent = msg.text;
        article.append(title, body);
        if (isReply(msg)) transfer.offer(article, msg);
        return article;
      });
      if (prepend) messages.prepend(...articles);
      else messages.replaceChildren(...articles);
      if (!items.length) messages.textContent = '此页没有可显示的公开消息，可查看工作记录。';
      if (row.provider === 'agy') {
        historyTip ??= document.createElement('small');
        historyTip.textContent = '这里只显示可核实的公开消息。未显示的回复请在 Antigravity 原会话中查看。';
        messages.prepend(historyTip);
      }
      if (older) chat.scrollTop = top + chat.scrollHeight - height;
      else if (tail || first) chat.scrollTop = chat.scrollHeight;
      if (continuous) request(true);
      else if (pending && !paused && !work) request();
    },
  };
}
