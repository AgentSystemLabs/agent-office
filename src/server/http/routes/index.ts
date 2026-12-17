// Every HTTP route the office answers, in the order they're tried: a new route goes where it has to
// come in that order (see http/router.ts). The public ones are tried first, then the sign-in check,
// then the rest; the last one answers every path left with the client bundle, or a 404.
import type { Route } from '../router.js';
import { agentRoutes } from './agents.js';
import { authRoutes } from './auth.js';
import { boardRoutes } from './boards.js';
import { fileRoutes } from './files.js';
import { githubRoutes } from './github.js';
import { pageRoutes } from './pages.js';
import { projectRoutes } from './projects.js';
import { searchRoutes } from './search.js';
import { serviceRoutes } from './services.js';

export const routes: readonly Route[] = [
  // Anyone.
  authRoutes.login,
  authRoutes.loginOptions,
  authRoutes.join,
  authRoutes.claimable,
  authRoutes.claim,
  authRoutes.link,
  authRoutes.logout,
  pageRoutes.health,
  pageRoutes.assets,
  pageRoutes.login,
  pageRoutes.claim,
  pageRoutes.join,
  pageRoutes.favicon,
  // Signed in.
  authRoutes.whoami,
  agentRoutes.models,
  fileRoutes.image,
  fileRoutes.whiteboardFile,
  fileRoutes.termDrop,
  fileRoutes.changedFile,
  fileRoutes.docs,
  searchRoutes.search,
  serviceRoutes.forwards,
  serviceRoutes.start,
  serviceRoutes.stop,
  serviceRoutes.logs,
  githubRoutes.github,
  boardRoutes.boards,
  boardRoutes.boardConfigSave,
  boardRoutes.boardRefresh,
  boardRoutes.boardAssign,
  projectRoutes.projects,
  projectRoutes.projectsSave,
  pageRoutes.office,
  pageRoutes.lite,
  pageRoutes.bundle,
];
