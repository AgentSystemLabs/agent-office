import { spawnSync } from 'node:child_process';

const args = ['--import', 'tsx', '--import=#tests/css', '--test'];
args.push('tests/*.test.ts', ...process.argv.slice(2));
const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
