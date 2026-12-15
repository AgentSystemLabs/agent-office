/** Original chunky pixel-art robot, posed in its desk chair and built only from simple geometry. */
import * as THREE from 'three';

function part(
  group: THREE.Group, material: THREE.Material, size: [number, number, number],
  position: [number, number, number],
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
  mesh.position.set(...position);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

/** A compact seated agent with a glowing pixel face, ears, hands and boots. */
export function buildBot(color: number): THREE.Group {
  const bot = new THREE.Group();
  bot.name = 'agent-bot';
  const shell = new THREE.MeshStandardMaterial({ color, roughness: 0.46, metalness: 0.08 });
  const highlight = new THREE.MeshStandardMaterial({ color: 0xf5fbff, roughness: 0.5 });
  const joints = new THREE.MeshStandardMaterial({ color: 0x263148, roughness: 0.64 });
  const screen = new THREE.MeshStandardMaterial({ color: 0x101b30, roughness: 0.22 });
  const cyan = new THREE.MeshStandardMaterial({
    color: 0x6eefff, emissive: 0x35ceff, emissiveIntensity: 2.4, toneMapped: false,
  });
  const ear = new THREE.MeshStandardMaterial({
    color: 0xffb15b, emissive: 0xff8e37, emissiveIntensity: 1.1, toneMapped: false,
  });

  // The seat of the office chair is around y=0.5. Feet sit forward of it.
  part(bot, shell, [0.47, 0.39, 0.35], [0, 0.73, 0.04]);
  part(bot, joints, [0.4, 0.1, 0.3], [0, 0.5, 0.18]);
  part(bot, highlight, [0.53, 0.42, 0.42], [0, 1.17, 0]);
  part(bot, screen, [0.42, 0.25, 0.032], [0, 1.18, 0.224]);
  for (const x of [-0.115, 0.115]) {
    part(bot, cyan, [0.084, 0.125, 0.018], [x, 1.185, 0.25]);
    part(bot, joints, [0.13, 0.16, 0.22], [Math.sign(x) * 0.36, 1.18, 0]);
    part(bot, ear, [0.075, 0.115, 0.035], [Math.sign(x) * 0.425, 1.18, 0.05]);
    part(bot, shell, [0.16, 0.3, 0.18], [Math.sign(x) * 0.33, 0.77, 0.1]);
    part(bot, highlight, [0.17, 0.11, 0.17], [Math.sign(x) * 0.34, 0.61, 0.27]);
    part(bot, shell, [0.2, 0.15, 0.42], [Math.sign(x) * 0.15, 0.42, 0.26]);
    part(bot, joints, [0.23, 0.12, 0.24], [Math.sign(x) * 0.15, 0.29, 0.46]);
  }
  part(bot, joints, [0.06, 0.17, 0.06], [0, 1.49, 0]);
  part(bot, cyan, [0.12, 0.12, 0.12], [0, 1.59, 0]);
  part(bot, ear, [0.1, 0.035, 0.055], [0, 1.04, 0.238]);
  return bot;
}
