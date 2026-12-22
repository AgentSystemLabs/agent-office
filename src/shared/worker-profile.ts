/** A worker's editable record. Terminal titles, tasks and provider settings are separate. */
export interface WorkerJob {
  jobTitle?: string;
  specialties?: string;
  responsibilities?: string;
}

export interface WorkerProfile extends WorkerJob {
  /** Optional on hire. An omitted field during an edit keeps the old value. */
  name?: string;
}

export const PROFILE_LIMITS = { name: 32, jobTitle: 48, specialties: 200, responsibilities: 1000 } as const;
export const PROFILE_FIELDS = Object.keys(PROFILE_LIMITS) as (keyof WorkerProfile)[];

/** Keep the spelling on the badge. Compare width, kana composition and spaces consistently
 * on both sides of the wire. Shells have a display suffix, not a second address. */
export function workerNameKey(name: string): string {
  return name.normalize('NFKC').replace(/\s*🐚$/u, '').replace(/[\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu, '')
    .trim().replace(/\s+/gu, ' ').toLowerCase();
}

export const PROFILE_ERROR = {
  invalid: 'Invalid worker profile',
  name: 'Enter a visible worker name of up to 32 characters',
  jobTitle: 'Use up to 48 characters for the job title',
  specialties: 'Use up to 200 characters for specialties',
  responsibilities: 'Use up to 1000 characters for responsibilities',
  control: 'Remove control characters from the worker profile',
  duplicate: 'This worker name is already in use on this floor',
  reserved: 'Choose a name other than a worker ID or a board agent name',
  stale: 'The worker profile has changed. Reopen it to see the new values.',
  sensitive: 'Remove sensitive information from the worker profile',
  forbidden: 'Only the hiring account or an administrator can edit this worker',
  shell: 'Only AI workers have profiles',
} as const;

/** Validate a patch without truncation. Empty job fields clear the old values. */
export function readWorkerProfile(value: unknown, editing = false): WorkerProfile | string {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !Object.hasOwn(PROFILE_LIMITS, key))) return PROFILE_ERROR.invalid;
  const fields: WorkerProfile = {};
  for (const key of PROFILE_FIELDS) {
    if (!Object.hasOwn(value, key)) continue;
    const raw = (value as WorkerProfile)[key];
    if (typeof raw !== 'string') return PROFILE_ERROR.invalid;
    const text = key === 'responsibilities' ? raw.replace(/\r\n?/g, '\n') : raw;
    const line = key === 'responsibilities' ? text.replace(/[\n\t]/g, '') : text;
    if (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(line)) return PROFILE_ERROR.control;
    const clean = text.trim();
    if (Array.from(clean).length > PROFILE_LIMITS[key]) return PROFILE_ERROR[key];
    if (key === 'name') {
      if (!clean && !editing) continue;
      if (!/[\p{L}\p{N}\p{S}]/u.test(workerNameKey(clean)) || clean.endsWith('🐚')) return PROFILE_ERROR.name;
    }
    if (clean || editing) fields[key] = clean;
  }
  return fields;
}

export function jobOf(w: WorkerJob): WorkerJob {
  return {
    ...(w.jobTitle && { jobTitle: w.jobTitle }),
    ...(w.specialties && { specialties: w.specialties }),
    ...(w.responsibilities && { responsibilities: w.responsibilities }),
  };
}

export const workerLabel = (w: WorkerJob & { name: string }) => w.jobTitle ? w.name + ' · ' + w.jobTitle : w.name;
