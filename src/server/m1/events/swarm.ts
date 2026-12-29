import { get } from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import type { Activity } from '../../../shared/m1.js';

const states: Record<string, string> = {
  working: '工作中', idle: '空闲', waiting: '等待中', blocked: '受阻',
  submitted: '已提交', passed: '已通过',
};

function publicId(value: unknown): value is string {
  return typeof value === 'string' && /^(?!swi_|sk-|gh[pousr]_|xox[baprs]-)[a-z][a-z0-9_-]{0,30}$/.test(value);
}

// Swarm 2.3.1's live view omits workspace. Check membership of the run in the selected
// project using only the public index columns. Never query board documents or posts.
async function belongsToProject(id: string, project: string) {
  const { DatabaseSync } = await import('node:sqlite');
  const home = process.env.CODEX_HOME || path.join(homedir(), '.codex');
  const db = new DatabaseSync(path.join(home, 'swarm', 'boards.sqlite'), { readOnly: true });
  try {
    const root = process.platform === 'win32' ? project.toLowerCase() : project;
    return !!db.prepare('SELECT 1 FROM boards WHERE id=? AND root=?').get(id, root);
  } finally {
    db.close();
  }
}

function dashboard(link: string, signal: AbortSignal) {
  // Use the dashboard's read-only route and skip the message feed. No redirects or proxy.
  return new Promise<string>((resolve, reject) => {
    const req = get(link + 'data?after=9999999999', {
      agent: false, signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
    }, response => {
      response.on('error', reject);
      if (response.statusCode !== 200 || !response.headers['content-type']?.startsWith('application/json')) {
        response.destroy();
        return reject();
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        if ((size += chunk.length) > 2 ** 21) {
          response.destroy();
          return reject();
        }
        chunks.push(chunk);
      });
      response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.on('error', reject);
  });
}

async function read(link: string, project: string, signal: AbortSignal): Promise<Activity[]> {
  const { id, members, state, tasks, coordinatorActual, you, updated } = JSON.parse(await dashboard(link, signal));
  if (typeof id !== 'string' || !/^sw_[a-f0-9]{16}$/.test(id) || !Array.isArray(members)
      || !['running', 'paused', 'finished', 'stopped'].includes(state)
      || !(await belongsToProject(id, project))) throw Error();
  const items: Activity[] = [];
  const assignments = new Map<string, string[]>();
  if (Array.isArray(tasks)) for (const task of tasks) {
    if (task?.state === 'retired' || !publicId(task?.id) || !publicId(task?.assignee)) continue;
    const list = assignments.get(task.assignee) ?? [];
    list.push(task.id);
    assignments.set(task.assignee, list);
  }
  function detail(name: string, label?: string) {
    const role = typeof label === 'string' && /^[\u4e00-\u9fffA-Za-z ]{1,18}$/.test(label) ? label : '';
    const ids = assignments.get(name)?.slice(0, 3).join(' / ');
    return ['Swarm', id.slice(-6), role, ids].filter(Boolean).join(' · ');
  }
  const inactive = state === 'paused' ? '已暂停' : '已结束';
  if (Number.isSafeInteger(updated) && updated > 0
      && (you === 'coordinator' || typeof coordinatorActual?.model === 'string' || assignments.has('coordinator'))) {
    items.push({ root: id, id, provider: 'codex', name: '协调人', at: updated,
      status: state === 'running' ? '团队运行中' : inactive, detail: detail('coordinator') });
  }
  for (const member of members.slice(0, 32)) {
    const { name, state: status, updated } = member;
    if (!publicId(name) || typeof status !== 'string' || !Object.hasOwn(states, status)
        || !Number.isSafeInteger(updated) || updated <= 0) continue;
    items.push({ root: id, id: id + '-' + name, provider: 'codex', name,
      status: state === 'running' ? states[status] : inactive, detail: detail(name, member.label), at: updated });
  }
  return items.sort((a, b) => b.at - a.at);
}

export function swarmObserver(project: string) {
  let active: AbortController | undefined;
  let items: Activity[] = [];
  let poll: NodeJS.Timeout | undefined;
  let lost = false;
  function close() {
    active?.abort();
    active = undefined;
    clearTimeout(poll);
    poll = undefined;
    lost = false;
    items = [];
  }
  async function observe(url: string) {
    close();
    const link = url.trim();
    if (!link) return;
    const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/[0-9a-f]{48}\/$/.exec(link);
    if (!match || Number(match[1]) < 1024 || Number(match[1]) > 65535) {
      throw Error('请粘贴本机 Swarm 实时看板的完整链接。');
    }
    const controller = active = new AbortController();
    async function refresh() {
      try {
        const rows = await read(link, project, controller.signal);
        if (controller.signal.aborted) return;
        items = rows;
        poll = setTimeout(refresh, 1500).unref();
      } catch {
        if (controller.signal.aborted) return;
        const connected = !!poll;
        close();
        if (connected) {
          lost = true;
          return;
        }
        throw Error('看板不可用或不属于当前项目，请检查授权链接和本地 Swarm 版本。');
      }
    }
    await refresh();
  }
  return { observe, close, observing: () => !!poll, observationLost: () => lost, snapshot: () => items };
}
