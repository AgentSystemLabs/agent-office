/** A disposable, real loopback office with the native daemon replaced by a protocol fixture.
 * Only use inside a dedicated test process. No real credentials, hooks or model calls. */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { WorkerInfo } from '../../src/shared/protocol.js';
import { FixtureRpc, tick } from './native-fixture.js';

export async function waitUntil(predicate: () => unknown, description: string) {
  for (let i = 0; i < 300; i++) {
    if (predicate()) return;
    await delay(30);
  }
  throw new Error('Timed out waiting for ' + description);
}

export async function profileOffice(root: string) {
  const data = path.join(root, 'Demo');
  const projects = path.join(root, 'Projects');
  mkdirSync(data);
  mkdirSync(projects);
  for (const key of Object.keys(process.env)) {
    if (/^(AGENT_OFFICE_|CODEX_|OPENAI_|GH_|GITHUB_|CLAUDE_|ANTHROPIC_)|TOKEN|SECRET|API_KEY/i.test(key)) delete process.env[key];
  }
  Object.assign(process.env, {
    AGENT_OFFICE_LOCAL_ONLY: '1', AGENT_OFFICE_CODEX_NATIVE: '1', AGENT_OFFICE_DATA_ROOT: data, AGENT_OFFICE_WORK_ROOT: projects,
    AGENT_OFFICE_PLUS_HOME: path.join(root, 'Empty-Plus'), AGENT_OFFICE_FLY_HOME: path.join(root, 'Empty-Fly'),
    AGENT_OFFICE_NATIVE_BINARY: path.join(root, 'NoNativeBinary'),
  });
  const { NativeDesk } = await import('../../src/server/native/desk.js');
  const { loadConfig } = await import('../../src/server/config.js');
  const { startServer } = await import('../../src/server/server.js');
  const cfg = loadConfig([data, '--no-open', '--agent', 'codex', '--projects', projects, '--password', 'fixture-password']);
  cfg.port = 0;
  const rpcs = new Map<string, FixtureRpc>();
  const start = NativeDesk.prototype.start;
  NativeDesk.prototype.start = function(prompt, full) {
    const info = (this as unknown as { info: WorkerInfo }).info;
    const before = rpcs.get(info.id);
    const rpc = new FixtureRpc();
    rpc.provider = info.provider === 'codex-plus' ? 'openai' : 'proxy';
    if (info.sessionId) {
      rpc.id = info.sessionId;
      rpc.cwd = info.native!.cwd ?? projects;
      rpc.last = before?.last;
    }
    rpcs.set(info.id, rpc);
    Object.assign(this, { connect: async () => rpc });
    return start.call(this, prompt, full);
  };
  const boot = () => startServer(cfg, { publicDir: path.resolve('dist/public') });
  let office = await boot();
  const address = () => {
    const addr = office.server.address();
    assert.ok(addr && typeof addr !== 'string');
    return 'http://127.0.0.1:' + addr.port;
  };
  return {
    data, projects, rpcs, file: path.join(cfg.dataDir, 'workers.json'), address,
    floor: () => office.floors()[0],
    async restart() {
      office.shutdown();
      await tick();
      office = await boot();
    },
    async close() {
      NativeDesk.prototype.start = start;
      office.shutdown();
      await tick();
    },
  };
}

/** Call the exact URL registered on a new or resumed native thread. */
export function teamClient(rpc: FixtureRpc) {
  const { url, http_headers } = (rpc.calls('thread/resume')[0] ?? rpc.calls('thread/start')[0]).config.mcp_servers.agent_office_team;
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/office\/team\?worker=[a-f0-9]{12}$/);
  let next = 0;
  const request = async (method: string, params: unknown = {}, id = ++next, authorized = true) => {
    const res = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(authorized && http_headers) },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    return { status: res.status, body: await res.json() };
  };
  return {
    request,
    async tool(name: string, args: Record<string, unknown> = {}, id?: number) {
      const { body, status } = await request('tools/call', { name, arguments: args }, id);
      assert.equal(status, 200);
      assert.equal(body.result?.isError, false, body.result?.content?.[0]?.text ?? 'Tool call failed');
      return JSON.parse(body.result.content[0].text);
    },
  };
}
