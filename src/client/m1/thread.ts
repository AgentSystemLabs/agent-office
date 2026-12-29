import type { Activity, Request, Update, Conversation } from '../../shared/m1';
import { names } from '../../shared/m1';
import './thread.css';

export function threadViewer(send: (request: Request) => void, notice: (text: string) => void) {
  const el = (id: string) => document.getElementById(id)!;
  const chat = el('chat'),
    messages = el('messages'),
    draft = el('draft') as HTMLTextAreaElement;
  const drafts = new Map<string, string>();
  let row: Activity | undefined;
  let seq = 0,
    busy = false,
    pending = false,
    offline = false,
    work = false,
    older = false,
    before: number | undefined;
  let items: Conversation['messages'] = [];
  function show(log: boolean) {
    work = log;
    chat.hidden = log;
    el('messagesTab').setAttribute('aria-pressed', String(!log));
    el('workTab').setAttribute('aria-pressed', String(log));
    el('desk').classList.toggle('chatMode', !!row && !work);
  }
  function request(previous = false) {
    if (!row?.readable) return;
    if (busy || offline) {
      if (!previous) pending = true;
      return;
    }
    pending = false;
    busy = true;
    older = previous;
    send({ type: 'conversation', id: row.id, request: ++seq, i: -1, before: previous ? before : undefined });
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
  el('copyDraft').onclick = async () => {
    if (!row || !draft.value.trim()) return;
    try {
      await navigator.clipboard.writeText(draft.value);
      notice('已复制，请在原会话核对收件人并粘贴发送。');
    } catch {
      draft.select();
      notice('请按 Ctrl+C 复制指令。');
    }
  };
  function close() {
    if (row && draft.value) drafts.set(row.id, draft.value);
    else if (row) drafts.delete(row.id);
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
  return {
    close,
    disconnected() {
      seq++;
      busy = false;
      offline = true;
      pending = true;
    },
    open(item: Activity) {
      close();
      row = item;
      el('threadPanel').hidden = false;
      el('messagesTab').hidden = !row.readable;
      el('original').hidden = !row.readable || row.provider !== 'codex';
      el('earlier').hidden = true;
      draft.value = drafts.get(row.id) ?? '';
      draft.placeholder =
        row.root !== row.id
          ? '写下给 ' + row.name + ' 的调整要求，复制后可交给负责人转达'
          : '写下调整要求，复制后到原会话粘贴发送';
      show(!row.readable || row.provider === 'agy');
      messages.textContent = '正在读取此会话…';
      if (!work) request();
    },
    sync(item?: Activity) {
      offline = false;
      if (!row) return;
      if (!item || item.id !== row.id) {
        close();
        return;
      }
      const changed = row.at !== item.at || row.readable !== item.readable;
      row = item;
      el('original').hidden = !item.readable || item.provider !== 'codex';
      el('messagesTab').hidden = !item.readable;
      if (!item.readable) show(true);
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
      if (older || first) before = m.page.before;
      el('earlier').hidden = !before;
      const incoming = m.page.messages;
      if (older) items = [...incoming, ...items];
      else {
        const last = items.at(-1);
        const at = last
          ? incoming.findIndex((x) => x.at === last.at && x.text === last.text && x.role === last.role)
          : -1;
        items.push(...incoming.slice(at + 1).filter((x) => !last || x.at >= last.at));
      }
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
