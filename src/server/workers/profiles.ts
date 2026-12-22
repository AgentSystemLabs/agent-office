import { DESK_BY_ID, STATION_AGENT, type StationKind } from '../../shared/layout.js';
import type { WorkerInfo, WorkerKind } from '../../shared/protocol.js';
import { PROFILE_ERROR, PROFILE_FIELDS, jobOf, readWorkerProfile, workerNameKey, type WorkerProfile } from '../../shared/worker-profile.js';
import { safeDisplay } from '../native/history.js';
import type { WorkerContext } from './types.js';
import { NAMES } from '../../shared/worker-names.js';

type Identity = WorkerProfile & { name: string };
const reserved = new Set(Object.values(STATION_AGENT).map(agent => workerNameKey(agent.name)));
const storageError = 'Could not save worker progress. Check disk access.';

export function checkedProfile(value: unknown, editing = false) {
  const patch = readWorkerProfile(value, editing);
  if (typeof patch === 'string') return patch;
  if (Object.values(patch).some(text => safeDisplay(text) !== text)) return PROFILE_ERROR.sensitive;
  return patch;
}

function nameProblem(name: string, workers: WorkerInfo[], station?: StationKind, self?: string) {
  const key = workerNameKey(name);
  if (reserved.has(key) && (!station || key !== workerNameKey(STATION_AGENT[station].name)) ||
      /^[a-f0-9]{12}$/.test(key) || workers.some(w => workerNameKey(w.id) === key)) return PROFILE_ERROR.reserved;
  if (workers.some(w => w.id !== self && workerNameKey(w.name) === key)) return PROFILE_ERROR.duplicate;
}

export function hireProfile(workers: WorkerInfo[], kind: WorkerKind, station: StationKind | undefined, value?: WorkerProfile): Identity | string {
  if (kind !== 'agent' && value !== undefined) return PROFILE_ERROR.shell;
  const fields = value === undefined ? {} : checkedProfile(value);
  if (typeof fields === 'string') return fields;
  if (fields.name) {
    const problem = nameProblem(fields.name, workers, station);
    if (problem) return problem;
    return { ...fields, name: fields.name };
  }
  const used = new Set(workers.map(w => workerNameKey(w.name)));
  const available = (name: string) => !used.has(workerNameKey(name));
  let name = station ? STATION_AGENT[station].name : NAMES.find(available);
  // A legacy office might already have duplicate or non-standard names.
  if (!name || !available(name)) {
    let next = workers.length + 1;
    do { name = 'Worker ' + next++; } while (!available(name));
  }
  return { ...fields, name: kind === 'shell' ? name + ' 🐚' : name };
}

/** Never send any other fields from a saved record through the profile parser. */
export function restoredJob(record: Partial<WorkerInfo>) {
  const fields = checkedProfile(Object.fromEntries(PROFILE_FIELDS
    .filter(k => k !== 'name' && record[k] !== undefined).map(k => [k, record[k]])));
  if (typeof fields === 'string') throw new Error(fields);
  const revision = record.profileRevision;
  if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 0)) throw new Error(PROFILE_ERROR.invalid);
  return { ...jobOf(fields), ...(revision && { profileRevision: revision }) };
}

/** Commit one allowlisted edit before broadcasting. Keep the same Worker and WorkerInfo objects:
 * the in-flight agent, worktree and terminal all hold references to them. */
export function editProfile(ctx: WorkerContext, id: string, patch: WorkerProfile, revision: number): string | undefined {
  const w = ctx.workers.get(id);
  if (!w || ctx.closing) return 'No such worker';
  const info = w.info;
  if (info.kind !== 'agent') return PROFILE_ERROR.shell;
  if (revision !== (info.profileRevision ?? 0)) return PROFILE_ERROR.stale;
  const fields = checkedProfile(patch, true);
  if (typeof fields === 'string') return fields;
  if (!Object.keys(fields).length) return PROFILE_ERROR.invalid;
  if (fields.name && fields.name !== info.name) {
    const problem = nameProblem(fields.name, [...ctx.workers.values()].map(other => other.info),
      DESK_BY_ID.get(info.deskId)?.station, id);
    if (problem) return problem;
  }
  if (PROFILE_FIELDS.every(k => fields[k] === undefined || fields[k] === (info[k] ?? ''))) return;
  const before = { ...info };
  Object.assign(info, fields, { profileRevision: revision + 1 });
  for (const key of ['jobTitle', 'specialties', 'responsibilities'] as const) if (!info[key]) delete info[key];
  if (ctx.persist() === false) {
    for (const key of [...PROFILE_FIELDS, 'profileRevision'] as const) delete info[key];
    Object.assign(info, before);
    return storageError;
  }
  ctx.events.update({ ...info }, true);
}
