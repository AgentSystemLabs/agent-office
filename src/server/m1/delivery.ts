import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Activity, Request, Update } from '../../shared/m1.js';
import { officeReplySuffix } from '../discovery/agy.js';
import { inspectCodex, deliverCodex, wakeCodex } from '../discovery/native-codex.js';
import { antigravitySidecar } from './sidecar.js';
import { antigravityBridge, threadId } from './bridge.js';

type Receipt = Extract<Update, { type: 'delivery' }>;
type Mode = NonNullable<Activity['delivery']>['mode'];
export type Directory = {
  items: Activity[];
  readers: Map<string, Activity>;
  members: Map<string, Activity>;
  projects?: ReadonlySet<string>;
};
export const folderKey = (p: string) =>
  process.platform === 'win32' ? path.normalize(p).toLowerCase() : path.normalize(p);
const feedback = {
  accepted: 'Codex 已接受当前轮次的追加输入。',
  queued: '已进入 Codex 原会话队列。',
  failed: '发送失败。请刷新工位，检查原会话和本机服务。',
  unknown: '未能确认送达。请在原会话核对，办公室不会自动重发。',
  expired: '等待已结束，原会话没有领取，消息已撤回。',
  picked: '反重力钩子已取件并返回输入，请等候原会话响应。',
};

export function deliveryService(
  fresh: (id: string) => Promise<Directory>,
  bridge = antigravityBridge(),
  native = { inspectCodex, deliverCodex, wakeCodex },
  online: () => boolean = () => true,
  sidecar = antigravitySidecar(),
  dataDir?: string,
) {
  const salt = randomUUID();
  const token = (...parts: unknown[]) =>
    createHash('sha256')
      .update(salt + JSON.stringify(parts))
      .digest('hex')
      .slice(0, 32);
  const pending = new Set<string>();
  const seen = new Map<string, number>();
  const probes = new Map<
    string,
    { at: number; info?: Awaited<ReturnType<typeof inspectCodex>>; busy?: boolean; parent?: string }
  >();
  // Persist acknowledgements only, never the request or the reply body.
  const receipts = dataDir && path.join(dataDir, 'office-receipts.json');
  const digest = (thread: string) => createHash('sha256').update(thread).digest('hex');
  const replies = new Map<string, Set<string>>();
  if (receipts)
    try {
      const stat = lstatSync(receipts);
      if (stat.isFile() && stat.size < 2 * 1024 * 1024) {
        const entries: unknown = JSON.parse(readFileSync(receipts, 'utf8'));
        if (Array.isArray(entries))
          for (const pair of entries.slice(-200)) {
            if (
              !Array.isArray(pair) ||
              typeof pair[0] !== 'string' ||
              !/^[0-9a-f]{64}$/.test(pair[0]) ||
              !Array.isArray(pair[1])
            )
              continue;
            replies.set(
              pair[0],
              new Set<string>(
                pair[1]
                  .filter((id) => typeof id === 'string' && (threadId.test(id) || /^[0-9a-f]{64}$/.test(id)))
                  .slice(-100),
              ),
            );
          }
      }
    } catch {
      /* Missing or unreadable receipts cannot authorize a reply. */
    }
  function remember(thread: string, tag: string) {
    if (closed) return;
    const key = digest(thread);
    const ids = replies.get(key) ?? new Set<string>();
    ids.add(tag);
    if (ids.size > 100) ids.delete(ids.values().next().value!);
    replies.delete(key);
    replies.set(key, ids);
    if (replies.size > 200) replies.delete(replies.keys().next().value!);
    if (receipts)
      try {
        const tmp = receipts + '.' + randomUUID();
        writeFileSync(tmp, JSON.stringify(Array.from(replies, ([key, set]) => [key, [...set]])), {
          flag: 'wx',
          mode: 0o600,
        });
        renameSync(tmp, receipts);
      } catch {
        /* Keep the in-memory acknowledgement. A persistence error must never cause a resend. */
      }
  }
  let closed = false;
  let current: Directory | undefined;

  function probe(reader: Activity, deskId?: string) {
    const id = reader.thread;
    if (closed || !online() || reader.source !== 'codex' || !id || !threadId.test(id)) return;
    const row = current?.items.find((r) => (deskId ? r.id === deskId : current?.readers.get(r.id) === reader));
    const owner = row && current?.readers.get(row.root);
    const parent = reader.id !== reader.root && owner?.id === reader.root ? owner.thread : undefined;
    if (reader.id !== reader.root && !parent) return;
    const old = probes.get(id);
    if (old && old.parent === parent && (old.busy || Date.now() - old.at < 5000)) return;
    const pendingProbe = { at: Date.now(), busy: true, parent, info: old?.parent === parent ? old?.info : undefined };
    probes.set(id, pendingProbe);
    void native
      .inspectCodex(id, parent)
      .catch(() => undefined)
      .then((info) => {
        if (!closed && probes.get(id) === pendingProbe) probes.set(id, { info, parent, at: Date.now() });
      });
  }

  function unavailable(thread: string) {
    const state = probes.get(thread)?.info?.state;
    return state === 'restricted' || state === 'offline';
  }

  function resolve(row: Activity, directory: Directory, hooked: boolean, connectedSidecar: boolean) {
    if (closed || row.seat !== undefined) return;
    const { readers, members } = directory;
    const reader = readers.get(row.id);
    const member = members.get(row.id);
    if (row.source === 'swarm' && !member) return;
    const sameProject = (other: Activity) => {
      if (!row.project || !other.project) return false;
      const a = folderKey(row.project),
        b = folderKey(other.project);
      return a === b || (directory.projects?.has(a) && directory.projects.has(b));
    };
    if (row.source === 'swarm' && reader && !sameProject(reader)) return;
    const direct = reader?.thread;
    const valid = direct && threadId.test(direct) && reader.provider === row.provider;
    const lead = readers.get(row.root);
    const parent =
      reader &&
      reader.id !== reader.root &&
      lead?.source === 'codex' &&
      lead.id === reader.root &&
      lead.id === lead.root &&
      row.root !== row.id &&
      sameProject(lead)
        ? lead.thread
        : undefined;
    function route(mode: Mode, thread: string, turn?: string, prefix = '') {
      const stable = token(
        row.id,
        row.root,
        row.provider,
        row.project,
        member?.thread,
        direct,
        thread,
        reader?.project,
        readers.get(row.root)?.project,
        parent,
      );
      const key = token(stable, mode, turn, prefix);
      return {
        delivery: { mode, key, stable },
        thread,
        turn,
        prefix,
        parent: mode === 'steer' || mode === 'wake' ? parent : undefined,
      };
    }
    if (row.provider === 'agy') {
      if (reader?.blocked) return;
      if (valid && reader.source === 'agy' && connectedSidecar) return route('sidecar', direct);
      if (valid && reader.source === 'agy' && hooked) return route('hook', direct);
      return;
    }
    if (!online()) return;
    if (valid && reader.source === 'codex') {
      const root = row.id === row.root && reader.id === reader.root;
      const check = probes.get(direct);
      const info = (root || parent) && check?.parent === parent ? check?.info : undefined;
      if (info?.state === 'active' && info.turn && (root || info.direct === true))
        return route('steer', direct, info.turn);
      if (info?.state === 'idle' && info.direct && !reader.live && (reader.codexIdle || !root))
        return route('wake', direct);
      if (info?.state === 'offline' || (root && unavailable(direct))) return;
      if (row.id === row.root && reader.id === reader.root) return route('queue', direct);
    }
    // Only a real relationship can authorize a relay. Never substitute a same-name worker or project.
    if (row.root === row.id) return;
    if (
      lead?.source !== 'codex' ||
      !sameProject(lead) ||
      lead.id !== lead.root ||
      !lead.thread ||
      !threadId.test(lead.thread) ||
      unavailable(lead.thread) ||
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
    const gravity = directory.items.some((r) => r.provider === 'agy');
    const hooked = gravity && bridge.installed();
    const connectedSidecar = gravity && sidecar.online();
    const offer = gravity && !connectedSidecar && !sidecar.installed();
    return directory.items.map((row) => {
      const target = resolve(row, directory, hooked, connectedSidecar);
      const setupSidecar = offer && row.provider === 'agy' && row.readable;
      if (target) return { ...row, setupSidecar, delivery: target.delivery };
      if (row.blocked) return row;
      if (row.provider === 'codex' && !online()) return { ...row, blocked: '只读 · 等待连接本机 Codex 服务' };
      if (!hooked && row.provider === 'agy' && row.readable)
        return {
          ...row,
          setupSidecar,
          setup: true,
          blocked: offer ? '只读 · 尚未启用反重力原会话输入' : '只读 · 请在反重力的自动化页面启用 Agent Office',
        };
      return row;
    });
  }
  function lookup(dir: Directory | undefined, id: string) {
    const row = dir?.items.find((r) => r.id === id);
    return row && dir
      ? resolve(row, dir, row.provider === 'agy' && bridge.installed(), row.provider === 'agy' && sidecar.online())
      : undefined;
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
      let relay: Awaited<ReturnType<typeof inspectCodex>> | undefined;
      // Queueing does not go through the native turn checks. Recheck the actual receiving thread.
      if (previous.delivery.mode === 'relay' || previous.delivery.mode === 'queue') {
        const info = await native.inspectCodex(previous.thread).catch(() => undefined);
        if (closed || !info) return receipt('failed', '无法核实接收方状态，未发送。');
        if (info.state === 'unloaded') probes.delete(previous.thread);
        else probes.set(previous.thread, { info, at: Date.now() });
        if (unavailable(previous.thread)) return receipt('failed', '接收方已离线或只读，未发送。');
        if (previous.delivery.mode === 'relay' && info.direct === true) relay = info;
      }
      const next = lookup(await fresh(id), id);
      if (!connected() || next?.delivery.key !== target || lookup(current, id)?.delivery.key !== target)
        return receipt('failed', '原会话或轮次已变化，未发送。');
      if (next.delivery.mode === 'hook' || next.delivery.mode === 'sidecar') {
        const tag = randomUUID();
        const request = text + officeReplySuffix(tag);
        if (next.delivery.mode === 'sidecar') {
          const status = await sidecar.send(next.thread, request).catch(() => 'unknown' as const);
          if (status === 'accepted') {
            remember(next.thread, tag);
            return receipt(status, 'Sidecar 已向指定的反重力原会话发送。');
          }
          return receipt(status);
        }
        if (request.length > 4000) return receipt('failed', '钩子需要预留回信格式，请将消息缩短到 3800 字以内。');
        await bridge.enqueue(next.thread, request, (state) => {
          if (state === 'picked') remember(next.thread, tag);
          receipt(state);
        });
        return receipt('queued', '等待反重力下次调用模型时取件，3 分钟后过期。不会唤醒空闲会话。');
      }
      if (relay && (relay.state === 'active' || relay.state === 'idle')) {
        if (relay.state === 'active' && !relay.turn) return receipt('failed');
        const message = next.prefix + text;
        const state = await (
          relay.state === 'idle'
            ? native.wakeCodex(next.thread, message)
            : native.deliverCodex(next.thread, message, relay.turn)
        ).catch(() => 'unknown' as const);
        probes.delete(next.thread);
        if (state === 'accepted') return receipt(state, '负责人原会话已接收转达请求，尚未确认成员收到。');
        return receipt(state);
      }
      if (next.delivery.mode === 'wake') {
        const result = await (
          next.parent ? native.wakeCodex(next.thread, text, next.parent) : native.wakeCodex(next.thread, text)
        ).catch(() => 'unknown' as const);
        probes.delete(next.thread);
        if (result === 'accepted') return receipt(result, 'Codex 已在原会话开始新一轮。');
        return receipt(result);
      }
      const state = await (
        next.parent
          ? native.deliverCodex(next.thread, text, next.turn, next.parent)
          : native.deliverCodex(next.thread, next.prefix + text, next.turn)
      ).catch(() => 'unknown' as const);
      // The desktop queue may omit user_message. Only the exact text accepted for this thread is public.
      if (state === 'queued') remember(next.thread, digest(next.prefix + text));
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
    replies(thread: string): ReadonlySet<string> | undefined {
      return replies.get(digest(thread));
    },
    enableSidecar() {
      if (!current?.items.some((item) => item.provider === 'agy' && item.readable))
        throw Error('未发现可验证的反重力会话。');
      sidecar.install();
    },
    enable() {
      if (!current?.items.some((item) => item.provider === 'agy' && item.readable))
        throw Error('未发现可验证的反重力会话。');
      bridge.install();
    },
    close() {
      closed = true;
      current = undefined;
      bridge.close();
      sidecar.close();
      replies.clear();
      probes.clear();
    },
  };
}
