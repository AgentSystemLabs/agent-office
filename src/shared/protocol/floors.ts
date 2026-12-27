// The building: the one room, and the projects whose workers it holds.

import type { CabinetView } from '../cabinet.js';
import type { Decoration } from '../decor.js';
import type { DogState } from '../dog.js';
import type { FloorPlan } from '../floorplan.js';
import type { BallState } from '../hoop.js';
import type { JukeboxState } from '../jukebox.js';
import type { WhiteboardView } from '../whiteboard.js';
import type { AgentProvider } from './agents.js';
import type { CustomBoardState } from './boards.js';
import type { GhIssue, GhPull, GhState } from './github.js';
import type { MeetingState } from './meetings.js';
import type { PeerInfo } from './presence.js';
import type { QueueState } from './queue.js';
import type { ServicesState } from './settings.js';
import type { JailState, WorkerInfo } from './workers.js';

export interface ProjectInfo {
  name: string;
  /** Optional external identifier (e.g. from an external harness plugin). */
  externalId?: string;
  url?: string;
  dir: string;
  branch?: string;
  remote?: string;
  agentCmd: string;
  defaultProvider: AgentProvider;
  /** Providers this project can hire: the office's built-ins, plus any a plugin has registered. */
  agentProviders: AgentProvider[];
}

/**
 * One project of the office: its checkout, and what its people are up to. Every project shares the
 * one room: its workers are at the room's seats, and its boards are what the project picker shows.
 */
export interface FloorInfo {
  id: string;
  /** The repository's name, or the folder's when it isn't on GitHub. */
  name: string;
  /** owner/name on GitHub. */
  repo?: string;
  /** Its checkout on the office's machine. */
  dir: string;
  /** The branch that checkout is on ('HEAD' when detached); none when it isn't a git checkout. */
  branch?: string;
  /** Being cloned: in the project picker, but nobody can pick it yet. */
  cloning?: boolean;
  /** How the clone is getting on, once git says. */
  clone?: CloneProgress;
  /** The project the office was started in (`agent-office <dir>`): the office keeps its own data in its checkout. */
  local?: boolean;
  addedBy: string;
  addedAt: number;
  externalId?: string;
  url?: string;
  /**
   * For the project picker: who's working on it and what they're up to. `workers` counts the ones
   * hired onto desks, bean bags and the meeting room's table, not the board agents at their kiosks.
   */
  workers: number;
  busy: number;
  /** Workers waiting on someone: a question, a permission, or a finished turn nobody looked at. */
  waiting: number;
}

/** How far a new project's clone has got, from git's progress. */
export interface CloneProgress {
  /** What it's doing, in words: "Downloading", "Checking out files"… */
  step: string;
  /** How far through that step, 0–100, when git says. */
  percent?: number;
  /** How much has come down and how fast, like "231.4 MiB · 1.5 MiB/s". */
  detail?: string;
}

/** Where the office's "add a project" clones to: <dir>/<owner>/<repo> on the office's machine. */
export interface ProjectsDirState {
  /** For showing people: under the home folder it's ~/…. */
  dir: string;
  /** Set from ⚙️ Settings or --projects, rather than the office's default. */
  custom: boolean;
  by?: string;
  at?: number;
  /** Configured max projects limit (default: 500). */
  maxFloors?: number;
}

/** A repository the office's `gh` login can clone, for "add a project". */
export interface RepoChoice {
  /** owner/name */
  name: string;
  description?: string;
  private: boolean;
  /** ISO time of the last push. */
  pushedAt?: string;
}

/**
 * Everything that belongs to the room itself, whoever's project you're looking at: there is one
 * room, and every project's workers sit in it together. `FloorView` carries it too.
 */
export interface RoomView {
  /** The room's workers: every project's, all of them, at the room's seats. */
  workers: WorkerInfo[];
  /** The pictures on the room's walls. */
  decor: Decoration[];
  /** The signs over the room's desks, and how far its back office is built out. */
  plan: FloorPlan;
  /** The room's dog; null in an office with no projects yet. */
  dog: DogState | null;
  /** What the lounge jukebox is playing. */
  jukebox: JukeboxState;
  /** Who's at the arcade cabinet, what's on its screen, and the office's high scores. */
  cabinet: CabinetView;
  /** What's drawn on the room's whiteboard, and who's drawing. */
  whiteboard: WhiteboardView;
  /** The meeting room: who's meeting about what, and the meetings before. */
  meeting: MeetingState;
  /** The basketball by the hoop: who has it, or how it was last thrown. */
  ball: BallState;
  /** Workers sent home and locked up in the dungeon, on a map that has one. */
  jail: JailState;
}

/** Everything the room shows for the project you have picked: its boards, queue and services, and the room itself. */
export interface FloorView extends RoomView {
  /** The project you have picked; null while the office has none. */
  floor: string | null;
  project: ProjectInfo | null;
  issues: GhState<GhIssue>;
  pulls: GhState<GhPull>;
  queue: QueueState;
  services: ServicesState;
  /** Custom boards provided by plugins (e.g. Jira, task boards). */
  boards?: Record<string, CustomBoardState>;
  /** The projects you can pick, and how each is getting on. */
  projects: FloorInfo[];
}

export type FloorClientMsg =
  /** Pick the project whose boards you look at; the server answers with `project.view`. */
  | { t: 'project.select'; project: string }
  /** The repositories that could become a project; answered with `floor.repos`. */
  | { t: 'floor.repos'; refresh?: boolean }
  /** Clone a repository and make it a new project; answered with `floor.added` once it's there. */
  | { t: 'floor.add'; repo: string }
  /** Stop a project's clone before it's there (admins, or whoever added it); the one who added it hears `floor.added` with why. */
  | { t: 'floor.cancel'; floor: string }
  /** Take a project off the office (admins only). Its checkout stays on disk; its workers stop. */
  | { t: 'floor.remove'; floor: string }
  /** Where new projects are cloned from now on (admins only); '' goes back to the default. */
  | { t: 'floor.projectsDir'; dir: string }
  /** Configure max projects limit (admins only). */
  | { t: 'floor.maxFloors'; max: number };

export type PlanClientMsg =
  /** Hang a sign over a desk in the room (a SIGN_COLORS color), or take it down with no text. */
  | { t: 'desk.label'; deskId: string; text: string; color?: string }
  /** Knock the back office out another row, with two more desks; or wall its last row back up. */
  | { t: 'floor.expand' }
  | { t: 'floor.shrink' };

export type FloorServerMsg =
  /** You were let in (welcome), or you picked another project: its boards and checkout, replacing the last one's. */
  | ({ t: 'project.view'; peers: PeerInfo[] } & FloorView)
  | { t: 'floors'; floors: FloorInfo[] }
  /** Sent to whoever asked. */
  | { t: 'floor.repos'; repos: RepoChoice[]; error?: string }
  /** Sent to whoever asked for the project, once it's cloned (or couldn't be). */
  | { t: 'floor.added'; repo: string; floor?: string; error?: string }
  /** The projects folder moved (see floor.projectsDir). */
  | { t: 'projectsDir'; state: ProjectsDirState }
  /** The room's signs changed, or its back office was built out or walled up. */
  | { t: 'plan'; plan: FloorPlan };
