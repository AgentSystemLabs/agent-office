#!/usr/bin/env node
import { pathToFileURL } from 'node:url';

export const taskCardsTool = {
  name: 'task_cards',
  title: 'Coordinate the floor’s task cards',
  description: 'List or open cards on your floor. Create an objective you own, then create subtasks under your objective for workers returned by list_workers. Change a card you own to note, handoff, block, finish, or resume. Refresh its revision before changing it. A handoff records ownership and evidence; notify the owner separately when they are ready.',
  inputSchema: {
    type: 'object',
    properties: {
      operation: { type: 'string', enum: ['list', 'open', 'create', 'change'] },
      id: { type: 'string' },
      parentId: { type: 'string' },
      workerId: { type: 'string' },
      revision: { type: 'integer' },
      title: { type: 'string' },
      brief: { type: 'string' },
      skills: { type: 'string', description: 'Relevant approved skill names or paths, kept as references.' },
      action: { type: 'string', enum: ['note', 'handoff', 'block', 'finish', 'resume'] },
      note: { type: 'string' },
      evidence: { type: 'string' },
    },
    required: ['operation'],
    additionalProperties: false,
  },
  annotations: { destructiveHint: false, openWorldHint: false },
};

export async function taskCardRequest(args, env = process.env, fetchImpl = fetch) {
  const { AGENT_OFFICE_HOOK_URL: hook, AGENT_OFFICE_WORKER_ID: worker, AGENT_OFFICE_HOOK_TOKEN: token } = env;
  if (!hook || !worker || !token) throw new Error('Run task cards in an Agent Office worker.');
  const url = new URL('/office/task-cards', hook);
  url.searchParams.set('worker', worker);
  const res = await fetchImpl(url.href, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'The office refused this task card operation.');
  return JSON.stringify(data, null, 2);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    let raw = '';
    for await (const chunk of process.stdin) raw += chunk;
    console.log(await taskCardRequest(JSON.parse(raw || '{"operation":"list"}')));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
