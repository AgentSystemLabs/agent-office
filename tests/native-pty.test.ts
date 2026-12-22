import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

test('a local terminal releases its relay and input pipe after a normal exit without a forced process exit', () => {
  const env: Record<string, string> = {};
  for (const key of ['PATH','PATHEXT','SystemRoot','ComSpec','TEMP','TMP','HOME','USERPROFILE','LOCALAPPDATA']) {
    if (process.env[key]) env[key] = process.env[key]!;
  }
  const smoke = `
    // Do not pass --input-type=module to the native package's CommonJS relay.
    const { spawn } = require('./src/server/local-pty.ts');
    const terminal = spawn(process.execPath, ['-e', "process.stdout.write('OFFICE_PTY_OK')"], {
      name:'xterm-256color', cols:80, rows:24, cwd: process.cwd(), env:process.env
    });
    let text = '';
    terminal.onData(chunk => text += chunk);
    terminal.onExit(e => {
      if (e.exitCode !== 0 || !text.includes('OFFICE_PTY_OK')) process.exitCode = 2;
      else console.log('CLOSED');
    });
  `;
  const result = spawnSync(process.execPath, ['--import','tsx','-e',smoke], {
    cwd: path.resolve(import.meta.dirname, '..'), timeout: 15000, encoding:'utf8', windowsHide:true, env,
  });
  assert.ifError(result.error);
  assert.equal(result.status,0);
  assert.match(result.stdout,/CLOSED/);
});
