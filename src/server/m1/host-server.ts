import { createServer } from 'node:http';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { Auth } from '../auth.js';
import { Accounts } from '../accounts.js';
import { readBody, readBytes, send } from '../http/util.js';
import { createDictation, MAX_PCM_BYTES } from './dictation.js';
import { findPublicDir, publicFile, serveFile } from '../http/static.js';
import { ROOM_SLOTS, type Request, type Update } from '../../shared/m1.js';
import { realpathSync, statSync } from 'node:fs';
import { Workstation } from './terminal.js';
import { openBrowser } from '../browser.js';
import { createEvents } from './events/index.js';
import { desktopSources, watchSources } from './discovery.js';

export async function serveOffice(opt: {
  project: string;
  dataDir: string;
  port: number;
  instance: string;
  discover?: boolean;
}) {
  const { project, dataDir, instance } = opt;
  const auth = new Auth(randomBytes(32), randomBytes(16), randomBytes(32).toString('hex'), new Accounts(dataDir));
  const dir = findPublicDir();
  const dictate = createDictation();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });
  let host: string;
  const server = createServer(async (req, res) => {
    try {
      if (req.headers.host !== host) return send(res, 403, { error: '无法识别此地址' });
      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        res.end(instance);
        return;
      }
      if (req.method === 'POST' && req.url === '/api/link') {
        if (req.headers.origin !== 'http://' + host || !auth.allowAttempt('local'))
          return send(res, 403, { error: '登录受限' });
        const token = await readBody(req, 128);
        if (!auth.useLinkKey(token)) return send(res, 401, { error: '链接已失效' });
        auth.recordSuccess('local');
        return send(res, 200, { ok: true }, { 'set-cookie': auth.cookie(req, auth.issue(), false) });
      }
      if (req.method === 'POST' && req.url === '/api/dictate') {
        if (req.headers.origin !== 'http://' + host || !auth.fromRequest(req))
          return send(res, 403, { error: '请重新登录办公室。' });
        const size = Number(req.headers['content-length']);
        if (req.headers['content-type'] !== 'application/octet-stream' || !Number.isSafeInteger(size) ||
          size < 2 || size % 2 || size > MAX_PCM_BYTES) return send(res, 400, { error: '请使用 30 秒以内的有效录音。' });
        const pcm = await readBytes(req, MAX_PCM_BYTES);
        try {
          const text = await dictate(pcm);
          return send(res, 200, { ok: true, text });
        } catch (error) {
          return send(res, 422, { error: error instanceof Error ? error.message : '本机听写失败。' });
        }
      }
      const pathname = new URL(req.url || '/', 'http://' + host).pathname;
      const file =
        req.method === 'GET' && (pathname === '/' || /^\/assets\/[A-Za-z0-9_./-]+$/.test(pathname))
          ? publicFile(dir, pathname === '/' ? 'm1.html' : pathname)
          : undefined;
      if (!file) return send(res, 404, { error: '页面不存在' });
      serveFile(res, file, pathname !== '/');
    } catch {
      if (!res.headersSent) send(res, 400, { error: '请求无效' });
    }
  });
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (
      req.url !== '/ws' ||
      req.headers.host !== host ||
      req.headers.origin !== 'http://' + host ||
      !auth.fromRequest(req)
    ) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opt.port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('无法绑定本地端口');
  host = '127.0.0.1:' + addr.port;
  const events = createEvents(project, dataDir);
  const desktops = watchSources(opt.discover ? desktopSources(project) : [], dataDir);
  function push(ws: WebSocket, update: Update) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 4 * 1024 * 1024) {
      ws.terminate();
      return;
    }
    ws.send(JSON.stringify(update));
  }
  const broadcast = (update: Update) => {
    for (const ws of wss.clients) push(ws, update);
  };
  function statuses() {
    for (const ws of wss.clients) stations.forEach((s, i) => push(ws, { type: 'status', i, seat: s.status(ws) }));
  }
  const stations = new Map<number, Workstation>();
  const folders = new Map<string, number>([[project, 0]]);
  const locations = new Map<number, string>();
  function createStation(i: number, folder: string) {
    if (stations.size >= 128) throw Error('本机终端已达到上限。');
    const s = new Workstation(i, i % 2 ? 'agy' : 'codex', broadcast, statuses);
    stations.set(i, s);
    locations.set(i, folder);
    return s;
  }
  createStation(0, project);
  createStation(1, project);
  const active = new Set<WebSocket>();
  let lastActivity = '';
  const activity = () => {
    const view = desktops.snapshot(events.snapshot());
    const visible = new Set([project, ...locations.values()]);
    for (const item of view.items) {
      const folder = item.project;
      if (!folder || !path.isAbsolute(folder)) continue;
      if (!folders.has(folder)) folders.set(folder, folders.size * ROOM_SLOTS);
      visible.add(folder);
    }
    return {
      type: 'activity' as const,
      ...view,
      spaces: [...folders].filter(([folder]) => visible.has(folder)),
      observing: events.observing(),
      lost: events.observationLost(),
    };
  };
  const screens = setInterval(() => stations.forEach((s) => s.flush()), 150);
  const poll = setInterval(() => {
    if (!wss.clients.size) return;
    desktops.poll();
    try {
      const msg = activity(),
        json = JSON.stringify(msg);
      if (lastActivity !== json) {
        lastActivity = json;
        broadcast(msg);
      }
    } catch {
      if (lastActivity !== 'error') broadcast({ type: 'notice', message: '外部观测暂时无法刷新。' });
      lastActivity = 'error';
    }
  }, 1000);
  const pulse = setInterval(() => {
    for (const ws of wss.clients) {
      if (!active.delete(ws)) {
        ws.terminate();
        continue;
      }
      ws.ping();
    }
  }, 12000);
  wss.on('connection', (ws) => {
    desktops.poll();
    active.add(ws);
    const respond = (msg: Update) => push(ws, msg);
    const notice = (message: string) => respond({ type: 'notice', message });
    ws.on('error', () => ws.terminate());
    ws.on('pong', () => active.add(ws));
    ws.on('close', () => {
      active.delete(ws);
      for (const s of stations.values()) s.release(ws);
    });
    respond({ type: 'init', project: path.basename(project) || project, folder: project });
    statuses();
    for (const s of stations.values()) s.sendSnapshot(respond);
    let reading = false;
    try {
      respond(activity());
    } catch {
      notice('外部观测暂时无法刷新。');
    }
    ws.on('message', async (data) => {
      try {
        const m: Request = JSON.parse(data.toString());
        if (m.type === 'intervene') {
          await desktops.submit(m, respond, () => ws.readyState === WebSocket.OPEN);
          return;
        }
        if (m.type === 'enable-sidecar') {
          try {
            desktops.enableSidecar();
            respond(activity());
            notice('已安装。请在反重力的自动化页面启用 Agent Office。');
          } catch {
            notice('安装失败，请检查是否有同名 Sidecar 或目录权限异常。');
          }
          return;
        }
        if (m.type === 'enable-bridge') {
          try {
            desktops.enable();
            respond(activity());
            notice('已配置反重力输入，等待桌面端加载钩子。');
          } catch {
            notice('无法启用，请检查反重力的 hooks.json 及同名文件。');
          }
          return;
        }
        if (m.type === 'open-original' && typeof m.id === 'string') {
          const link = desktops.codexLink(m.id);
          if (!link || !openBrowser(link)) throw Error('未找到可打开的 Codex 原会话。');
          notice('已请求打开对应的 Codex 原会话。');
          return;
        }
        if (
          m.type === 'conversation' &&
          typeof m.id === 'string' &&
          m.id.length < 180 &&
          typeof m.request === 'number'
        ) {
          const result = { type: 'conversation' as const, id: m.id, request: m.request };
          if (reading || (m.before !== undefined && (!Number.isSafeInteger(m.before) || m.before <= 0))) {
            respond({ ...result, page: { messages: [] }, error: '正在读取或页码无效，请稍后重试。' });
            return;
          }
          reading = true;
          try {
            const page = await desktops.conversation(m.id, m.before);
            respond({ ...result, page });
          } catch {
            respond({ ...result, page: { messages: [] }, error: '原会话暂时无法读取，请刷新或回到桌面查看。' });
          } finally {
            reading = false;
          }
          return;
        }
        if (m.type === 'observe' && typeof m.text === 'string' && m.text.length < 1024) {
          try {
            await events.observe(m.text);
            respond(activity());
            notice(m.text ? '已关联本项目的实时看板' : '已解除看板关联');
          } catch {
            notice('无法关联。请检查本项目的 Swarm 实时看板链接与访问权限。');
          }
          return;
        }
        if (!Number.isSafeInteger(m.i) || m.i < 0) throw Error('无效工位。');
        let s = stations.get(m.i);
        if (m.type === 'acquire' && m.folder !== undefined) {
          const office = activity().spaces.find(([folder]) => folder === m.folder);
          if (!office || m.i < office[1] || m.i >= office[1] + ROOM_SLOTS || (s && locations.get(m.i) !== m.folder))
            throw Error('项目工位已变化，请重新打开。');
          if (!s) s = createStation(m.i, office[0]);
        }
        if (!s) throw Error('该工位仅支持观测。');
        if (m.type === 'acquire') {
          for (const other of stations.values()) if (other !== s) other.release(ws);
          s.acquire(ws);
          return;
        }
        if (m.type === 'release') {
          s.release(ws);
          return;
        }
        s.check(ws);
        if (m.type === 'input' && typeof m.text === 'string' && m.text.length <= 32768) {
          s.write(ws, m.text);
          return;
        }
        if (m.type === 'interrupt') {
          s.write(ws, '\x03');
          return;
        }
        if (m.type === 'stop') {
          s.stop();
          return;
        }
        if (m.provider !== 'codex' && m.provider !== 'agy') throw Error('请选择有效的 Agent。');
        if (m.type === 'start') {
          if (s.active) throw Error('该工位已经在运行。');
          const folder = locations.get(m.i)!;
          if (!statSync(folder).isDirectory() || path.relative(folder, realpathSync.native(folder)))
            throw Error('项目路径已变化。');
          s.start(
            m.provider,
            folder,
            folder === project
              ? events.launch(m.provider, m.i)
              : { args: m.provider === 'agy' ? ['--no-server'] : [], env: {} },
          );
          return;
        }
        if (m.type === 'hooks') {
          if (locations.get(m.i) !== project) throw Error('仅启动目录可启用项目 Hooks。');
          const result = events.install(m.provider);
          notice(
            result === 'exists'
              ? '发现现有配置，已保留，请按说明合并。'
              : '项目 Hooks 已就绪。下次启动 CLI 后请核对信任提示。',
          );
          return;
        }
        throw Error('操作无效。');
      } catch (err) {
        notice(err instanceof Error && !(err instanceof SyntaxError) ? err.message.slice(0, 260) : '操作无效。');
      }
    });
  });
  return {
    host,
    login: () => 'http://' + host + '/#key=' + auth.linkKey(),
    async close() {
      clearInterval(screens);
      clearInterval(poll);
      clearInterval(pulse);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      const done = new Promise<void>((resolve) => server.close(() => resolve()));
      await Promise.all([...stations.values()].map((s) => s.close()));
      desktops.close();
      events.close();
      await done;
    },
  };
}
