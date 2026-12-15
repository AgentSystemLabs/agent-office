// Shared task ownership and evidence, scoped to the floor of the browser's connection.
export const TASK_CARD_LIMITS = { title: 120, brief: 1800, note: 1200, evidence: 500, skills: 300 } as const;

export interface TaskCardOwner { id: string; name: string }
export type TaskCardStatus = 'active' | 'blocked' | 'done';
export type TaskCardAction = 'note' | 'handoff' | 'block' | 'finish' | 'resume';

export interface TaskCardSummary {
  id: string;
  title: string;
  parentId?: string;
  owner: TaskCardOwner;
  status: TaskCardStatus;
  revision: number;
  updatedAt: number;
}

export interface TaskCardEntry {
  at: number;
  by: string;
  action: TaskCardAction | 'created';
  note: string;
  evidence?: string;
  to?: TaskCardOwner;
}

export interface TaskCard extends TaskCardSummary {
  brief: string;
  skills?: string;
  history: TaskCardEntry[];
}

export type TaskCardsClientMsg =
  | { t: 'taskCards.list' }
  | { t: 'taskCards.open'; id: string }
  | { t: 'taskCards.create'; floor: string; title: string; brief: string; workerId: string; parentId?: string; skills?: string }
  | { t: 'taskCards.change'; floor: string; id: string; revision: number; action: TaskCardAction; workerId?: string; note: string; evidence?: string };

export type TaskCardsServerMsg =
  | { t: 'taskCards.list'; floor: string; cards: TaskCardSummary[] }
  | { t: 'taskCards.open'; floor: string; card: TaskCard; saved?: boolean }
  | { t: 'taskCards.error'; floor: string; text: string };
