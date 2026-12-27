import * as THREE from 'three';
import { EXIT_DOOR } from '../../../shared/layout';
import { mergeByMaterial } from '../toon';
import type { Collider } from '../types';
import { buildBalconyPosts, buildExitStairs } from './balcony';
import type { Fixture, Gives, StreetSite } from './fixture';
import { exitDoor, type Door } from './shell';

// Down to the street: the exit door, the steps down from it, the posts under the balcony, and the
// street out front. There is one room, one floor above it.

/**
 * The fixtures down on the street, in order: first the exit door and the steps, then each of
 * `parts`, built into the street (see StreetSite), and last the street goes in under the floor.
 */
export function downstairs<P extends Fixture<never, StreetSite>[]>(...parts: P): (Fixture | Fixture<Gives<P[number]>>)[] {
  let street: StreetSite;
  let exit: { group: THREE.Group; door: Door };
  /** The exit door and the steps down from it, and the posts under the balcony. */
  const down: Fixture = (site) => {
    const ground = new THREE.Group();
    const groundColliders: Collider[] = [];
    street = { ...site, ground, groundColliders };
    exit = exitDoor(site.get('night'));
    ground.add(exit.group);
    site.doors.push(exit.door);
    const stairs = new THREE.Group();
    buildExitStairs(stairs, groundColliders);
    buildBalconyPosts(stairs, groundColliders);
    ground.add(mergeByMaterial(stairs));
    // The door, its frame and the EXIT sign over it.
    site.wall(EXIT_DOOR.wall, EXIT_DOOR.u, (EXIT_DOOR.y1 + 0.7) / 2, EXIT_DOOR.width + 0.3, EXIT_DOOR.y1 + 0.7);
    return {};
  };
  /** The street, with everything down there, in under the floor. */
  const under: Fixture = (site) => {
    const { ground, groundColliders } = street;
    site.group.add(ground);
    site.colliders.push(...groundColliders);
    return {};
  };
  // Each part gives the office what it gives it.
  return [down, ...parts.map((part) => (() => part(street)) as Fixture<Gives<P[number]>>), under];
}
