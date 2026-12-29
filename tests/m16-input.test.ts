import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { threadViewer } from '../src/client/m1/thread.js';
import { voiceInput } from '../src/client/m1/voice.js';
import type { Activity, Request, Update } from '../src/shared/m1.js';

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
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fields = new Map();
  function el(id: string) {
    if (!fields.has(id))
      fields.set(id, {
        value: '',
        classList: { toggle() {} },
        children: [] as unknown[],
        replaceChildren(...children: unknown[]) { this.children = children; },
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
  viewer.open(row);
  return { viewer, sent, el, draft, type, enter, reply };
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
  const { viewer, sent, el, type, enter } = setup(t);
  const readonly: Activity = { ...row, delivery: undefined, readable: true, blocked: '仅可查看', setup: true };
  viewer.open(readonly);
  assert.equal(el('enableBridge').hidden, true);
  assert.equal(el('original').hidden, false);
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
