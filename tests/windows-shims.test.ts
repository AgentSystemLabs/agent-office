import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { direct, resolveCommand } from '../src/server/workers/process.js';
import { PlanLimitsReader } from '../src/server/limits.js';
import { TaskNamer } from '../src/server/tasks.js';

// As npm writes them (cmd-shim).
const HEAD = '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n';
const exeShim = (target: string) => `${HEAD}"%dp0%\\${target}"   %*\r\n`;
const nodeShim = (target: string) =>
  `${HEAD}\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*\r\n`;

function folder(t: { after(fn: () => void): void }) {
  // A space, as in C:\Users\Some One.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent office shim '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, 'pkg'));
  return dir;
}

test('an npm shim is started as the program it calls', (t) => {
  const dir = folder(t);
  const cmd = path.join(dir, 'claude.CMD');
  const exe = path.join(dir, 'pkg', 'claude.exe');
  writeFileSync(cmd, exeShim('pkg\\claude.exe'));
  assert.deepEqual(direct(cmd, ['-p'], true), { file: cmd, args: ['-p'] }, 'a missing program leaves the shim');
  writeFileSync(exe, '');
  assert.deepEqual(direct(cmd, ['-p', '--tools', ''], true), { file: exe, args: ['-p', '--tools', ''] });

  const js = path.join(dir, 'pkg', 'cli.js');
  writeFileSync(js, '');
  writeFileSync(cmd, nodeShim('pkg\\cli.js'));
  assert.deepEqual(direct(cmd, ['-p'], true), { file: process.execPath, args: [js, '-p'] });
  writeFileSync(path.join(dir, 'node.exe'), '');
  assert.equal(direct(cmd, [], true).file, path.join(dir, 'node.exe'), 'the node beside the shim comes first, as in the shim');
});

test('anything else is left alone, and so is everything on macOS and Linux', (t) => {
  const dir = folder(t);
  const cmd = path.join(dir, 'claude.cmd');
  writeFileSync(path.join(dir, 'pkg', 'claude.exe'), '');
  writeFileSync(cmd, exeShim('pkg\\claude.exe'));
  assert.deepEqual(direct(cmd, ['a'], false), { file: cmd, args: ['a'] });
  assert.deepEqual(direct('/usr/local/bin/claude', ['a'], true), { file: '/usr/local/bin/claude', args: ['a'] });
  writeFileSync(cmd, '@echo off\r\nset KEY=1\r\nclaude.exe --profile work %*\r\n');
  assert.deepEqual(direct(cmd, ['a'], true), { file: cmd, args: ['a'] }, 'a script of someone’s own');
});

// A `claude` of this platform's kind that answers the plan limits and the task names.
function fakeClaude(dir: string): string {
  const js = path.join(dir, 'pkg', 'cli.cjs');
  writeFileSync(
    js,
    `const args = process.argv.slice(2);
if (args.includes('--json-schema')) {
  let said = '';
  process.stdin.on('data', (d) => (said += d)).on('end', () => {
    const schema = JSON.parse(args[args.indexOf('--json-schema') + 1]);
    const system = args[args.indexOf('--system-prompt') + 1];
    const ok = schema.type === 'object' && system === 'say "hi" & %PATH%\\nand more' && said.includes('ship it');
    console.log(JSON.stringify({ structured_output: { name: ok ? 'Ship It' : 'Mangled', summary: 'Shipping' } }));
  });
} else {
  process.stdin.once('data', () => console.log(JSON.stringify({ type: 'control_response', response: { request_id: 'usage', subtype: 'success', response: { subscription_type: 'max', rate_limits: { five_hour: { utilization: 12 } } } } })));
}
`,
  );
  if (process.platform !== 'win32') {
    const file = path.join(dir, 'claude');
    writeFileSync(file, `#!/bin/sh\nexec '${process.execPath}' '${js}' "$@"\n`, { mode: 0o755 });
    return file;
  }
  writeFileSync(path.join(dir, 'claude.cmd'), nodeShim('pkg\\cli.cjs'));
  return resolveCommand(path.join(dir, 'claude'))!;
}

const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));

test('the plan limits and the task names are read from a claude installed by npm', { timeout: 30_000 }, async (t) => {
  const claude = fakeClaude(folder(t));
  let reader: PlanLimitsReader | undefined;
  const limits = await new Promise<{ plan?: string; windows: { pct: number }[] }>((resolve) => {
    reader = new PlanLimitsReader(claude, env, () => true, resolve);
  });
  reader!.close();
  assert.equal(limits.plan, 'max');
  assert.equal(limits.windows[0].pct, 12);

  const task = await new Promise<{ name: string }>((resolve) => {
    const namer = new TaskNamer(claude, env, () => 'say "hi" & %PATH%\nand more', (_id, named) => resolve(named));
    namer.request('w1', { prompts: ['ship it'], tools: [], epoch: 0 });
  });
  assert.equal(task.name, 'Ship It', 'its arguments arrive as they were given');
});
