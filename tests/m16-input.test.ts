import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { threadViewer } from '../src/client/m1/thread.js';
import { voiceInput } from '../src/client/m1/voice.js';
import type { Activity, Conversation, Request, Update } from '../src/shared/m1.js';

const row: Activity = {
  id: 'desk',
  root: 'desk',
  name: '成员',
  provider: 'codex',
  at: 1,
  status: '工作中',
  detail: '',
  delivery: { key: 'first', mode: 'queue' },
};

function stub(t: TestContext, key: string, value: unknown) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, key, saved);
    else Reflect.deleteProperty(globalThis, key);
  });
}

function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const fields = new Map();
  function el(id: string) {
    if (!fields.has(id))
      fields.set(id, {
        value: '',
        classList: { toggle() {} },
        children: [] as unknown[],
        replaceChildren(...children: unknown[]) { this.children = children; },
        prepend(...children: unknown[]) {
          this.children = [...children, ...this.children.filter((child) => !children.includes(child))];
        },
        setAttribute() {},
        setRangeText(text: string) { this.value += text; },
        dispatchEvent() { el(id).oninput(); },
      });
    return fields.get(id);
  }
  stub(t, 'document', {
    getElementById: el,
    createElement: () => ({
      children: [] as unknown[],
      append(...children: unknown[]) { this.children = children; },
    }),
  });
  const sent: Request[] = [];
  const voice = voiceInput(assert.fail, assert.fail);
  const viewer = threadViewer((m) => sent.push(m), assert.fail, voice.cancel);
  const draft = el('draft');
  function type(value: string) {
    draft.value = value;
    draft.oninput();
  }
  function enter(modifiers = {}) {
    let blocked = false;
    draft.onkeydown({ key: 'Enter', ...modifiers, preventDefault: () => (blocked = true) });
    return blocked;
  }
  function reply(request: Request, state: Extract<Update, { type: 'delivery' }>['state']) {
    viewer.delivery({
      type: 'delivery',
      id: request.id!,
      target: request.target!,
      nonce: request.nonce!,
      state,
      message: state,
    });
  }
  function page(messages: Conversation['messages'], before?: number, history?: Conversation['history']) {
    const req = sent.at(-1)!;
    assert.equal(req.type, 'conversation');
    viewer.receive({ type: 'conversation', id: req.id!, request: req.request!, page: { messages, before, history } });
  }
  viewer.open(row);
  return { viewer, sent, el, draft, type, enter, reply, page };
}

test('M1.6 sends exact multiline text once, guarding IME, repeats, length and delayed receipts', (t) => {
  const { sent, draft, type, enter, el, reply } = setup(t);
  type('  ');
  enter();
  type('长'.repeat(4001));
  enter();
  assert.match(el('delivery').textContent, /4000/);
  assert.equal(el('sendDraft').disabled, true);
  type('检查\n变更');
  for (const modifier of [{ isComposing: true }, { keyCode: 229 }, { shiftKey: true }])
    assert.equal(enter(modifier), false);
  enter({ repeat: true });
  assert.equal(sent.length, 0);
  assert.equal(enter(), true);
  enter();
  el('sendDraft').onclick();
  assert.equal(sent.length, 1);
  assert.match(sent[0].nonce!, /^[a-f0-9-]{36}$/);
  assert.deepEqual(sent[0], {
    type: 'intervene', id: row.id, i: -1, nonce: sent[0].nonce, target: 'first', text: '检查\n变更',
  });
  type('下一条消息');
  reply(sent[0], 'accepted');
  assert.equal(draft.value, '下一条消息');
  el('sendDraft').onclick();
  assert.notEqual(sent[1].nonce, sent[0].nonce);
  reply(sent[0], 'accepted');
  reply({ ...sent[1], id: 'other' }, 'accepted');
  reply({ ...sent[1], target: 'other' }, 'accepted');
  assert.equal(draft.value, '下一条消息');
  assert.equal(el('sendDraft').disabled, true);
  reply(sent[1], 'failed');
  assert.equal(draft.value, '下一条消息');
  assert.equal(el('sendDraft').disabled, false);
});

test('M1.6 drafts and receipts follow both desk and target, including hook pickup and expiry', (t) => {
  const { viewer, sent, draft, type, enter, el, reply } = setup(t);
  type('甲');
  enter();
  const hook: Activity = { ...row, provider: 'agy', delivery: { key: 'second', mode: 'hook' } };
  viewer.sync(hook);
  assert.equal(draft.value, '');
  type('乙');
  enter();
  reply(sent[0], 'failed');
  assert.equal(draft.value, '乙');
  assert.match(el('delivery').textContent, /等待/);
  reply(sent[1], 'queued');
  assert.equal(draft.value, '');
  type('尚不可再次发送');
  enter();
  assert.equal(el('sendDraft').disabled, true);
  assert.equal(sent.length, 2);
  type('');
  viewer.open({ ...hook, id: 'third' });
  assert.equal(el('delivery').hidden, true);
  type('丙');
  reply(sent[1], 'expired');
  assert.equal(draft.value, '丙');
  viewer.open(hook);
  assert.equal(draft.value, '乙');
  assert.equal(el('delivery').textContent, 'expired');
  enter();
  reply(sent[2], 'queued');
  reply(sent[2], 'picked');
  assert.equal(draft.value, '');
  type('另一条');
  enter();
  reply(sent[3], 'queued');
  reply(sent[3], 'unknown');
  assert.equal(draft.value, '另一条');
  assert.equal(el('delivery').textContent, 'unknown');
  viewer.open(row);
  assert.equal(draft.value, '甲');
  assert.equal(el('delivery').textContent, 'failed');
});

test('M1.6 only a matching stable thread keeps its draft and pending send across turn changes', (t) => {
  const { viewer, sent, draft, type, enter, reply } = setup(t);
  const queue: Activity = { ...row, delivery: { key: 'queue', stable: 'thread', mode: 'queue' } };
  const turn: Activity = { ...row, delivery: { key: 'turn', stable: 'thread', mode: 'steer' } };
  viewer.sync(queue);
  type('保留');
  viewer.sync(turn);
  assert.equal(draft.value, '保留');
  enter();
  assert.equal(sent[0].target, 'turn');
  viewer.sync(queue);
  enter();
  assert.equal(sent.length, 1);
  reply({ ...sent[0], target: 'queue' }, 'accepted');
  assert.equal(draft.value, '保留');
  reply(sent[0], 'accepted');
  assert.equal(draft.value, '');
  type('隔离');
  viewer.sync({ ...row, delivery: { key: 'other', stable: 'other', mode: 'steer' } });
  assert.equal(draft.value, '');
});

test('M1.6 empty windows advance, identical messages survive refresh and reconnect resets a stale cursor', (t) => {
  const { viewer, sent, el } = setup(t);
  const readable = { ...row, readable: true };
  const page = (texts: string[], before?: number, skipped = false) =>
    viewer.receive({
      type: 'conversation',
      id: row.id,
      request: sent.at(-1)!.request!,
      page: { messages: texts.map((text) => ({ role: 'user', text, at: 1 })), before, skipped },
    });
  const visible = () => el('messages').children.map((article: HTMLElement) => article.children[1].textContent);
  viewer.open(readable);
  page([], 100, true);
  assert.equal(sent.at(-1)!.before, 100);
  page(['重复', '重复'], 60);
  assert.equal(el('oversized').hidden, false);
  el('earlier').onclick();
  assert.equal(sent.at(-1)!.before, 60);
  page([], 30);
  assert.equal(sent.at(-1)!.before, 30);
  page(['更早']);
  viewer.sync({ ...readable, at: 2 });
  page(['重复', '重复', '重复'], 60);
  assert.deepEqual(visible(), ['更早', '重复', '重复', '重复']);
  viewer.disconnected();
  viewer.sync(readable);
  page(['新消息'], 200);
  assert.deepEqual(visible(), ['新消息']);
  el('earlier').onclick();
  assert.equal(sent.at(-1)!.before, 200);
  page(['断线期间']);
  assert.deepEqual(visible(), ['断线期间', '新消息']);
  viewer.open({ ...readable, id: 'other' });
  assert.equal(el('oversized').hidden, true);
});

test('M1.6 timeout and disconnect require verification and never resend on reconnect', (t) => {
  const { viewer, sent, draft, type, enter, el, reply } = setup(t);
  type('确认状态');
  enter();
  t.mock.timers.tick(20_000);
  assert.match(el('delivery').textContent, /核实/);
  assert.equal(draft.value, '确认状态');
  stub(t, 'confirm', () => false);
  enter();
  assert.equal(sent.length, 1);
  reply(sent[0], 'accepted');
  assert.equal(draft.value, '');
  type('断线前');
  enter();
  viewer.disconnected();
  assert.equal(el('speakDraft').disabled, true);
  enter();
  viewer.sync(row);
  t.mock.timers.tick(30_000);
  assert.equal(sent.length, 2);
  assert.match(el('delivery').textContent, /核实/);
  assert.equal(draft.value, '断线前');
});

test('M1.6 readable desks open chat, unavailable routes stay read-only and setup requires confirmation', (t) => {
  const { viewer, sent, el, type, enter, page } = setup(t);
  const readonly: Activity = { ...row, delivery: undefined, readable: true, blocked: '仅可查看', setup: true };
  viewer.open(readonly);
  assert.equal(el('enableBridge').hidden, true);
  assert.equal(el('original').hidden, false);
  page([]);
  el('original').onclick();
  assert.equal(sent[1].type, 'open-original');
  viewer.open({ ...readonly, provider: 'agy' });
  assert.equal(el('chat').hidden, false);
  assert.equal(sent[2].type, 'conversation');
  assert.equal(el('original').hidden, true);
  el('workTab').onclick();
  assert.equal(el('chat').hidden, true);
  assert.equal(el('route').textContent, '仅可查看');
  assert.equal(el('draftBar').hidden, true);
  type('不可发送');
  enter();
  assert.equal(el('enableBridge').hidden, false);
  let agree = false;
  stub(t, 'confirm', (prompt: string) => {
    assert.match(prompt, /当前用户.*PreInvocation.*所有项目/);
    return agree;
  });
  el('enableBridge').onclick();
  assert.equal(sent.length, 3);
  agree = true;
  el('enableBridge').onclick();
  assert.deepEqual(sent[3], { type: 'enable-bridge', i: -1 });
});

test('M1.6 dictation edits only this draft and aborts on send, leave, route change and disconnect', (t) => {
  const { viewer, sent, el, draft, enter, reply } = setup(t);
  let active: Speech;
  class Speech {
    onresult?: (e: unknown) => void;
    aborted = false;
    start() { active = this; }
    abort() { this.aborted = true; }
  }
  stub(t, 'confirm', () => true);
  stub(t, 'SpeechRecognition', Speech);
  const say = { results: [{ isFinal: true, 0: { transcript: '继续\n检查' } }] };
  el('speakDraft').onclick();
  active!.onresult!(say);
  assert.equal(sent.length, 0);
  assert.equal(draft.value, '继续 检查');
  assert.equal(el('sendDraft').disabled, false);
  enter();
  assert.equal(active!.aborted, true);
  reply(sent[0], 'accepted');
  for (const leave of [viewer.close, () => viewer.sync({ ...row, delivery: undefined }), viewer.disconnected]) {
    viewer.open(row);
    el('speakDraft').onclick();
    const late = active!.onresult!;
    leave();
    assert.equal(active!.aborted, true);
    late(say);
    assert.equal(draft.value, '');
  }
  assert.equal(sent.length, 1);
});

test('M1.7 wake reads only the original thread until a fresh public reply, ignoring receipts and user echoes', (t) => {
  const { viewer, sent, el, type, enter, reply, page } = setup(t);
  viewer.open({ ...row, readable: true, delivery: { key: 'idle', mode: 'wake' } });
  assert.match(el('route').textContent, /直接.*新一轮/);
  const previous = { role: 'assistant' as const, text: '上一轮', at: Date.now() - 1 };
  page([previous]);
  type('继续');
  enter();
  assert.equal(sent[1].target, 'idle');
  reply(sent[1], 'accepted');
  assert.match(el('delivery').textContent, /accepted.*等待/);
  assert.equal(el('messages').children.length, 1);
  const article = el('messages').children[0];
  page([previous]);
  t.mock.timers.tick(3000);
  viewer.receive({
    type: 'conversation', id: row.id, request: sent.at(-1)!.request!, page: { messages: [] }, error: '暂时无法读取',
  });
  assert.match(el('delivery').textContent, /暂时无法读取/);
  assert.equal(el('messages').children[0], article);
  t.mock.timers.tick(3000);
  page([previous, { role: 'user', text: '继续', at: Date.now() + 1 }]);
  assert.match(el('delivery').textContent, /等待/);
  t.mock.timers.tick(3000);
  assert.equal(sent.length, 6);
  page([{ role: 'assistant', text: '完成', at: Date.now() }]);
  assert.match(el('delivery').textContent, /accepted.*新的公开回复/);
  t.mock.timers.tick(120_000);
  assert.equal(sent.length, 6);
  assert.ok(sent.every((m, i) => m.type === (i === 1 ? 'intervene' : 'conversation')));
  assert.ok(sent.every((m) => m.id === row.id));
});

test('M1.7 only the original direct Codex queue starts polling on a queued receipt', (t) => {
  const { viewer, sent, el, type, enter, reply, page } = setup(t);
  const desk = { ...row, readable: true };
  viewer.open({ ...desk, delivery: { key: 'queue', stable: 'thread', mode: 'queue' } });
  page([]);
  type('开始');
  enter();
  viewer.sync({ ...desk, delivery: { key: 'now-active', stable: 'thread', mode: 'steer' } });
  reply(sent[1], 'queued');
  assert.match(el('delivery').textContent, /queued.*等待/);
  page([]);
  t.mock.timers.tick(3000);
  assert.equal(sent.length, 4);
  page([{ role: 'assistant', text: '回复', at: Date.now() }]);
  assert.match(el('delivery').textContent, /queued.*新的公开回复/);
  viewer.open({ ...desk, id: 'member', delivery: { key: 'owner', mode: 'relay' } });
  page([]);
  type('请转达');
  enter();
  reply(sent[5], 'queued');
  t.mock.timers.tick(120_000);
  assert.equal(el('delivery').textContent, 'queued');
  assert.equal(sent.length, 6);
  type('请再次转达');
  enter();
  reply(sent[6], 'accepted');
  t.mock.timers.tick(120_000);
  assert.equal(el('delivery').textContent, 'accepted');
  assert.equal(sent.length, 7);
});

test('M1.7 fetching a reply gives pagination priority and pauses away from the latest messages', (t) => {
  const { viewer, sent, el, type, enter, reply, page } = setup(t);
  const desk: Activity = { ...row, readable: true, delivery: { key: 'turn', mode: 'steer' } };
  viewer.open(desk);
  page([{ role: 'user', text: '最近', at: 3 }], 100);
  type('追问');
  enter();
  reply(sent[1], 'accepted');
  Object.assign(el('chat'), { scrollHeight: 600, clientHeight: 200, scrollTop: 0 });
  el('earlier').onclick();
  page([{ role: 'user', text: '追问', at: 4 }], 120);
  assert.equal(sent.at(-1)!.before, 100);
  page([{ role: 'assistant', text: '很早', at: 1 }]);
  viewer.sync({ ...desk, at: 2 });
  t.mock.timers.tick(3000);
  assert.equal(sent.length, 4);
  assert.equal(el('messages').children[0].children[1].textContent, '很早');
  el('chat').scrollTop = 400;
  t.mock.timers.tick(3000);
  assert.equal(sent.length, 5);
  page([{ role: 'user', text: '最近', at: 3 }], 100);
  el('workTab').onclick();
  t.mock.timers.tick(3000);
  assert.equal(sent.length, 5);
  el('messagesTab').onclick();
  assert.equal(sent.length, 6);
  viewer.close();
  t.mock.timers.tick(120_000);
  assert.equal(sent.length, 6);
});

test('M1.7 Antigravity starts reading on pickup, times out without resending and isolates Sidecar targets', (t) => {
  const { viewer, sent, el, type, enter, reply, page } = setup(t);
  const desk: Activity = { ...row, provider: 'agy', readable: true, delivery: { key: 'later', mode: 'hook' } };
  viewer.open(desk);
  page([]);
  assert.match(el('messages').children[0].textContent, /可核实的公开消息/);
  assert.match(el('route').textContent, /等待.*附加公开回信/);
  type('第一条');
  enter();
  reply(sent[1], 'queued');
  t.mock.timers.tick(3000);
  assert.equal(sent.length, 2);
  reply(sent[1], 'picked');
  page([{ role: 'assistant', text: '取件前', at: Date.now() - 1 }]);
  t.mock.timers.tick(120_000);
  assert.match(el('delivery').textContent, /picked.*自动刷新已结束/);
  assert.equal(sent.length, 3);
  viewer.sync({ ...desk, delivery: { key: 'direct', mode: 'sidecar' } });
  page([]);
  assert.match(el('route').textContent, /Sidecar.*直接.*附加公开回信/);
  type('第二条');
  enter();
  assert.equal(sent[4].text, '第二条');
  assert.equal(sent[4].target, 'direct');
  reply(sent[4], 'accepted');
  page([]);
  viewer.disconnected();
  t.mock.timers.tick(3000);
  assert.equal(sent.length, 6);
  assert.equal(sent.filter((m) => m.type === 'intervene').length, 2);
});

test('M1.7 Sidecar installation requires separate confirmation on an eligible Antigravity desk', (t) => {
  const { viewer, sent, el } = setup(t);
  const install = el('enableSidecar');
  viewer.open({ ...row, setupSidecar: true });
  assert.equal(install.hidden, true);
  install.onclick();
  viewer.open({ ...row, provider: 'agy', delivery: undefined, setupSidecar: true });
  assert.equal(install.hidden, false);
  assert.equal(el('enableBridge').hidden, true);
  let agree = false;
  stub(t, 'confirm', (prompt: string) => {
    assert.match(prompt, /全局.*Sidecar.*Automations.*手动启用/);
    return agree;
  });
  install.onclick();
  assert.equal(sent.length, 0);
  agree = true;
  install.onclick();
  viewer.disconnected();
  install.onclick();
  assert.deepEqual(sent, [{ type: 'enable-sidecar', i: -1 }]);
});

test('M1.8 history follows decreasing cursors for at most 20 pages, even when all are empty', (t) => {
  const { viewer, sent, el, page } = setup(t);
  const desk: Activity = { ...row, provider: 'agy', readable: true, delivery: undefined };
  const recent = { role: 'assistant' as const, text: '最近', at: 3 };
  const history = el('historyStatus');
  const load = el('loadHistory');
  viewer.open(desk);
  page([recent], 100, 'desktop');
  const last = el('messages').children.at(-1);
  assert.match(history.textContent, /桌面公开索引.*1 条/);
  load.onclick();
  assert.match(load.textContent, /暂停/);
  for (let n = 0; n < 20; n++) {
    assert.equal(sent.at(-1)!.before, 100 - n);
    viewer.sync({ ...desk, at: n + 2 });
    page([], 99 - n, 'desktop');
  }
  viewer.sync({ ...desk, at: 22 });
  assert.equal(sent.length, 21);
  assert.match(load.textContent, /继续/);
  load.onclick();
  assert.equal(sent.at(-1)!.before, 80);
  page([{ ...recent, text: '更早', at: 2 }], 75, 'desktop');
  assert.equal(sent.at(-1)!.before, 75);
  load.onclick();
  page([{ ...recent, text: '再早', at: 1 }], 50, 'partial');
  viewer.sync({ ...desk, at: 23 });
  assert.equal(sent.length, 23);
  assert.match(history.textContent, /部分.*3 条/);
  assert.match(load.textContent, /继续/);
  load.onclick();
  assert.equal(sent.at(-1)!.before, 50);
  page([{ ...recent, text: '最早', at: 0 }], undefined, 'partial');
  assert.equal(load.hidden, true);
  assert.equal(el('earlier').hidden, true);
  assert.equal(el('messages').children.at(-1), last);
  assert.match(history.textContent, /部分.*4 条/);
  assert.deepEqual(el('messages').children.slice(1).map((a: HTMLElement) => a.children[1].textContent),
    ['最早', '再早', '更早', '最近']);
});

test('M1.8 bounds empty page scans on open and rejects repeated cursors and duplicate replies', (t) => {
  const { viewer, sent, el, page } = setup(t);
  viewer.open({ ...row, readable: true });
  for (let n = 0; n < 20; n++) page([], 40 - n);
  assert.equal(sent.length, 20);
  assert.match(el('historyStatus').textContent, /Codex.*0 条/);
  el('earlier').onclick();
  assert.equal(sent.at(-1)!.before, 21);
  page([{ role: 'user', text: '公开', at: 1 }], 10);
  el('loadHistory').onclick();
  page([{ role: 'user', text: '重复', at: 1 }], 10);
  page([{ role: 'user', text: '重复', at: 1 }], 9);
  assert.equal(sent.length, 22);
  assert.equal(el('messages').children.length, 1);
  assert.match(el('historyStatus').textContent, /1 条.*暂停/);
});

test('M1.8 pausing a queued load preserves the cursor and old replies do not confirm a new send', (t) => {
  const { viewer, sent, el, page, type, enter, reply } = setup(t);
  const desk: Activity = { ...row, root: 'lead', name: '小林', readable: true, delivery: { mode: 'steer', key: 'turn' } };
  const previous = { role: 'assistant' as const, text: '已有回复', at: Date.now() + 100 };
  viewer.open(desk);
  page([previous], 50);
  assert.match(el('messages').children[0].children[0].textContent, /小林 · Codex/);
  type('新指令');
  enter();
  reply(sent[1], 'accepted');
  page([previous], 50);
  assert.match(el('delivery').textContent, /等待/);
  t.mock.timers.tick(3000);
  el('loadHistory').onclick();
  el('loadHistory').onclick();
  page([{ ...previous, text: '后台更新', at: Date.now() }], 99);
  t.mock.timers.tick(3000);
  assert.equal(sent.length, 4);
  assert.match(el('loadHistory').textContent, /继续/);
  el('loadHistory').onclick();
  assert.equal(sent.at(-1)!.before, 50);
  page([{ role: 'user', text: '先前消息', at: 1 }]);
  t.mock.timers.tick(3000);
  page([{ ...previous, text: '新回复', at: Date.now() }], 99);
  assert.match(el('delivery').textContent, /新的公开回复/);
});

test('M1.8 sending from the bottom after pausing history polls the latest page only', (t) => {
  const { viewer, sent, el, page, type, enter, reply } = setup(t);
  const desk: Activity = { ...row, readable: true, delivery: { mode: 'steer', key: 'turn' } };
  const recent = { role: 'user' as const, text: '最近', at: 2 };
  viewer.open(desk);
  page([recent], 60);
  Object.assign(el('chat'), { scrollHeight: 600, clientHeight: 200, scrollTop: 0 });
  el('loadHistory').onclick();
  el('loadHistory').onclick();
  page([{ ...recent, text: '之前', at: 1 }], 40);
  el('chat').scrollTop = 400;
  el('chat').onscroll();
  type('继续');
  enter();
  reply(sent[2], 'accepted');
  assert.equal(sent.at(-1)!.type, 'conversation');
  assert.equal(sent.at(-1)!.before, undefined);
  page([recent], 60);
  t.mock.timers.tick(3000);
  assert.equal(sent.length, 5);
  assert.equal(sent.at(-1)!.before, undefined);
  page([recent, { role: 'assistant', text: '收到', at: Date.now() }], 60);
  assert.match(el('delivery').textContent, /新的公开回复/);
});

test('M1.8 activity during a batch refreshes once after returning to the bottom', (t) => {
  const { viewer, sent, el, page } = setup(t);
  const desk = { ...row, readable: true };
  const recent = { role: 'user' as const, text: '最近', at: 3 };
  viewer.open(desk);
  page([recent], 60);
  Object.assign(el('chat'), { scrollHeight: 600, clientHeight: 200, scrollTop: 0 });
  el('loadHistory').onclick();
  viewer.sync({ ...desk, at: 77 });
  viewer.sync({ ...desk, at: 78 });
  page([{ ...recent, text: '之前', at: 2 }], 40);
  page([{ ...recent, text: '最早', at: 1 }]);
  viewer.sync({ ...desk, at: 78 });
  assert.equal(sent.length, 3);
  el('chat').scrollTop = 400;
  el('chat').onscroll();
  assert.equal(sent.length, 4);
  assert.equal(sent.at(-1)!.before, undefined);
  page([recent, { role: 'assistant', text: '刷新后', at: 78 }], 60);
  viewer.sync({ ...desk, at: 78 });
  el('chat').onscroll();
  assert.equal(sent.length, 4);
  assert.match(el('historyStatus').textContent, /4 条/);
});

test('M1.8 switching targets serializes reads, ignores late results and cancels the load on disconnect', (t) => {
  const { viewer, sent, el, page, type, draft } = setup(t);
  const desk: Activity = { ...row, readable: true, delivery: { mode: 'steer', key: 'fresh' } };
  viewer.open({ ...row, readable: true });
  page([], undefined);
  el('messagesTab').onclick();
  page([{ role: 'user', text: '旧会话', at: 2 }], 12);
  el('loadHistory').onclick();
  assert.equal(sent.length, 3);
  viewer.sync(desk);
  assert.equal(sent.length, 3);
  page([{ role: 'user', text: '已失效', at: 1 }], 10);
  assert.equal(sent.length, 4);
  assert.equal(sent.at(-1)!.before, undefined);
  page([{ role: 'user', text: '当前会话', at: 4 }], 8);
  type('保留草稿');
  el('loadHistory').onclick();
  viewer.disconnected();
  assert.equal(el('loadHistory').disabled, true);
  page([{ role: 'user', text: '断线前', at: 3 }], 5);
  viewer.sync(desk);
  assert.equal(sent.length, 6);
  assert.equal(sent.at(-1)!.before, undefined);
  assert.equal(draft.value, '保留草稿');
  page([{ role: 'user', text: '重连', at: 5 }], 8);
  assert.equal(el('messages').children.length, 1);
  assert.equal(el('messages').children[0].children[1].textContent, '重连');
  assert.match(el('loadHistory').textContent, /加载全部/);
  el('loadHistory').onclick();
  el('workTab').onclick();
  page([{ role: 'user', text: '切换中', at: 3 }], 5);
  assert.equal(el('historyBar').hidden, true);
  assert.equal(sent.length, 7);
});

test('M1.8 direct member dictation and keyboard target the same thread and never leak to a relay', (t) => {
  const { viewer, sent, el, draft, enter, reply, type } = setup(t);
  let active: Speech;
  class Speech {
    onresult?: (e: unknown) => void;
    start() { active = this; }
    abort() {}
  }
  stub(t, 'confirm', () => true);
  stub(t, 'SpeechRecognition', Speech);
  const direct: Activity = {
    ...row, root: 'lead', source: 'swarm', delivery: { key: 'member', stable: 'same', mode: 'steer' },
  };
  const relay: Activity = { ...direct, delivery: { key: 'owner', stable: 'same', mode: 'relay' } };
  viewer.open(direct);
  assert.match(el('route').textContent, /直达成员.*当前轮次/);
  el('speakDraft').onclick();
  const say = { results: [{ isFinal: true, 0: { transcript: '核对' } }] };
  active!.onresult!(say);
  assert.equal(draft.value, '核对');
  assert.equal(sent.length, 0);
  type(draft.value + '测试');
  enter();
  assert.equal(sent[0].text, '核对测试');
  assert.equal(sent[0].target, 'member');
  reply(sent[0], 'accepted');
  el('speakDraft').onclick();
  const late = active!.onresult!;
  type('仅给成员');
  viewer.sync(relay);
  late(say);
  assert.equal(draft.value, '');
  assert.match(el('route').textContent, /负责人转达.*原负责人.*成员是否收到需另行核实/);
  assert.doesNotMatch(el('route').textContent, /直达成员|排入负责人队列/);
  type('请转达');
  el('sendDraft').onclick();
  assert.equal(sent[1].target, 'owner');
  viewer.sync(direct);
  reply(sent[1], 'queued');
  assert.equal(draft.value, '仅给成员');
  assert.doesNotMatch(el('delivery').textContent, /queued/);
});

test('M1.8 a selected member reappearing after a scan gap reopens with fresh history and target only', (t) => {
  const { viewer, sent, el, page, draft, type, enter, reply } = setup(t);
  const desk: Activity = { ...row, root: 'lead', readable: true, delivery: { mode: 'wake', key: 'idle' } };
  const current: Activity = { ...desk, delivery: { mode: 'steer', key: 'running' } };
  viewer.open(desk);
  page([{ role: 'user', text: '旧记录', at: 2 }], 60);
  type('唤醒');
  enter();
  el('loadHistory').onclick();
  viewer.sync(undefined);
  viewer.sync(undefined);
  viewer.sync({ ...current, id: 'other' });
  enter();
  assert.equal(el('threadPanel').hidden, true);
  assert.equal(sent.length, 3);
  viewer.sync(current);
  assert.equal(el('threadPanel').hidden, false);
  assert.equal(el('draftBar').hidden, false);
  assert.equal(draft.value, '');
  type('继续');
  reply(sent[1], 'accepted');
  assert.equal(draft.value, '继续');
  assert.equal(el('delivery').hidden, true);
  page([{ role: 'assistant', text: '过期页', at: 1 }], 30);
  assert.equal(sent.length, 4);
  assert.equal(sent[3].type, 'conversation');
  assert.equal(sent[3].before, undefined);
  page([{ role: 'assistant', text: '已返回', at: 3 }]);
  assert.equal(el('messages').children.length, 1);
  assert.equal(el('messages').children[0].children[1].textContent, '已返回');
  enter();
  assert.equal(sent[4].target, 'running');
  viewer.sync(undefined);
  viewer.close();
  viewer.sync(current);
  assert.equal(el('threadPanel').hidden, true);
  assert.equal(sent.length, 5);
});

test('M1.8 a returning member recognizes only new public replies and drops stale wait text', (t) => {
  const { viewer, sent, el, page, type, enter } = setup(t);
  const desk: Activity = {
    ...row, root: 'lead', readable: true, delivery: { mode: 'wake', key: 'idle', stable: 'same' },
  };
  const active: Activity = { ...desk, delivery: { mode: 'steer', key: 'running', stable: 'same' } };
  const old = { role: 'assistant' as const, text: '已有回复', at: Date.now() + 100 };
  viewer.open(desk);
  page([old]);
  type('第二次唤醒');
  enter();
  viewer.delivery({
    type: 'delivery', id: desk.id, target: 'idle', nonce: sent[1].nonce!,
    state: 'accepted', message: 'Codex 已在原会话开始新一轮，等待回复。',
  });
  page([old]);
  viewer.sync(undefined);
  viewer.sync(active);
  page([old, { role: 'user', text: '第二次唤醒', at: Date.now() + 200 }]);
  assert.doesNotMatch(el('delivery').textContent, /有新的公开回复/);
  t.mock.timers.tick(3000);
  assert.equal(sent.length, 5);
  const fresh = { ...old, text: '新回复', at: Date.now() };
  page([old, fresh]);
  assert.match(el('delivery').textContent, /开始新一轮.*有新的公开回复/);
  assert.doesNotMatch(el('delivery').textContent, /等待/);
  viewer.sync(undefined);
  viewer.sync(desk);
  page([old, fresh]);
  t.mock.timers.tick(120_000);
  assert.doesNotMatch(el('delivery').textContent, /等待/);
  assert.equal(sent.length, 6);
  assert.equal(sent.filter((r) => r.type === 'intervene').length, 1);
});

test('M1.9 board posts have distinct authors and never confirm or delay a desktop reply', (t) => {
  const { viewer, sent, el, page, type, enter, reply } = setup(t);
  viewer.open({
    ...row, provider: 'agy', root: 'lead', readable: true, delivery: { mode: 'sidecar', key: 'member' },
  });
  const post = { role: 'assistant' as const, text: '看板内容', at: Date.now() + 60_000 };
  const author = () => el('messages').children[1].children[0].textContent;
  page([{ ...post, board: 'member' }], undefined, 'swarm');
  assert.match(el('historyStatus').textContent, /反重力 · 成员公开看板与会话/);
  assert.match(author(), /^成员 · 看板发言/);
  type('继续');
  enter();
  reply(sent[1], 'accepted');
  page([{ ...post, board: 'mention' }], undefined, 'swarm');
  assert.match(author(), /^Swarm 看板 · 提到此成员/);
  assert.match(el('delivery').textContent, /等待/);
  t.mock.timers.tick(3000);
  page([{ ...post, role: 'user', board: 'mention' }, { ...post, board: 'member' }], undefined, 'swarm');
  assert.match(author(), /^Swarm 看板 · 提到此成员/);
  assert.match(el('delivery').textContent, /等待/);
  t.mock.timers.tick(3000);
  page([{ role: 'assistant', text: '实际回复', at: Date.now() }], undefined, 'swarm');
  assert.match(el('delivery').textContent, /有新的公开回复/);
});

test('M1.9 WAV dictation targets the current draft only and drops stale selections and responses', async (t) => {
  const { viewer, sent, el, draft, enter, reply } = setup(t);
  const input = el('voiceFile');
  const mic = el('localDraft');
  input.files = [new File(['RIFF....WAVE'], 'voice.wav')];
  stub(t, 'OfflineAudioContext', class {
    async decodeAudioData() {
      return { length: 1, numberOfChannels: 1, getChannelData: () => [0.5] };
    }
  });
  const calls: AbortSignal[] = [];
  let complete: () => void;
  stub(t, 'fetch', (_url: string, { signal }: RequestInit) => {
    calls.push(signal!);
    return new Promise((resolve) => {
      complete = () => resolve(Response.json({ ok: true, text: '继续\n检查' }));
    });
  });
  input.onclick();
  viewer.open({ ...row, id: 'other' });
  await input.onchange();
  assert.equal(calls.length, 0);
  const member: Activity = { ...row, root: 'lead', delivery: { mode: 'steer', key: 't1', stable: 'member' } };
  for (const cancel of [
    viewer.close, viewer.disconnected, () => viewer.sync(), () => viewer.sync({ ...member, delivery: undefined }),
    () => viewer.sync({ ...member, delivery: { ...member.delivery!, key: 't2' } }),
    () => viewer.sync({ ...member, delivery: { ...member.delivery!, mode: 'relay' } }),
  ]) {
    viewer.sync(member);
    viewer.open(member);
    const pending = input.onchange();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.at(-1)!.aborted, false);
    cancel();
    assert.equal(calls.at(-1)!.aborted, true);
    assert.equal(mic.disabled, input.disabled);
    viewer.sync(member);
    viewer.open(member);
    complete!();
    await pending;
    assert.equal(draft.value, '');
  }
  const pending = input.onchange();
  await new Promise((resolve) => setImmediate(resolve));
  complete!();
  await pending;
  assert.equal(draft.value, '继续 检查');
  assert.equal(sent.length, 0);
  assert.equal(el('sendDraft').disabled, false);
  enter();
  assert.equal(sent[0].target, 't1');
  assert.equal(sent[0].text, draft.value);
  assert.equal(input.disabled, true);
  assert.equal(mic.disabled, true);
  reply(sent[0], 'accepted');
  assert.equal(draft.value, '');
});
