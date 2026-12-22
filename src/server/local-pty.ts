import { spawn as openTerminal } from '@lydell/node-pty';
export type { IPty } from '@lydell/node-pty';

// @lydell/node-pty 1.2.0-beta.15 on Windows drains stdout on a natural exit but leaves
// its output relay and input pipe alive. It has no public dispose() for an exited PTY.
// Confine this compatibility shim to the two resources owned by that specific terminal.
// Do not issue kill() after exit: the OS can reuse a process ID.
type WindowsResources = {
  _agent?: {
    _conoutSocketWorker?: { dispose?: () => void };
    inSocket?: { destroy?: () => void };
  };
};

export const spawn: typeof openTerminal = (file, args, options) => {
  const proc = openTerminal(file, args, options);
  if (process.platform === 'win32') {
    proc.onExit(() => {
      const agent = (proc as WindowsResources)._agent;
      try { agent?._conoutSocketWorker?.dispose?.(); } catch { /* already disposed */ }
      try { agent?.inSocket?.destroy?.(); } catch { /* already closed */ }
    });
  }
  return proc;
};
