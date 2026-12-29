import { createHash, randomUUID } from 'node:crypto';
import type { Activity, Request, Update } from '../../shared/m1.js';
import { activeTurn, deliverCodex } from '../discovery/native-codex.js';
import { antigravityBridge, threadId } from './bridge.js';

type Receipt = Extract<Update, { type: 'delivery' }>;
type Mode = NonNullable<Activity['delivery']>['mode'];
export type Directory = { items: Activity[]; readers: Map<string, Activity>; members: Map<string, Activity> };
const feedback = {
  accepted: 'Codex 已接受当前轮次的追加输入。',
  queued: '已进入 Codex 原会话队列，等待处理。',
  failed: '发送失败。请刷新工位，检查原会话和本机服务。',
  unknown: '未能确认送达。请在原会话核对，办公室不会自动重发。',
  expired: '等待已结束，原会话没有领取，消息已撤回。',
  picked: '反重力钩子已取件并返回输入，请等候原会话响应。',
};

export function deliveryService(
  fresh: () => Promise<Directory>,
  bridge = antigravityBridge(),
  native = { activeTurn, deliverCodex },
  online: () => boolean = () => true,
) {
  const salt = randomUUID();
  const token = (...parts: unknown[]) =>
    createHash('sha256')
      .update(salt + JSON.stringify(parts))
      .digest('hex')
      .slice(0, 32);
  const pending = new Set<string>();
  const seen = new Map<string, number>();
  const probes = new Map<string, { at: number; turn?: string; busy?: boolean }>();
  let closed = false;
  let current: Directory | undefined;

  function probe(reader: Activity) {
    const id = reader.thread;
    if (closed || !online() || reader.source !== 'codex' || !id || !threadId.test(id)) return;
    const old = probes.get(id);
    if (old && (old.busy || Date.now() - old.at < 5000)) return;
    probes.set(id, { at: Date.now(), busy: true, turn: old?.turn });
    void native
      .activeTurn(id)
      .catch(() => undefined)
      .then((turn) => {
        if (!closed) probes.set(id, { turn, at: Date.now() });
      });
  }

  function resolve(row: Activity, directory: Directory, hooked: boolean) {
    if (closed || row.seat !== undefined) return;
    const { readers, members } = directory;
    const reader = readers.get(row.id);
    const member = members.get(row.id);
    if (row.source === 'swarm' && !member) return;
    const direct = reader?.thread;
    const valid = direct && threadId.test(direct) && reader.provider === row.provider;
    function route(mode: Mode, thread: string, turn?: string, prefix = '') {
      const stable = token(row.id, row.provider, row.project, member?.thread, direct, thread);
      const key = token(stable, mode, turn, prefix);
      return { delivery: { mode, key, stable }, thread, turn, prefix };
    }
    if (row.provider === 'agy') {
      if (valid && reader.source === 'agy' && hooked) return route('hook', direct);
      return;
    }
    if (!online()) return;
    if (valid && reader.source === 'codex') {
      const turn = probes.get(direct)?.turn;
      if (turn) return route('steer', direct, turn);
      if (row.id === row.root && reader.id === reader.root) return route('queue', direct);
    }
    // Only a real relationship can authorize a relay. Never substitute a same-name worker or project.
    if (row.root === row.id) return;
    const lead = readers.get(row.root);
    if (
      lead?.source !== 'codex' ||
      lead.id !== lead.root ||
      !lead.thread ||
      !threadId.test(lead.thread) ||
      lead.thread === direct ||
      !directory.items.some((x) => x.id === row.root && x.seat === undefined)
    )
      return;
    if (member && member.root === row.root && member.thread && member.thread !== members.get(row.root)?.thread) {
      return route(
        'relay',
        lead.thread,
        undefined,
        '请仅向现有 Swarm 团队 ' +
          row.root +
          ' 中的成员 ' +
          member.name +
          ' 转达以下指令。如无法转达，请说明原因，不要新建会话或成员。\n',
      );
    }
    if (valid && reader.root === lead.id && reader.id !== reader.root)
      return route(
        'relay',
        lead.thread,
        undefined,
        '请仅向现有子成员 ' + direct + ' 转达以下指令。如无法转达，请说明原因，不要新建会话或成员。\n',
      );
  }

  function describe(directory: Directory) {
    current = directory;
    for (const [id, p] of probes) if (Date.now() - p.at > 60000) probes.delete(id);
    const hooked = directory.items.some((r) => r.provider === 'agy') && bridge.installed();
    return directory.items.map((row) => {
      const target = resolve(row, directory, hooked);
      if (target) return { ...row, delivery: target.delivery };
      if (row.provider === 'codex' && !online()) return { ...row, blocked: '只读 · 等待连接本机 Codex 服务' };
      if (!hooked && row.provider === 'agy' && row.readable)
        return { ...row, setup: true, blocked: '只读 · 尚未启用反重力原会话输入' };
      return row;
    });
  }
  function lookup(dir: Directory | undefined, id: string) {
    const row = dir?.items.find((r) => r.id === id);
    return row && dir ? resolve(row, dir, row.provider === 'agy' && bridge.installed()) : undefined;
  }

  async function submit(m: Request, respond: (receipt: Receipt) => void, connected: () => boolean) {
    const { id, target, nonce, text } = m;
    if (
      typeof id !== 'string' ||
      id.length > 180 ||
      typeof target !== 'string' ||
      !/^[a-f0-9]{32}$/.test(target) ||
      typeof nonce !== 'string' ||
      !threadId.test(nonce)
    )
      throw Error('工位地址无效。');
    const receipt = (state: Receipt['state'], message = feedback[state]) =>
      respond({ type: 'delivery', id, target, nonce, state, message });
    if (
      m.type !== 'intervene' ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 4000 ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)
    )
      return receipt('failed', '请输入 1 到 4000 字的有效指令。');
    const previous = lookup(current, id);
    if (!previous || previous.delivery.key !== target) return receipt('failed', '工位或会话已变化，请重新核对。');
    for (const [key, at] of seen) if (Date.now() - at > 600000) seen.delete(key);
    if (seen.has(nonce)) return receipt('unknown', '已拦截重复请求，请核对原会话。');
    if (pending.has(previous.thread) || seen.size >= 4096) return receipt('failed', '已有消息正在投递，请稍后再试。');
    seen.set(nonce, Date.now());
    pending.add(previous.thread);
    try {
      const next = lookup(await fresh(), id);
      if (!connected() || next?.delivery.key !== target || lookup(current, id)?.delivery.key !== target)
        return receipt('failed', '原会话或轮次已变化，未发送。');
      if (next.delivery.mode === 'hook') {
        await bridge.enqueue(next.thread, text, (state) => receipt(state));
        return receipt('queued', '等待反重力下次调用模型时取件，3 分钟后过期。不会唤醒空闲会话。');
      }
      const state = await native
        .deliverCodex(next.thread, next.prefix + text, next.turn)
        .catch(() => 'unknown' as const);
      if (next.delivery.mode === 'relay' && state === 'queued')
        return receipt(state, '已进入负责人原会话队列，尚未确认转达给成员。');
      receipt(state);
    } catch {
      receipt('failed', '暂时无法投递。请检查原会话是否可用或仍有消息等待取件。');
    } finally {
      pending.delete(previous.thread);
    }
  }
  return {
    describe,
    probe,
    submit,
    enable() {
      if (!current?.items.some((item) => item.provider === 'agy' && item.readable))
        throw Error('未发现可验证的反重力会话。');
      bridge.install();
    },
    close() {
      closed = true;
      current = undefined;
      bridge.close();
      probes.clear();
    },
  };
}
