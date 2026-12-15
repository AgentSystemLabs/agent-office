/** Furniture and props for the office: desks with monitors, a sofa, bookshelves, plants and a coffee table. */
import * as THREE from 'three';

function box(w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/** A monitor whose screen shows lines of code, drawn on a canvas. */
export function buildMonitor(): THREE.Group {
  const g = new THREE.Group();
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 160;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#0d1424';
    ctx.fillRect(0, 0, 256, 160);
    const colors = ['#6dffb0', '#7fb8ff', '#ffd08a', '#c9a6ff'];
    for (let row = 0; row < 9; row++) {
      ctx.fillStyle = colors[row % colors.length];
      ctx.fillRect(12 + (row % 3) * 10, 12 + row * 15, 40 + Math.round(Math.random() * 130), 5);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const screen = new THREE.MeshStandardMaterial({ map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.9, toneMapped: false });
  const dark = new THREE.MeshStandardMaterial({ color: 0x14181f, roughness: 0.5 });
  g.add(box(0.7, 0.42, 0.04, dark, 0, 0.5, 0));
  g.add(box(0.64, 0.36, 0.01, screen, 0, 0.5, 0.025));
  g.add(box(0.06, 0.2, 0.06, dark, 0, 0.2, 0));
  return g;
}

/** A desk with two monitors and a chair, facing +z. */
export function buildDesk(): THREE.Group {
  const g = new THREE.Group();
  const top = new THREE.MeshStandardMaterial({ color: 0x3a3f4a, roughness: 0.6 });
  const legs = new THREE.MeshStandardMaterial({ color: 0x1c2129, metalness: 0.6, roughness: 0.4 });
  g.add(box(1.6, 0.06, 0.8, top, 0, 0.76, 0));
  for (const [x, z] of [
    [-0.74, -0.34],
    [0.74, -0.34],
    [-0.74, 0.34],
    [0.74, 0.34],
  ] as const) {
    g.add(box(0.05, 0.74, 0.05, legs, x, 0.37, z));
  }
  const m1 = buildMonitor();
  m1.position.set(-0.35, 0.79, -0.22);
  const m2 = buildMonitor();
  m2.position.set(0.35, 0.79, -0.22);
  g.add(m1, m2);
  const seat = new THREE.MeshStandardMaterial({ color: 0x2c3340, roughness: 0.8 });
  g.add(box(0.5, 0.08, 0.5, seat, 0, 0.5, 0.75));
  g.add(box(0.5, 0.6, 0.06, seat, 0, 0.85, 0.98));
  g.add(box(0.05, 0.45, 0.05, legs, 0, 0.25, 0.75));
  return g;
}

export function buildSofa(): THREE.Group {
  const g = new THREE.Group();
  const fabric = new THREE.MeshStandardMaterial({ color: 0x2f7a4f, roughness: 0.9 });
  g.add(box(2.2, 0.4, 0.9, fabric, 0, 0.3, 0));
  g.add(box(2.2, 0.6, 0.2, fabric, 0, 0.7, -0.36));
  g.add(box(0.2, 0.5, 0.9, fabric, -1.1, 0.55, 0));
  g.add(box(0.2, 0.5, 0.9, fabric, 1.1, 0.55, 0));
  return g;
}

export function buildBookshelf(): THREE.Group {
  const g = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color: 0x4a3a2c, roughness: 0.7 });
  const books = [new THREE.MeshStandardMaterial({ color: 0xc86b2a }), new THREE.MeshStandardMaterial({ color: 0x3f6e9a }), new THREE.MeshStandardMaterial({ color: 0xd8c27a })];
  g.add(box(1.6, 2, 0.4, wood, 0, 1, 0));
  for (let row = 0; row < 4; row++) {
    for (let i = 0; i < 6; i++) {
      g.add(box(0.2, 0.3, 0.34, books[(row + i) % books.length], -0.65 + i * 0.26, 0.35 + row * 0.45, 0.02));
    }
  }
  return g;
}

export function buildPlant(scale = 1): THREE.Group {
  const g = new THREE.Group();
  const pot = new THREE.MeshStandardMaterial({ color: 0x7a4f3a, roughness: 0.8 });
  const leaf = new THREE.MeshStandardMaterial({ color: 0x3f8f57, roughness: 0.8 });
  const p = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.18, 0.34, 12), pot);
  p.position.y = 0.17;
  g.add(p);
  for (let i = 0; i < 6; i++) {
    const l = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), leaf);
    const a = (i / 6) * Math.PI * 2;
    l.position.set(Math.cos(a) * 0.18, 0.55 + (i % 2) * 0.12, Math.sin(a) * 0.18);
    l.scale.set(0.9, 1.4, 0.7);
    l.castShadow = true;
    g.add(l);
  }
  g.scale.setScalar(scale);
  return g;
}

export function buildCoffeeTable(): THREE.Group {
  const g = new THREE.Group();
  const top = new THREE.MeshStandardMaterial({ color: 0x3a2f26, roughness: 0.5 });
  g.add(box(0.9, 0.05, 0.5, top, 0, 0.42, 0));
  g.add(box(0.06, 0.4, 0.06, top, 0, 0.2, 0));
  return g;
}
