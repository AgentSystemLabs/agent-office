import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { serveOffice } from '../src/server/m1/host-server.js';
import { linkedMember } from '../src/server/discovery/codex.js';

test('M1.9 local voice requires same-origin login and bounded raw PCM', async (t) => {
  const project = mkdtempSync(path.join(tmpdir(), 'm19-voice-'));
  const service = await serveOffice({ project, dataDir: project, port: 0, instance: 'demo' });
  t.after(async () => {
    await service.close();
    rmSync(project, { recursive: true, force: true });
  });
  const origin = 'http://' + service.host;
  const r = await fetch(origin + '/api/link', {
    method: 'POST',
    headers: { origin },
    body: new URL(service.login()).hash.slice(5),
  });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie')!.split(';')[0];
  const send = async (size: number, from = origin, auth = cookie, type = 'application/octet-stream') => {
    const res = await fetch(origin + '/api/dictate', {
      method: 'POST',
      headers: { origin: from, cookie: auth, 'content-type': type },
      body: Buffer.alloc(size),
    });
    assert.match((await res.json()).error, /[\u4e00-\u9fff]/);
    return res.status;
  };
  assert.equal(await send(2, origin, ''), 403);
  assert.equal(await send(2, 'https://example.invalid'), 403);
  assert.equal(await send(2, origin, cookie, 'text/plain'), 400);
  for (const n of [0, 3, 960002]) assert.equal(await send(n), 400);
});
test('M1.9 an inactive Swarm child must have a corroborating Desktop log to be probed', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'm19-member-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  using db = new DatabaseSync(path.join(dir, 'state_5.sqlite'));
  db.exec('CREATE TABLE threads (id,rollout_path,originator,archived,updated_at,cwd)');
  const parent = randomUUID(),
    child = randomUUID();
  const digest = (s: string) => createHash('sha256').update(s).digest('hex');
  const root = path.join(dir, 'sessions', '2001', '01', '01');
  mkdirSync(root, { recursive: true });
  const file = path.join(root, 'rollout-2001-01-01T00-00-00-' + child + '.jsonl');
  const timestamp = new Date(Date.now() - 900000).toISOString();
  const save = (source: unknown) =>
    writeFileSync(
      file,
      JSON.stringify({ type: 'session_meta', payload: { id: child, cwd: dir, source } }) +
        '\n' +
        JSON.stringify({ type: 'event_msg', timestamp, payload: { type: 'task_complete' } }) +
        '\n',
    );
  db.prepare("INSERT INTO threads VALUES(?,?,'Codex Desktop',0,10,?)").run(child, file, dir);
  save('vscode');
  assert.equal(await linkedMember(dir, child, digest(child)), undefined);
  save({ subagent: { thread_spawn: { parent_thread_id: parent } } });
  assert.equal(await linkedMember(dir, child, digest(parent)), undefined);
  const row = await linkedMember(dir, child, digest(child));
  assert.equal(row?.root, 'codex-' + digest(parent).slice(0, 24));
  assert.equal(row?.project, dir);
  assert.equal(row?.thread, child);
  db.exec('UPDATE threads SET archived=1');
  assert.equal(await linkedMember(dir, child, digest(child)), undefined);
});
