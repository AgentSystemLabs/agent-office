import * as THREE from 'three';
import { ELEVATOR, ELEVATOR_FRONT } from '../../../shared/layout';
import { mesh, textPlane, toon } from '../toon';

function ketupat() {
  const ornament = new THREE.Group();
  const pouch = new THREE.Group();
  pouch.rotation.z = Math.PI / 4;
  const leaves = [toon('#31854a'), toon('#9ec761')];
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      pouch.add(mesh(new THREE.BoxGeometry(0.068, 0.068, 0.075), leaves[(row + col) % 2], (col - 1.5) * 0.068, (row - 1.5) * 0.068));
    }
  }
  ornament.add(pouch);
  for (const side of [-1, 1]) {
    const tail = mesh(new THREE.BoxGeometry(0.045, 0.27, 0.018), leaves[0], side * 0.038, -0.29, 0);
    tail.rotation.z = side * 0.22;
    ornament.add(tail);
  }
  return ornament;
}

function pelita(flame: THREE.MeshBasicMaterial) {
  const lamp = new THREE.Group();
  const metal = toon('#82522d');
  lamp.add(
    mesh(new THREE.CylinderGeometry(0.1, 0.14, 0.05, 12), metal, 0, 0.025),
    mesh(new THREE.CylinderGeometry(0.031, 0.05, 0.56, 10), metal, 0, 0.31),
    mesh(new THREE.CylinderGeometry(0.125, 0.075, 0.085, 16), toon('#bd8139'), 0, 0.605),
  );
  const wick = mesh(new THREE.SphereGeometry(0.067, 10, 8), flame, 0, 0.702);
  wick.scale.set(0.63, 1.45, 0.63);
  lamp.add(wick);
  return lamp;
}

/** Wall-mounted decorations in the elevator lobby on each office floor. */
export function rayaLobby() {
  const group = new THREE.Group();
  group.position.set(ELEVATOR.x, 0, ELEVATOR_FRONT + 0.12);
  group.visible = false;

  const banner = textPlane('Selamat Hari Raya Aidilfitri', {
    size: 60, bg: '#164634', color: '#fff2b6', border: '#dfb35d',
  });
  const width = banner.geometry.parameters.width;
  banner.scale.setScalar(3.7 / width);
  banner.position.set(0, ELEVATOR.doorHeight + 0.72, 0.1);
  group.add(banner);

  const cord = toon('#b78d41');
  for (const [x, y] of [[-1.71, 2.66], [-1.35, 2.47], [1.35, 2.47], [1.71, 2.66]]) {
    const decoration = ketupat();
    decoration.position.set(x, y, 0.12);
    const length = 3.04 - y - 0.17;
    group.add(decoration, mesh(new THREE.CylinderGeometry(0.009, 0.009, length, 6), cord, x, y + 0.17 + length / 2, 0.12));
  }

  const flame = new THREE.MeshBasicMaterial({ color: '#ffbd59' });
  for (const x of [-1.14, 1.14]) {
    const lamp = pelita(flame);
    lamp.position.set(x, 1.07, 0.16);
    group.add(lamp, mesh(new THREE.BoxGeometry(0.39, 0.07, 0.48), toon('#3c614f'), x, 1.03, 0.06));
  }
  return group;
}
