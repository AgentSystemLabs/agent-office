// Runs as a short-lived native command hook. Keep prompts, arguments and results out of IPC.
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { createConnection } from 'node:net';
import path from 'node:path';

const knownTools = new Set([
  'Bash', 'Edit', 'Write', 'Read', 'Grep', 'Glob', 'Task', 'Agent', 'WebSearch', 'WebFetch',
  'exec_command', 'apply_patch', 'write_stdin', 'shell', 'shell_command', 'spawn_agent',
  'read_file', 'write_file', 'edit_file', 'run_command', 'search_web', 'manage_task', 'invoke_subagent',
  'send_message', 'ask_question', 'list_subagents', 'manage_subagents', 'generate_image',
]);

function toolName(name: unknown) {
  if (typeof name !== 'string') return;
  if (knownTools.has(name)) return name;
  return /^(mcp_|call_mcp_tool)/.test(name) ? 'MCP' : '其他工具';
}

function key(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 256) return;
  return createHash('sha256').update(value).digest('hex').slice(0, 24);
}

async function report() {
  const [, , provider, endpoint] = process.argv;
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    if ((size += chunk.length) <= 2 ** 21) chunks.push(chunk);
  }
  if (size > 2 ** 21) return;
  const { project, pipe } = JSON.parse(readFileSync(endpoint, 'utf8'));
  if (typeof pipe !== 'string') return;
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const agy = provider === 'agy';
  const paths = agy ? input.workspacePaths : [input.cwd];
  if (!Array.isArray(paths) || !paths.length || paths.length > 64) return;
  if (agy && input.cwd) paths.push(input.cwd);
  if (!paths.every(p => {
    if (typeof p !== 'string' || !path.isAbsolute(p) || /^[\\/]{2}/.test(p)) return false;
    const rel = path.relative(project, realpathSync.native(p));
    return !path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..';
  })) return;

  const session = key(agy ? input.conversationId : input.session_id);
  const root = agy && input.rootConversationId ? key(input.rootConversationId) : session;
  const event = agy ? input.hookEventName : input.hook_event_name;
  const child = agy ? (root === session ? undefined : session) : key(input.agent_id);
  if (!session || !root || typeof event !== 'string' || !/^[A-Za-z]{1,32}$/.test(event)) return;
  if (!agy && !child && (input.agent_id || input.agent_type || /^Subagent/.test(event))) return;
  const tool = toolName(agy ? input.toolCall?.name : input.tool_name);
  const signal = JSON.stringify({ provider, root, event, child, tool,
    missingRoot: agy && !input.rootConversationId,
    resume: !agy && event === 'SessionStart' && input.source === 'resume',
    failed: agy && event === 'PostToolUse' && !!input.error,
    launch: process.env.OFFICE_M1_LAUNCH });
  const socket = createConnection(pipe);
  socket.on('error', () => socket.destroy());
  socket.setTimeout(750, () => socket.destroy());
  socket.end(signal);
}

// Offline or malformed input must never affect the host's tool or permission decisions.
report().catch(() => {}).finally(() => process.stdout.write('{}'));
