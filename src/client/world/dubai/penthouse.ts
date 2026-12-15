/** The Dubai penthouse: slab, deck, pool, glass pergola and balustrade, loungers, palms and shrubs. */
import * as THREE from 'three';
import { deckTexture, plasterTexture, stoneTexture } from './textures';

type V3 = [number, number, number];

function block(p: V3, s: V3, mat: THREE.Material, cast = true): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(s[0], s[1], s[2]), mat);
  m.position.set(p[0], p[1], p[2]);
  m.castShadow = cast;
  m.receiveShadow = true;
  return m;
}

function palm(h: number, lean: number): THREE.Group {
  const g = new THREE.Group();
  const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(lean * 0.5, h * 0.5, 0), new THREE.Vector3(lean, h, 0));
  const trunk = new THREE.Mesh(new THREE.TubeGeometry(curve, 16, 0.14, 8, false), new THREE.MeshStandardMaterial({ color: 0x7a5a3c, roughness: 0.9 }));
  trunk.castShadow = true;
  g.add(trunk);
  const crown = new THREE.Group();
  crown.position.set(lean, h, 0);
  const frondMats = [new THREE.MeshStandardMaterial({ color: 0x3f6e3c, roughness: 0.75, side: THREE.DoubleSide }), new THREE.MeshStandardMaterial({ color: 0x5a8f4f, roughness: 0.75, side: THREE.DoubleSide })];
  for (let i = 0; i < 11; i++) {
    const angle = (i / 11) * Math.PI * 2;
    const len = 1.6 + (i % 3) * 0.35;
    const tilt = 0.35 + (i % 4) * 0.12;
    const f = new THREE.Mesh(new THREE.BoxGeometry(len, 0.04, 0.42), frondMats[i % 2]);
    f.position.set((Math.cos(angle) * len) / 2, -0.15, (Math.sin(angle) * len) / 2);
    f.rotation.set(tilt, -angle, 0);
    f.castShadow = true;
    crown.add(f);
  }
  g.add(crown);
  return g;
}

/** Builds the penthouse. Coordinates are in metres on the floor plane (y up). */
export function buildPenthouse(): THREE.Group {
  const root = new THREE.Group();
  root.name = 'dubai-penthouse';
  const deck = deckTexture();
  const stone = stoneTexture();
  const plaster = plasterTexture();
  const cream = new THREE.MeshStandardMaterial({ color: 0xe9e1d1, roughness: 0.8 });
  const wallMat = new THREE.MeshStandardMaterial({ map: plaster, roughness: 0.9 });
  const woodFrame = new THREE.MeshStandardMaterial({ color: 0x4a3a2c, roughness: 0.5, metalness: 0.2 });

  root.add(block([0, -0.25, 0], [28, 0.5, 20], cream));
  root.add(block([0, 1.6, -9.6], [28, 3.2, 0.4], wallMat));
  root.add(block([-13.6, 1.6, 0], [0.4, 3.2, 20], wallMat));
  root.add(block([5, 0.06, 4], [14, 0.12, 10], new THREE.MeshStandardMaterial({ map: deck, roughness: 0.55 })));
  root.add(block([-8, 0.06, 4], [8, 0.12, 10], new THREE.MeshStandardMaterial({ map: stone, roughness: 0.45 })));

  // Pool: stone rim, then water with a clearcoat so it reads as wet.
  root.add(block([-5, 0.12, 1], [7.8, 0.2, 4.6], new THREE.MeshStandardMaterial({ map: stone, roughness: 0.4 })));
  const water = block([-5, 0.24, 1], [7, 0.04, 3.8], new THREE.MeshPhysicalMaterial({ color: 0x2aa6c9, roughness: 0.04, clearcoat: 1, clearcoatRoughness: 0.03, transparent: true, opacity: 0.92 }), false);
  root.add(water);

  // Glass pergola over the lounge.
  for (const [x, z] of [
    [2, 0.2],
    [2, 8.6],
    [8.2, 0.2],
    [8.2, 8.6],
  ] as const) {
    root.add(block([x, 1.6, z], [0.28, 3.2, 0.28], woodFrame));
  }
  for (let i = 0; i < 7; i++) root.add(block([5.1, 3.1, 0.8 + i * 1.2], [6.6, 0.12, 0.22], woodFrame));
  root.add(block([5.1, 3.35, 4.5], [6.6, 0.05, 8.2], new THREE.MeshPhysicalMaterial({ color: 0xd8eef6, roughness: 0.03, transparent: true, opacity: 0.35 }), false));

  // Glass balustrade on the front edge.
  root.add(block([0, 0.9, 9.8], [27, 1.8, 0.05], new THREE.MeshPhysicalMaterial({ color: 0xcfe9f5, roughness: 0.05, transparent: true, opacity: 0.18 }), false));

  // Loungers.
  const loungerMat = new THREE.MeshStandardMaterial({ color: 0xf4eee2, roughness: 0.6 });
  const legMat = new THREE.MeshStandardMaterial({ color: 0x3a2c22, roughness: 0.4, metalness: 0.6 });
  for (const [x, z, rot] of [
    [1.5, 7, 0],
    [2.6, 7, 0],
    [-2.5, 5.2, Math.PI],
    [-1.5, 5.2, Math.PI],
  ] as const) {
    const l = new THREE.Group();
    l.position.set(x, 0.12, z);
    l.rotation.y = rot;
    l.add(block([0, 0.2, 0], [0.75, 0.12, 1.9], loungerMat));
    l.add(block([0, 0.43, -0.85], [0.75, 0.5, 0.12], loungerMat));
    l.add(block([0, 0.08, 0.8], [0.1, 0.4, 0.1], legMat));
    root.add(l);
  }

  // Palms and shrubs.
  const palms: [number, number, number, number][] = [
    [-12, -7, 5.2, 0.6],
    [-11.5, 6.5, 4.4, -0.5],
    [12, 7.5, 5, 0.7],
    [11, 0.5, 4, -0.6],
    [9, -6.5, 4.6, 0.4],
  ];
  for (const [x, z, h, lean] of palms) {
    const p = palm(h, lean);
    p.position.set(x, 0.1, z);
    root.add(p);
  }
  const shrubMat = new THREE.MeshStandardMaterial({ color: 0x3f6e3c, roughness: 0.95 });
  for (const [x, z, r] of [
    [-7, -8.3, 0.7],
    [-2, -8.3, 0.6],
    [10, 8.5, 0.55],
  ] as const) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 10), shrubMat);
    s.position.set(x, 0.1 + r * 0.6, z);
    s.castShadow = true;
    root.add(s);
  }
  return root;
}
