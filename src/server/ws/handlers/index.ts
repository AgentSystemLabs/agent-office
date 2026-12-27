// Every message a browser can send, by type, and the features that keep something per person in
// the room. A new feature adds its handler file and a line here.
import type { ClientMsg } from '../../../shared/protocol.js';
import { accountsHandlers } from './accounts.js';
import { ballHandlers, ballHooks, ballView } from './ball.js';
import { boardsHandlers, boardsView } from './boards.js';
import { cabinetHandlers, cabinetHooks, cabinetView } from './cabinet.js';
import { changesHandlers, changesHooks } from './changes.js';
import { decorHandlers, decorView } from './decor.js';
import { dogHandlers, dogView } from './dog.js';
import { floorHandlers, projectsView, projectView } from './floors.js';
import { githubHandlers, issuesView, pullsView } from './github.js';
import { jukeboxHandlers, jukeboxView } from './jukebox.js';
import { meetingHandlers, meetingView } from './meetings.js';
import { planHandlers, planView } from './plan.js';
import { presenceHandlers } from './presence.js';
import { queueHandlers, queueView } from './queue.js';
import { rooftopHandlers } from './rooftop.js';
import { servicesView, settingsHandlers } from './settings.js';
import { signinsHandlers } from './signins.js';
import { teamHandlers } from './team.js';
import { usageHandlers } from './usage.js';
import { whiteboardHandlers, whiteboardHooks, whiteboardView } from './whiteboard.js';
import { jailView, workerHandlers, workerHooks, workersView } from './workers.js';
import type { FeatureHooks, HandlerMap, RoomViewPieces, ViewPieces } from './types.js';

/** Each domain's handlers put together, in alphabetical order. */
export const handlers: HandlerMap<ClientMsg> = {
  ...accountsHandlers,
  ...ballHandlers,
  ...boardsHandlers,
  ...cabinetHandlers,
  ...changesHandlers,
  ...decorHandlers,
  ...dogHandlers,
  ...floorHandlers,
  ...githubHandlers,
  ...jukeboxHandlers,
  ...meetingHandlers,
  ...planHandlers,
  ...presenceHandlers,
  ...queueHandlers,
  ...rooftopHandlers,
  ...settingsHandlers,
  ...signinsHandlers,
  ...teamHandlers,
  ...usageHandlers,
  ...whiteboardHandlers,
  ...workerHandlers,
};

/**
 * The features that keep something per person in the room, in the order they let go of it when
 * someone leaves the office (see FeatureHooks).
 */
export const features: readonly FeatureHooks[] = [workerHooks, changesHooks, whiteboardHooks, ballHooks, cabinetHooks];

/** The room's own pieces: the same for everyone, whoever's project they're looking at. */
export const roomViews: RoomViewPieces = {
  workers: workersView,
  decor: decorView,
  plan: planView,
  dog: dogView,
  jukebox: jukeboxView,
  cabinet: cabinetView,
  whiteboard: whiteboardView,
  meeting: meetingView,
  ball: ballView,
  jail: jailView,
};

/** What someone picking a project is sent (see office/views.ts): a piece from each feature. */
export const views: ViewPieces = {
  project: projectView,
  projects: projectsView,
  issues: issuesView,
  pulls: pullsView,
  queue: queueView,
  services: servicesView,
  boards: boardsView,
};
