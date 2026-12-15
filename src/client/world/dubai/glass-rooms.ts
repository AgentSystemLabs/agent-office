/** Glass meeting rooms: transparent walls in a metal frame, a warm light inside and a blue neon strip at the base. */
import * as THREE from 'three';

const NEON = 0x3fb6ff;
const WARM = 0xffd08a;

/** One glass room, its back-left corner at the origin of its own group, w wide, h high, d deep. */
export function buildGlassRoom(w: number, h: number, d: number): THREE.Group {
  const g = new THREE.Group();
  const glass = new THREE.MeshPhysicalMaterial({ color: 0xcfe9ff, transparent: true, opacity: 0.16, roughness: 0.05, depthWrite: false });
  const frame = new THREE.MeshStandardMaterial({ color: 0x1c2129, metalness: 0.8, roughness: 0.3 });
  const neon = new THREE.MeshStandardMaterial({ color: NEON, emissive: NEON, emissiveIntensity: 2.5, toneMapped: false });
  const t = 0.08;

  const panel = (x: number, y: number, z: number, sx: number, sy: number, sz: number, mat: THREE.Material) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat);
    m.position.set(x, y, z);
    g.add(m);
    return m;
  };

  // Glass on the back and both sides; the front stays open.
  panel(0, h / 2, -d / 2, w, h, 0.03, glass);
  panel(-w / 2, h / 2, 0, 0.03, h, d, glass);
  panel(w / 2, h / 2, 0, 0.03, h, d, glass);

  // Metal frame: four corner posts and the top rails.
  for (const [x, z] of [
    [-w / 2, -d / 2],
    [w / 2, -d / 2],
    [-w / 2, d / 2],
    [w / 2, d / 2],
  ] as const) {
    panel(x, h / 2, z, t, h, t, frame);
  }
  panel(0, h, -d / 2, w, t, t, frame);
  panel(0, h, d / 2, w, t, t, frame);
  panel(-w / 2, h, 0, t, t, d, frame);
  panel(w / 2, h, 0, t, t, d, frame);

  // Blue neon along the base of the open front and right side.
  panel(0, 0.12, d / 2, w, 0.05, 0.05, neon);
  panel(w / 2, 0.12, 0, 0.05, 0.05, d, neon);

  // Warm light inside, a dark floor slab and a small table.
  const light = new THREE.PointLight(WARM, 6, h * 3, 2);
  light.position.set(0, h * 0.7, 0);
  g.add(light);
  panel(0, 0.05, 0, w, 0.1, d, new THREE.MeshStandardMaterial({ color: 0x20252d, roughness: 0.4, metalness: 0.2 }));
  panel(0, 0.8, 0, w * 0.5, 0.08, d * 0.35, new THREE.MeshStandardMaterial({ color: 0x3a2f26, roughness: 0.6 }));
  panel(0, 0.4, 0, w * 0.08, 0.8, d * 0.08, new THREE.MeshStandardMaterial({ color: 0x2a2f38, metalness: 0.5, roughness: 0.5 }));
  return g;
}
