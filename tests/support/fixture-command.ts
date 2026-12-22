import { after } from 'node:test';
import { rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

let windowsRunner: string | undefined;
const fixtureRoots: string[] = [];

after(async () => {
  await Promise.all(fixtureRoots.map((root) => rm(root, { recursive: true, force: true, maxRetries: 8 })));
});

/** Windows still holds each fixture cwd until that test's worker shutdown completes. */
export function removeFixtureAfterSuite(root: string): void {
  fixtureRoots.push(root);
}

function fixtureRunner(): string {
  if (windowsRunner) return windowsRunner;
  const dir = mkdtempSync(path.join(tmpdir(), 'office-fixture-runner-'));
  const source = path.join(dir, 'runner.cs');
  const exe = path.join(dir, 'runner.exe');
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(source, [
    'using System;',
    'using System.Diagnostics;',
    'using System.IO;',
    'using System.Text;',
    'class FixtureRunner {',
    '  static string Quote(string value) {',
    "    var output = new StringBuilder().Append('\"');",
    "    int backslashes = 0;",
    "    foreach (char part in value) {",
    "      if (part == '\\\\') { backslashes++; continue; }",
    "      output.Append('\\\\', part == '\"' ? backslashes * 2 + 1 : backslashes);",
    "      output.Append(part);",
    "      backslashes = 0;",
    "    }",
    "    return output.Append('\\\\', backslashes * 2).Append('\"').ToString();",
    '  }',
    '  public static int Main(string[] args) {',
    '    string script = Path.ChangeExtension(Process.GetCurrentProcess().MainModule.FileName, ".cjs");',
    '    var start = new ProcessStartInfo(' + JSON.stringify(process.execPath) + ', Quote(script) + " " + String.Join(" ", Array.ConvertAll(args, Quote)));',
    '    start.UseShellExecute = false;',
    '    using (var child = Process.Start(start)) { child.WaitForExit(); return child.ExitCode; }',
    '  }',
    '}',
  ].join('\n'));
  const csc = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  execFileSync(csc, ['/nologo', '/codepage:65001', '/out:' + exe, source], { windowsHide: true });
  return windowsRunner = exe;
}

/** Native executable on Windows, executable Node script on Unix. No real provider is invoked. */
export function fixtureCommand(file: string, script: string): string {
  const body = script.replace(/^#![^\n]*\n/, '');
  if (process.platform !== 'win32') {
    writeFileSync(file, '#!/usr/bin/env node\n' + body, { mode: 0o700 });
    return file;
  }
  const exe = file + '.exe';
  const monitor = [
    'const fixtureLauncherPid = process.ppid;',
    'setInterval(() => {',
    '  try { process.kill(fixtureLauncherPid, 0); }',
    '  catch { process.exit(0); }',
    '}, 100).unref();',
  ].join('\n');
  copyFileSync(fixtureRunner(), exe);
  writeFileSync(file + '.cjs', monitor + '\n' + body);
  return exe;
}
