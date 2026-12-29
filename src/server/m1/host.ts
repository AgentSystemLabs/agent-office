// One short-lived process per ConPTY. Some Windows builds retain pipes and a
// worker thread even after the program exits. Never keep those in the HTTP host.
import { spawn } from '@lydell/node-pty';
import { COLS, ROWS } from '../../shared/m1.js';

const [program, ...args] = process.argv.slice(2);
let exited = false;
const send = (msg: object) => {
  if (process.connected) process.send?.(msg);
};
try {
  const term = spawn(program, args, {
    name: 'xterm-256color',
    cols: COLS,
    rows: ROWS,
    cwd: process.cwd(),
    env: { ...process.env, TERM: 'xterm-256color' },
  });
  let stopping = false;
  function close() {
    if (stopping || exited) return;
    stopping = true;
    setTimeout(() => process.exit(0), 3500).unref();
    term.kill();
  }
  process.once('disconnect', close);
  process.on('SIGTERM', close);
  process.on('SIGINT', close);
  process.on('message', (m) => {
    if (m === false) close();
    else if (typeof m === 'string' && !stopping && !exited) term.write(m);
  });
  term.onData((data) => send({ data }));
  term.onExit(({ exitCode }) => {
    exited = true;
    if (!process.connected) process.exit(0);
    process.send!({ exitCode }, () => process.exit(0));
  });
  send({ ready: true });
} catch (error) {
  if (!process.connected) process.exit(1);
  process.send!({ error: String(error).slice(0, 300) }, () => process.exit(1));
}
