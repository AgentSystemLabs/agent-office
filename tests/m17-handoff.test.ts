import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { handoff } from '../src/client/m1/handoff.js';
import type { Activity, Request, Update } from '../src/shared/m1.js';

const agy: Activity = {
  id: 'ag', root: 'ag', project: 'G:/demo', provider: 'agy', source: 'agy', name: 'Antigravity',
  readable: true, delivery: { key: 'ag-key', mode: 'hook' }, status: '', at: 1, detail: '非交接内容',
};
const lead: Activity = {
  ...agy, id: 'lead', root: 'lead', provider: 'codex', source: 'swarm', name: '协调人', project: 'g:\\Demo\\',
  delivery: { key: 'lead-key', mode: 'steer' },
};

class Choice {
  constructor(public text: string, public value: string) {}
}
class Select {
  options: Choice[] = [];
  value = '';
  onchange!: () => void;
  append(...options: Choice[]) { this.options.push(...options); this.value = this.options[0].value; }
  replaceChildren(...options: Choice[]) { this.options = []; this.append(...options); }
  get selectedOptions() { return this.options.filter((o) => o.value === this.value); }
  choose(i: number) { this.value = this.options[i].value; this.onchange(); }
}

function setup(t: TestContext, source: Activity, extra: Activity[] = []) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stage = new Select(), target = new Select();
  const fields = new Map();
  function field(id: string) {
    if (!fields.has(id)) fields.set(id, { value: '', focus() {} });
    return fields.get(id);
  }
  const host = { querySelector: field, querySelectorAll: () => [stage, target], replaceChildren() {} };
  Object.assign(globalThis, { document: { getElementById: () => host, createElement: () => ({}) }, Option: Choice });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'Option');
  });
  const sent: Request[] = [], notices: string[] = [], rows = [agy, lead, ...extra];
  const panel = handoff((m) => sent.push(m), (text) => notices.push(text), () => rows);
  panel.sync(source, false);
  const draft = field('textarea'), submit = field('button'), status = field('output');
  function edit(value: string) { draft.value = value; draft.oninput(); }
  function receipt(state: Extract<Update, { type: 'delivery' }>['state'], change = {}) {
    const { id, target, nonce } = sent.at(-1)!;
    panel.delivery({ type: 'delivery', id: id!, target: target!, nonce: nonce!, state, message: state, ...change });
  }
  return { panel, rows, sent, notices, stage, target, submit, draft, status, field, edit, receipt };
}

test('向同项目的 Swarm 原负责人提交手填方案或退回意见，过期目标必须重选', (t) => {
  const other = { ...lead, id: 'other', root: 'other' };
  const { panel, rows, sent, notices, stage, target, edit, submit, receipt, status } = setup(t, agy, [
    { ...other, project: 'G:/demo2' }, { ...other, project: '' }, { ...other, root: 'lead' },
    { ...other, source: undefined }, { ...other, seat: 0 }, { ...other, delivery: undefined },
    { ...other, delivery: { mode: 'relay', key: 'relay' } },
  ]);
  assert.equal(target.options.length, 2);
  edit('按公开方案调整布局');
  submit.onclick();
  assert.equal(sent.length, 0);
  target.choose(1);
  rows[1] = { ...lead, delivery: { mode: 'wake', key: 'changed' } };
  submit.onclick();
  assert.match(notices[0], /变化/);
  panel.sync(agy, false);
  assert.equal(target.value, '');
  target.choose(1);
  panel.sync(agy, false);
  assert.equal(sent.length, 0);
  submit.onclick();
  submit.onclick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'intervene');
  assert.equal(sent[0].id, lead.id);
  assert.equal(sent[0].target, 'changed');
  assert.match(sent[0].text!, /实现和测试.*不新建会话.*\n按公开方案调整布局$/);
  assert.doesNotMatch(sent[0].text!, /非交接内容/);
  for (const mismatch of [{ id: agy.id }, { target: 'wrong' }, { nonce: 'wrong' }]) receipt('accepted', mismatch);
  assert.match(status.textContent, /等待交接回执/);
  receipt('accepted');
  assert.match(status.textContent, /lead.*accepted.*目标工位/);
  stage.choose(1);
  edit('请修复失败用例');
  target.choose(1);
  submit.onclick();
  assert.match(sent[1].text!, /验收未通过.*修复并复测.*\n请修复失败用例$/);
  panel.sync(agy, true);
  panel.sync(agy, false);
  assert.match(status.textContent, /核实/);
  assert.equal(sent.length, 2);
});

test('Swarm 负责人优先展示，看板结束后必须明确选择同项目的 Codex 原主会话', (t) => {
  const main: Activity = {
    ...lead, source: 'codex', id: 'main', root: 'main', delivery: { key: 'direct-key', mode: 'wake' },
  };
  const { panel, rows, target, stage, edit, sent, submit, status } = setup(t, agy, [
    { ...main, id: 'child' }, { ...main, project: 'G:/another' },
  ]);
  rows.unshift(main);
  panel.sync(agy, false);
  assert.equal(target.options.length, 3);
  assert.match(target.options[1].text, /Swarm 负责人.*lead/);
  assert.match(target.options[2].text, /Codex 原主会话.*main/);
  stage.choose(1);
  edit('验收发现问题');
  target.choose(1);
  rows.splice(rows.indexOf(lead), 1);
  panel.sync(agy, false);
  assert.equal(target.value, '');
  submit.onclick();
  assert.equal(sent.length, 0);
  target.choose(1);
  rows.push(lead);
  panel.sync(agy, false);
  assert.equal(sent.length, 0);
  submit.onclick();
  assert.equal(sent[0].id, main.id);
  assert.equal(sent[0].target, 'direct-key');
  assert.match(sent[0].text!, /验收未通过.*复测/);
  assert.doesNotMatch(sent[0].text!, /Swarm/);
  assert.match(status.textContent, /Codex 原主会话.*main/);
});

test('仅可点选公开助手回复，确认后提交验收，取件和回信分开显示', (t) => {
  const { panel, sent, field, target, submit, draft, edit, receipt, status } = setup(t, lead);
  const picks: HTMLButtonElement[] = [];
  const article = { append: (node: HTMLButtonElement) => picks.push(node) } as unknown as HTMLElement;
  panel.offer(article, { role: 'user', at: 1, text: '不要转发' });
  panel.offer(article, { role: 'assistant', at: 2, text: '测试通过\n<样例>' });
  assert.equal(picks.length, 1);
  picks[0].onclick!({} as PointerEvent);
  assert.equal(draft.value, '测试通过\n<样例>');
  assert.match(field('small').textContent, /公开回信格式/);
  target.choose(1);
  assert.equal(sent.length, 0);
  submit.onclick();
  assert.equal(sent[0].id, agy.id);
  assert.match(sent[0].text!, /验收.*\n测试通过\n<样例>$/);
  receipt('queued');
  edit('下一次验收');
  target.choose(1);
  submit.onclick();
  assert.equal(sent.length, 1);
  receipt('picked');
  assert.equal(draft.value, '下一次验收');
  assert.match(status.textContent, /picked.*到目标工位查看回复/);
});

test('Swarm 来源可读但项目无法核验时，不提供交接，也不发送先前选中的内容', (t) => {
  const { panel, rows, sent, target, submit, edit } = setup(t, lead);
  edit('待验收结果');
  target.choose(1);
  const staleSubmit = submit.onclick;
  // A project mismatch removes delivery. A history-only index match can still have a relay.
  rows[1] = { ...lead, delivery: undefined };
  staleSubmit();
  for (const delivery of [undefined, { mode: 'relay' as const, key: 'leader' }]) {
    rows[1] = { ...lead, delivery };
    panel.sync(rows[1], false);
    const article = { append: () => assert.fail('不应展示交接按钮') } as unknown as HTMLElement;
    panel.offer(article, { role: 'assistant', text: '其他项目的消息', at: 1 });
    staleSubmit();
  }
  assert.equal(sent.length, 0);
});

test('目标跨项目、空白、超长、离线和过期控件均拒绝发送，超时后不会自动重发', (t) => {
  const { panel, rows, sent, target, submit, edit, status } = setup(t, lead);
  target.choose(1);
  for (const text of ['  ', '字'.repeat(4000)]) { edit(text); submit.onclick(); }
  edit('提交验收');
  rows[0] = { ...agy, project: 'G:/other' };
  submit.onclick();
  rows[0] = agy;
  panel.sync(lead, true);
  target.choose(1);
  submit.onclick();
  panel.sync(lead, false);
  assert.equal(sent.length, 0);
  target.choose(1);
  submit.onclick();
  t.mock.timers.tick(20_000);
  assert.match(status.textContent, /不会自动重发/);
  target.choose(1);
  panel.close();
  submit.onclick();
  assert.equal(sent.length, 1);
});
