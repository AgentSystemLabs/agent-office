import { BALCONY, FLOOR, LOFT, MEETING_ROOM, SEATING_BY_ID, WING, inWing, seatAt } from '../../shared/layout';
import type { PeerInfo } from '../../shared/protocol';
import { seatOn, type MapPlan } from '../../shared/maps';
import { store } from '../state';

/**
 * What a teammate is up to, for the line under their name tag and in the sidebar: whatever they have
 * open ("💻 in Pixel's terminal", "🔀 reading PR #12"), else somewhere worth saying they are ("🌇 on
 * the balcony", "🛋️ on the couch"). Nothing while they're just walking around the office.
 */
export function whereabouts(p: PeerInfo, plan: MapPlan = store.plan()): string | undefined {
  if (p.doing) return p.doing;
  // Not standing anywhere: in on the 2D view, from a phone, say.
  if (p.lite) return '📱 on the 2D view';
  if (p.smoking) return '🚬 on a smoke break';
  if (p.golfing) return '🏌️ teeing off';
  const office = plan.style === 'office';
  const place = p.seat ? (office ? seatAt(p.seat) : seatOn(plan, p.seat)) : undefined;
  const seat = place && (office ? SEATING_BY_ID : plan.seatingById).get(place.seatId);
  if (seat) {
    // "🛋️ Couch" -> "🛋️ on the couch".
    const [icon, ...name] = seat.label.split(' ');
    return `${icon} ${seat.game ? 'in' : 'on'} the ${name.join(' ').toLowerCase()}`;
  }
  // On a map of its own, the office's rooms aren't where they'd be.
  if (!office) return undefined;
  // Through the north wall in the back office.
  if (p.y > -1 && inWing(p.x, p.z, WING.rows)) return '🏗️ in the back office';
  // Down on the street, or out the back door on the stairs down to it.
  if (p.y < -1 || p.x < FLOOR.minX || p.x > FLOOR.maxX || p.z < FLOOR.minZ) return '🚶 outside';
  if (p.z > FLOOR.maxZ) return p.x >= BALCONY.minX && p.x <= BALCONY.maxX ? '🌇 on the balcony' : '🚶 outside';
  if (p.y > LOFT.y - 0.5 && p.x > LOFT.minX && p.z > LOFT.minZ) return "👔 in the boss's office";
  if (p.x > MEETING_ROOM.minX && p.z > MEETING_ROOM.minZ) return '🤝 in the meeting room';
  return undefined;
}
