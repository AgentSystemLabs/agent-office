/** A small boxy agent robot with glowing eyes, sitting at a desk. Original design, no third-party models. */
import * as THREE from 'three';

export function buildBot(color: number): THREE.Group {
  const g = new THREE.Group();
  g.name = 'agent-bot';
  const shell = new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.1 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1b2230, roughness: 0.6 });
  const eye = new THREE.MeshStandardMaterial({ color: 0x9effc4, emissive: 0x6dffb0, emissiveIntensity: 2, toneMapped: false });

  const body = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.44, 0.34), shell);
  body.position.y = 0.62;
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.36, 0.38), shell);
  head.position.y = 1.1;
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.14, 0.02), dark);
  visor.position.set(0, 1.12, 0.2);
  const eyeL = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.07, 0.02), eye);
  eyeL.position.set(-0.09, 1.12, 0.212);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.09;
  for (const m of [body, head, visor, eyeL, eyeR]) {
    m.castShadow = true;
    g.add(m);
  }
  return g;
}
