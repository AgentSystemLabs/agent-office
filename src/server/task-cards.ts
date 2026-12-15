import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TASK_CARD_LIMITS as limits, type TaskCard, type TaskCardAction, type TaskCardEntry, type TaskCardOwner, type TaskCardStatus, type TaskCardSummary } from '../shared/protocol/task-cards.js';

const transitions: Record<TaskCardStatus, readonly TaskCardAction[]> = {
  active: ['note', 'handoff', 'block', 'finish'],
  blocked: ['note', 'handoff', 'resume'],
  done: ['resume'],
};

const after: Partial<Record<TaskCardAction, TaskCardStatus>> = {
  handoff: 'active', block: 'blocked', finish: 'done', resume: 'active',
};

type Change = { action: TaskCardAction; note: string; evidence?: string; owner?: TaskCardOwner };

export class TaskCards {
  private file: string;

  constructor(dataDir: string) {
    this.file = join(dataDir, 'task-cards.json');
  }

  list(): TaskCardSummary[] {
    return Object.values(this.read()).map(({ id, title, parentId, owner, status, revision, updatedAt }) =>
      ({ id, title, parentId, owner, status, revision, updatedAt })).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string): TaskCard | undefined {
    const cards = this.read();
    return Object.hasOwn(cards, id) ? cards[id] : undefined;
  }

  create(title: string, brief: string, owner: TaskCardOwner, by: string, parentId?: string, skills?: string): TaskCard {
    if (!title || !brief || title.length > limits.title || brief.length > limits.brief || (skills?.length ?? 0) > limits.skills) {
      throw new Error('Enter a title and describe what should be delivered.');
    }
    const cards = this.read();
    if (parentId && (!Object.hasOwn(cards, parentId) || cards[parentId].status === 'done')) {
      throw new Error('Choose an unfinished parent task on this floor.');
    }
    const updatedAt = Date.now();
    const card: TaskCard = {
      id: randomUUID(), title, brief, parentId, skills: skills || undefined, owner, status: 'active', revision: 1, updatedAt,
      history: [{ at: updatedAt, by, action: 'created', note: '', to: owner }],
    };
    this.write({ ...cards, [card.id]: card });
    return card;
  }

  change(id: string, revision: number, change: Change, by: string): TaskCard {
    const cards = this.read();
    const card = Object.hasOwn(cards, id) ? cards[id] : undefined;
    if (!card) throw new Error('This task card is no longer available.');
    if (card.revision !== revision) throw new Error('The task card changed. Review its latest activity and try again.');
    const { action, note, evidence, owner } = change;
    if (!transitions[card.status].includes(action)) throw new Error('This action is unavailable for the current task status.');
    if (!note || note.length > limits.note || (evidence?.length ?? 0) > limits.evidence) {
      throw new Error('Enter a note for the activity.');
    }
    if (action === 'handoff' && (!owner || owner.id === card.owner.id)) {
      throw new Error('Choose a different worker on this floor.');
    }
    const updatedAt = Date.now();
    if (action === 'finish' && Object.values(cards).some((child) => child.parentId === id && child.status !== 'done')) {
      throw new Error('Complete the subtasks before completing their parent.');
    }
    if (action === 'resume' && card.parentId && cards[card.parentId]?.status === 'done') {
      throw new Error('Reopen the parent task before reopening this subtask.');
    }
    const to = action === 'handoff' ? owner : undefined;
    const entry: TaskCardEntry = { at: updatedAt, by, action, note, evidence, to };
    const next = {
      ...card, owner: to ?? card.owner, status: after[action] ?? card.status,
      revision: revision + 1, updatedAt, history: [...card.history, entry],
    };
    cards[id] = next;
    this.write(cards);
    return next;
  }

  private read(): Record<string, TaskCard> {
    try {
      return JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, TaskCard>;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw new Error('The task cards could not be read.', { cause: err });
    }
  }

  private write(cards: Record<string, TaskCard>) {
    const pending = this.file + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(pending, JSON.stringify(cards, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      renameSync(pending, this.file);
    } catch (err) {
      throw new Error('The task card could not be saved.', { cause: err });
    } finally {
      rmSync(pending, { force: true });
    }
  }
}
