// The office's projects: picking which one's boards you look at, and adding and taking projects off.
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FloorClientMsg } from '../../../shared/protocol.js';
import type { Ctx } from '../../office/context.js';
import { str } from '../../office/input.js';
import type { HandlerMap, ViewPieces } from './types.js';

export const projectView: ViewPieces['project'] = (_ctx, floor) => floor?.project ?? null;
export const projectsView: ViewPieces['projects'] = (ctx) => ctx.floorInfos();

export const floorHandlers = {
  'project.select'(ctx, c, msg) {
    const floor = ctx.floors.get(str(msg.project, 64));
    if (!floor) ctx.warn(c, ctx.building.pending().some((d) => d.id === msg.project) ? "That project is still being cloned — it'll be ready in a moment" : 'No such project');
    else ctx.goToFloor(c, floor);
  },
  'floor.repos'(ctx, c, msg) {
    void ctx.building.repos(msg.refresh === true).then(
      (repos) => ctx.sendTo(c, { t: 'floor.repos', repos }),
      (err: Error) => ctx.sendTo(c, { t: 'floor.repos', repos: [], error: `Couldn't list your repositories with gh: ${err.message}` }),
    );
  },
  'floor.add'(ctx, c, msg) {
    const who = c.peer.name;
    const repo = str(msg.repo, 400);
    const isDir = repo.startsWith('/') || repo.startsWith('~') || existsSync(path.resolve(repo));
    if (isDir) {
      const dirPath = path.resolve(repo.startsWith('~') ? path.join(os.homedir(), repo.slice(1)) : repo);
      if (existsSync(dirPath)) {
        const name = path.basename(dirPath);
        const res = ctx.building.addExisting(dirPath, name, who);
        ctx.floorsChanged();
        if (typeof res === 'string') return ctx.sendTo(c, { t: 'floor.added', repo, error: res });
        const floor = ctx.openFloor(res);
        if (!floor) return ctx.sendTo(c, { t: 'floor.added', repo, error: `Added ${name}, but couldn't open its project` });
        console.log(`  ${who} added a project for ${name} (${dirPath})`);
        ctx.toastAll(`🛗 New project: ${name}, added by ${who}`);
        return ctx.sendTo(c, { t: 'floor.added', repo, floor: floor.id });
      }
    }
    void ctx.building
      .add(
        repo,
        who,
        (def) => {
          ctx.floorsChanged();
          ctx.toastAll(`🛗 ${who} is adding a project for ${def.repo ?? def.name}…`);
        },
        c.accountId,
      )
      .then((r) => {
        ctx.floorsChanged();
        if (typeof r === 'string') return ctx.sendTo(c, { t: 'floor.added', repo, error: r });
        const floor = ctx.openFloor(r);
        if (!floor) return ctx.sendTo(c, { t: 'floor.added', repo, error: `Cloned ${r.repo}, but couldn't open its project — see the office's log` });
        console.log(`  ${who} added a project for ${r.repo} (${r.dir})`);
        ctx.toastAll(`🛗 New project: ${r.name}, added by ${who}`);
        ctx.sendTo(c, { t: 'floor.added', repo, floor: floor.id });
      });
  },
  'floor.cancel'(ctx, c, msg) {
    const who = c.peer.name;
    const admin = ctx.meOf(c.accountId).admin;
    const id = str(msg.floor, 64);
    const def = ctx.building.pending().find((d) => d.id === id);
    const err = ctx.building.cancel(id, `${who} stopped the clone`, (owner) => admin || (!!owner && owner === c.accountId));
    if (err) ctx.warn(c, err);
    else ctx.toastAll(`🛗 ${who} stopped cloning ${def?.repo ?? def?.name ?? 'a floor'}`);
  },
  'floor.remove'(ctx, c, msg) {
    const who = c.peer.name;
    // Everyone's workers on it stop: admins do it.
    if (!ctx.meOf(c.accountId).admin) return ctx.warn(c, 'Only admins can take a project off the office');
    const id = str(msg.floor, 64);
    const r = ctx.building.remove(id, who);
    if (typeof r === 'string') return ctx.warn(c, r);
    console.log(`  ${who} took the ${r.name} project off the office (${r.dir} stays where it is)`);
    const floor = ctx.floors.get(id);
    if (floor) ctx.closeFloor(floor, who);
    else ctx.floorsChanged();
  },
  'floor.projectsDir'(ctx, c, msg) {
    const who = c.peer.name;
    // It's a folder on the office's machine that `gh` writes into: admins pick it.
    const err = ctx.meOf(c.accountId).admin ? ctx.building.setProjectsDir(str(msg.dir, 1024), who) : 'Only admins can move the workspace folder';
    ctx.warn(c, err);
    if (err) return;
    const state = ctx.building.projectsDirState();
    ctx.broadcast({ t: 'projectsDir', state });
    ctx.toastAll(state.custom ? `📁 ${who} moved the workspace folder to ${state.dir}` : `📁 ${who} put the workspace folder back to ${state.dir}`);
  },
  'floor.maxFloors'(ctx, c, msg) {
    const who = c.peer.name;
    if (!ctx.meOf(c.accountId).admin) return ctx.warn(c, 'Only admins can change the max projects limit');
    const n = Math.max(1, Math.min(2000, Math.floor(Number(msg.max) || 500)));
    ctx.building.setMaxFloors(n, who);
    const state = ctx.building.projectsDirState();
    ctx.broadcast({ t: 'projectsDir', state });
    ctx.toastAll(`🏢 ${who} set the max projects limit to ${n}`);
  },
} satisfies HandlerMap<FloorClientMsg>;
