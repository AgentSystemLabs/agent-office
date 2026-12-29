import { ROOM_SLOTS, type Activity, type Seat } from '../../shared/m1';
import { folderKey, groupRooms } from '../discovery/rooms';
import { newDesk, describe } from './screen';
import type { Desk } from './room';

export type Suite = {
  id: string;
  name: string;
  folder: string;
  base: number;
  desks: Desk[];
  people: (Activity | undefined)[];
};
export function place(members: Activity[], reserved: Set<number>, previous: Map<string, number>) {
  const occupied = new Set(reserved);
  const result = new Map<string, number>();
  for (const m of members) {
    const old = previous.get(m.id);
    if (old === undefined || occupied.has(old)) continue;
    result.set(m.id, old);
    occupied.add(old);
  }
  let next = 0;
  for (const m of members) {
    if (result.has(m.id)) continue;
    while (occupied.has(next)) next++;
    occupied.add(next);
    result.set(m.id, next++);
  }
  return result;
}
export function building() {
  const positions = new Map<string, Map<string, number>>();
  const numbers = new Map<string, string>();
  const displays = new Map<string, Desk>();
  const blank = Array.from({ length: 6 }, (_, i) => {
    const desk = newDesk();
    describe(desk, i);
    return desk;
  });
  return (
    folder: string,
    items: Activity[],
    spaces: [string, number][],
    seats: Seat[],
    local: Desk[],
    held: number,
  ) => {
    const rooms = groupRooms(folder, items);
    const physical: Suite[] = [];
    const seen = new Set<string>();
    for (const [path] of spaces)
      if (!rooms.some((r) => folderKey(r.folder) === folderKey(path))) rooms.push(groupRooms(path, [])[0]);
    for (const project of rooms) {
      const key = folderKey(project.folder);
      const known = spaces.find(([path]) => folderKey(path) === key);
      const base = known?.[1] ?? -1;
      const reserved = new Set<number>();
      if (base >= 0)
        for (const k of Object.keys(seats)) {
          const i = Number(k),
            seat = seats[i];
          if (i >= base && i < base + ROOM_SLOTS && (seat.state !== 'idle' || seat.control !== 'free' || i === held))
            reserved.add(i - base);
        }
      const mapping = place(project.members, reserved, positions.get(key) ?? new Map());
      positions.set(key, mapping);
      const bySlot = new Map(project.members.map((m) => [mapping.get(m.id)!, m]));
      const end = Math.max(...bySlot.keys(), ...reserved, -1);
      const total = Math.max(
        1,
        Math.ceil((end + 1) / 6),
        base >= 0 ? Math.floor((reserved.size + bySlot.size) / 6) + 1 : 1,
      );
      for (let n = 0; n < total; n++) {
        const wing = key + '\n' + n;
        if (!numbers.has(wing)) numbers.set(wing, String(numbers.size + 1).padStart(2, '0'));
        const people = Array.from({ length: 6 }, (_, i) => bySlot.get(n * 6 + i));
        const desks = people.map((member, i) => {
          if (!member) return reserved.has(n * 6 + i) ? local[base + n * 6 + i] : blank[i];
          seen.add(member.id);
          const desk = displays.get(member.id) ?? newDesk();
          describe(desk, i, undefined, member);
          displays.set(member.id, desk);
          return desk;
        });
        physical.push({
          id: numbers.get(wing)!,
          name: project.name + (n ? ' · ' + (n + 1) : ''),
          folder: known?.[0] ?? project.folder,
          base: base < 0 ? -1 : base + n * 6,
          desks,
          people,
        });
      }
    }
    for (const id of displays.keys()) if (!seen.has(id)) displays.delete(id);
    return physical.sort((a, b) => Number(a.id) - Number(b.id));
  };
}
