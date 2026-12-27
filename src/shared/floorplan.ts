// A floor's own layout on top of the office everyone shares: the signs hung over its desks, and how
// far its back office is built out (see WING in layout.ts). Saved by server/floorplan.ts.

import { DESK_SIZE, DESKS, WING, WING_DESKS, wingLevel, type DeskDef } from './layout.js';

/**
 * A sign hanging from the ceiling over a desk, naming what it's for ("Operations", "Code cleanup").
 * Desks stand back to back in pairs and a pair shares one sign, so both desks of a pair carry the
 * same one (see signKey).
 */
export interface DeskLabel {
  text: string;
  /** One of SIGN_COLORS. */
  color: string;
  /** Who hung it; empty when it's the one the desk came with. */
  by: string;
  at: number;
}

export interface FloorPlan {
  /** How many rows the back office is built out (0 is just the room), up to WING.rows. */
  wing: number;
  /** Signs by desk id: the two desks of a pair share the same one. */
  labels: Record<string, DeskLabel>;
}

export const EMPTY_PLAN: FloorPlan = { wing: 0, labels: {} };

/** The longest a sign's text may be, in characters. */
export const MAX_LABEL = 32;

/** What a sign can be painted: its board, and the ink its letters are in. */
export const SIGN_COLORS = [
  { color: '#2b2d42', ink: '#fffaf3', name: 'Navy' },
  { color: '#ef476f', ink: '#fffaf3', name: 'Pink' },
  { color: '#f78c6b', ink: '#2b2d42', name: 'Orange' },
  { color: '#ffd166', ink: '#2b2d42', name: 'Yellow' },
  { color: '#06d6a0', ink: '#2b2d42', name: 'Green' },
  { color: '#118ab2', ink: '#fffaf3', name: 'Blue' },
  { color: '#9b5de5', ink: '#fffaf3', name: 'Purple' },
] as const;

/** A few to start from, in the label window. */
export const LABEL_IDEAS = ['Operations', 'Code cleanup', 'Frontend', 'Backend', 'Bug fixes', 'Docs', 'Infra', 'Research'];

/** The signs pairs start out with, in turn: Front, Back, Lib, Other. */
export const DEFAULT_LABELS = [
  { text: 'Front', color: '#118ab2' },
  { text: 'Back', color: '#9b5de5' },
  { text: 'Lib', color: '#06d6a0' },
  { text: 'Other', color: '#f78c6b' },
] as const;

/** Desks that can have a sign: the room's and the back office's, not the bean bags, kiosks or meeting chairs. */
const ALL_DESKS: DeskDef[] = [...DESKS, ...WING_DESKS];
const LABELABLE = new Set(ALL_DESKS.map((d) => d.id));

/** Desks standing back to back with another, across a pair. */
function mateOf(desk: DeskDef): DeskDef | undefined {
  return ALL_DESKS.find(
    (e) => e !== desk && Math.abs(e.x - desk.x) < 0.01 && Math.abs(Math.abs(e.z - desk.z) - DESK_SIZE.depth) < 0.01 && Math.abs(Math.cos(e.rotY) + Math.cos(desk.rotY)) < 0.01,
  );
}

/** The desks that share each sign: one sign per pair, keyed by the first desk of the pair. */
const PAIRS = new Map<string, string[]>();
/** The pair key each desk belongs to. */
const PAIR_OF = new Map<string, string>();
for (const d of ALL_DESKS) {
  const mate = mateOf(d);
  const key = mate && ALL_DESKS.indexOf(mate) < ALL_DESKS.indexOf(d) ? mate.id : d.id;
  const ids = PAIRS.get(key) ?? [];
  if (!ids.includes(d.id)) ids.push(d.id);
  PAIRS.set(key, ids);
  PAIR_OF.set(d.id, key);
}

/** One sign per back-to-back pair: the desks under it, keyed by the first of them. */
export const SIGN_PAIRS: ReadonlyMap<string, readonly string[]> = PAIRS;

/** The desk key a sign is stored under: the first desk of its back-to-back pair (or itself). */
export function signKey(deskId: string): string {
  return PAIR_OF.get(deskId) ?? deskId;
}

/** The sign a pair starts out with: DEFAULT_LABELS in turn over the pairs, Front, Back, Lib, Other. */
export function defaultLabel(deskId: string): { text: string; color: string } {
  const order = [...SIGN_PAIRS.keys()].indexOf(signKey(deskId));
  return DEFAULT_LABELS[(order < 0 ? 0 : order) % DEFAULT_LABELS.length];
}

export function canLabel(deskId: string): boolean {
  return LABELABLE.has(deskId);
}

/** A sign's text as it's hung: one line, no control characters, at most MAX_LABEL characters. */
export function cleanLabel(text: unknown): string {
  if (typeof text !== 'string') return '';
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  return [...flat].slice(0, MAX_LABEL).join('').trim();
}

/** The paint a sign asked for, or the first one when it's none of SIGN_COLORS. */
export function signColor(color: unknown): string {
  return SIGN_COLORS.find((c) => c.color === color)?.color ?? SIGN_COLORS[0].color;
}

/** The ink for letters on a board painted `color`. */
export function signInk(color: string): string {
  return SIGN_COLORS.find((c) => c.color === color)?.ink ?? SIGN_COLORS[0].ink;
}

/** A plan read back from disk (or anywhere else it can't be trusted): what's valid of it. */
export function cleanPlan(raw: unknown): FloorPlan {
  const r = raw && typeof raw === 'object' ? (raw as Partial<Record<keyof FloorPlan, unknown>>) : {};
  const stored = r.labels && typeof r.labels === 'object' ? (r.labels as Record<string, unknown>) : {};
  const labels: Record<string, DeskLabel> = {};
  for (const [key, ids] of SIGN_PAIRS) {
    const entry = (id: string): Partial<Record<keyof DeskLabel, unknown>> | undefined => {
      const l = stored[id];
      return l && typeof l === 'object' ? (l as Partial<Record<keyof DeskLabel, unknown>>) : undefined;
    };
    // One sign per pair: the key desk's entry wins, else the mate's (a sign hung before the pair
    // shared one), else the one the pair starts out with.
    const s = entry(key) ?? ids.map(entry).find(Boolean);
    let label: DeskLabel;
    if (s && typeof s.text === 'string') {
      // An entry with no text is a sign that was taken down: it stays down.
      label = { text: cleanLabel(s.text), color: signColor(s.color), by: typeof s.by === 'string' ? s.by : '?', at: typeof s.at === 'number' ? s.at : 0 };
    } else {
      const d = defaultLabel(key);
      label = { text: d.text, color: d.color, by: '', at: 0 };
    }
    for (const id of ids) labels[id] = label;
  }
  return { wing: wingLevel(r.wing), labels };
}

/** The desks a row of the back office brings: `row` from 1. */
export function rowDesks(row: number) {
  return WING_DESKS.filter((d) => d.wing === row);
}

/** How many more rows the back office can take. */
export function roomToGrow(plan: FloorPlan): number {
  return WING.rows - plan.wing;
}
