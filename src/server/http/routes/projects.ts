// A floor's GitHub & GitLab projects: the repositories its Issues and Pull Requests boards sync
// with (multi-repo). Kept in the floor's checkout, under .agent-office/git-projects.json.
import { readBody, send } from '../util.js';
import type { Route } from '../router.js';
import { floorParam } from './files.js';
import type { GitProjectConfig } from '../../git-projects/types.js';

export const projectRoutes = {
  projects: {
    method: 'GET',
    path: '/api/git-projects/projects',
    auth: 'session',
    async handle(ctx, { res, url }) {
      const floor = floorParam(ctx, url);
      if (!floor) return send(res, 404, { error: 'No such floor' });
      return send(res, 200, { projects: ctx.integrations.listProjects(floor) });
    },
  },
  projectsSave: {
    method: 'POST',
    path: '/api/git-projects/projects',
    auth: 'session',
    async handle(ctx, { res, url, req }) {
      const floor = floorParam(ctx, url);
      if (!floor) return send(res, 404, { error: 'No such floor' });
      let body: { projects?: unknown };
      try {
        body = JSON.parse(await readBody(req));
      } catch {
        return send(res, 400, { error: 'Send JSON: {"projects": [...]}' });
      }
      const projects = Array.isArray(body?.projects) ? (body.projects as GitProjectConfig[]) : undefined;
      if (!projects) return send(res, 400, { error: 'A list of projects is required' });
      ctx.integrations.saveProjects(floor, projects);
      return send(res, 200, { projects });
    },
  },
} satisfies Record<string, Route>;
