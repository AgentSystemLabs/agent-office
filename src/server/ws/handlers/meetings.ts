// The meeting room: calling a meeting, stopping it, and clearing the table.
import { isAgentEffort, isKnownProvider, type MeetingClientMsg, type MeetingRequest } from '../../../shared/protocol.js';
import { OPEN_CODE_MODEL_MAX } from '../../../shared/providers.js';
import { str } from '../../office/input.js';
import type { HandlerMap, RoomViewPieces } from './types.js';

export const meetingView: RoomViewPieces['meeting'] = (ctx) => ctx.room.meetings.state();

export const meetingHandlers = {
  'meeting.start'(ctx, c, msg) {
    const who = c.peer.name;
    // The meeting runs in whichever project the caller is looking at: its checkout and worktrees.
    const floor = ctx.floorOf(c);
    if (!floor) return ctx.warn(c, 'Pick a project first');
    if (msg.provider !== undefined && (!isKnownProvider(msg.provider) || !floor.project.agentProviders.includes(msg.provider))) {
      ctx.warn(c, 'Unknown agent provider');
      return;
    }
    const count = (v: unknown) => (Number.isInteger(v) && (v as number) > 0 ? (v as number) : undefined);
    const request: MeetingRequest = {
      pattern: msg.pattern,
      prompt: str(msg.prompt, 20000),
      title: str(msg.title, 200) || undefined,
      output: str(msg.output, 300) || undefined,
      roles: Array.isArray(msg.roles) ? msg.roles.slice(0, 8).map((r) => str(r, 80)) : [],
      parts: Array.isArray(msg.parts) ? msg.parts.slice(0, 200).map((p) => str(p, 500)) : undefined,
      pr: count(msg.pr),
      issue: count(msg.issue),
      rounds: count(msg.rounds),
      provider: msg.provider,
      model: msg.model === undefined ? undefined : str(msg.model, OPEN_CODE_MODEL_MAX + 1),
      effort: isAgentEffort(msg.effort) ? msg.effort : undefined,
    };
    const deps = {
      dir: floor.dir,
      workers: floor.meetingWorkers,
      trees: floor.meetingTrees,
      postReview: (pr: number, file: string, owner?: string) => {
        const as = owner ? ctx.signins.ghAs(owner) : undefined;
        return typeof as === 'string' ? Promise.reject(new Error(as)) : floor.github.review(pr, file, as);
      },
    };
    ctx.withSignIn(c, ctx.claudeFor(request.provider ?? floor.workers.officeDefault.provider), () => ctx.withFreshBase(c, floor, () => ctx.warn(c, ctx.room.meetings.start(request, who, c.accountId, deps))));
  },
  'meeting.stop'(ctx, c) {
    const who = c.peer.name;
    ctx.warn(c, ctx.room.meetings.stop(who));
  },
  'meeting.clear'(ctx, c) {
    const who = c.peer.name;
    ctx.warn(c, ctx.room.meetings.clear(who));
  },
} satisfies HandlerMap<MeetingClientMsg>;
