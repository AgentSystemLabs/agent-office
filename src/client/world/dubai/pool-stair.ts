/** A glowing pool with a glass rail, and a stair with lit step edges. Built only from simple geometry. */
import * as THREE from 'three';

/** A pool: stone rim, glowing blue water, neon edge strips and a low glass rail on the front. w by d, with its centre on the floor. */
export function buildPool(w: number, d: number): THREE.Group {
  const g = new THREE.Group();
  g.name = 'pool';
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xd9d2c5, roughness: 0.45 });
  const waterMat = new THREE.MeshPhysicalMaterial({
    color: 0x1fa8e0, emissive: 0x0a5f9a, emissiveIntensity: 0.6, roughness: 0.05, clearcoat: 1, transparent: true, opacity: 0.92,
  });
  const neon = new THREE.MeshStandardMaterial({ color: 0x3fe0ff, emissive: 0x3fe0ff, emissiveIntensity: 2.6, toneMapped: false });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0xcfeeff, transparent: true, opacity: 0.2, roughness: 0.05, depthWrite: false });
  const frame = new THREE.MeshStandardMaterial({ color: 0x1c2129, metalness: 0.7, roughness: 0.35 });

  const add = (sx: number, sy: number, sz: number, mat: THREE.Material, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat);
    m.position.set(x, y, z);
    m.receiveShadow = true;
    g.add(m);
    return m;
  };

  // Stone rim around the basin, then the water sitting just under its top.
  add(w + 0.4, 0.16, d + 0.4, rimMat, 0, 0.08, 0);
  add(w, 0.02, d, waterMat, 0, 0.175, 0);
  // Neon strips along the top edge of the water.
  add(w, 0.03, 0.04, neon, 0, 0.19, d / 2);
  add(w, 0.03, 0.04, neon, 0, 0.19, -d / 2);
  add(0.04, 0.03, d, neon, w / 2, 0.19, 0);
  add(0.04, 0.03, d, neon, -w / 2, 0.19, 0);
  // Glass rail along the near edge, on metal posts.
  add(w, 0.9, 0.03, glass, 0, 0.6, d / 2 + 0.2);
  add(w, 0.05, 0.05, frame, 0, 1.05, d / 2 + 0.2);
  for (const x of [-w / 2, w / 2]) add(0.05, 0.95, 0.05, frame, x, 0.55, d / 2 + 0.2);
  return g;
}

/** A straight stair rising to a landing. Each step has a glowing front edge, and it has a glass handrail. */
export function buildStair(height: number, steps: number, run: number, width: number): THREE.Group {
  const g = new THREE.Group();
  g.name = 'stair';
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0x3a4150, roughness: 0.6 });
  const edgeMat = new THREE.MeshStandardMaterial({ color: 0xffc27a, emissive: 0xffa94d, emissiveIntensity: 2, toneMapped: false });
  const railMat = new THREE.MeshPhysicalMaterial({ color: 0xcfeeff, transparent: true, opacity: 0.22, depthWrite: false });
  const metal = new THREE.MeshStandardMaterial({ color: 0xc9b38a, metalness: 0.7, roughness: 0.3 });

  const rise = height / steps;
  for (let i = 0; i < steps; i++) {
    const y = rise * (i + 0.5);
    const z = -run / 2 + (run / steps) * (i + 0.5);
    const step = new THREE.Mesh(new THREE.BoxGeometry(width, rise, run / steps), stoneMat);
    step.position.set(0, y, z);
    step.castShadow = true;
    step.receiveShadow = true;
    g.add(step);
    const edge = new THREE.Mesh(new THREE.BoxGeometry(width, 0.03, 0.03), edgeMat);
    edge.position.set(0, rise * (i + 1), z + run / steps / 2);
    g.add(edge);
  }
  // Glass handrail on one side, along the slope, on two metal posts.
  const slope = Math.atan2(height, run);
  const len = Math.hypot(height, run);
  const rail = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.8, len), railMat);
  rail.position.set(width / 2, height / 2 + 0.45, 0);
  rail.rotation.x = slope;
  g.add(rail);
  const top = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, len), metal);
  top.position.set(width / 2, height / 2 + 0.85, 0);
  top.rotation.x = slope;
  g.add(top);
  return g;
}
