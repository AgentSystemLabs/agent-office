import type { Activity } from '../../shared/m1';

export type ProjectRoom = { folder: string; name: string; members: Activity[]; local: boolean };

export function folderKey(folder: string) {
  const path = folder.replaceAll('\\', '/').replace(/^\/\/\?\/UNC\//i, '//').replace(/^\/\/\?\//, '');
  const key = path.length > 1 ? path.replace(/\/+$/, '') : path;
  return /^(?:[a-z]:|\/\/)/i.test(key) ? key.toLowerCase() : key;
}

export function groupRooms(localFolder: string, items: Activity[]): ProjectRoom[] {
  const rooms = new Map<string, ProjectRoom>();
  const localKey = folderKey(localFolder);
  function roomFor(project: string) {
    const key = folderKey(project);
    let room = rooms.get(key);
    if (!room) {
      const local = key === localKey;
      const folder = local ? localFolder : project;
      const name = folder.split(/[\\/]/).filter(Boolean).pop() || folder || '未知项目';
      room = { folder, name, members: [], local };
      rooms.set(key, room);
    }
    return room;
  }
  // The first member encountered determines the room's position in the directory.
  const members = items.filter((m) => m.seat === undefined);
  members.sort((a, b) => Number(!!b.live) - Number(!!a.live) || b.at - a.at || a.id.localeCompare(b.id));
  for (const member of members) roomFor(member.project ?? localFolder).members.push(member);
  roomFor(localFolder);
  return [...rooms.values()];
}
