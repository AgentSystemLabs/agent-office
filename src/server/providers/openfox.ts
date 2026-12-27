// OpenFox workers: the office runs the OpenFox agent entry (`agent.js`), which drives an OpenFox
// session over its HTTP API and reports through Claude Code's hook route. It names its tasks.
import { claudeBlocked } from './claude.js';
import type { ProviderAdapter } from './types.js';

export const openfox: ProviderAdapter = {
  id: 'openfox',
  launch({ args, prompt, resumeSessionId }) {
    // Do not force a mode here: the OpenFox server decides the session agent, and a project may
    // default to the read-only planner. Forcing `builder` would silently grant write tools to
    // workers that should stay read-only.
    if (resumeSessionId) args.push('--resume', resumeSessionId);
    if (prompt) args.push('--', prompt);
    return { args };
  },
  hooksAs: 'claude',
  screen: { blocked: claudeBlocked },
  usage: { transcript: true },
  namesTasks: true,
};
