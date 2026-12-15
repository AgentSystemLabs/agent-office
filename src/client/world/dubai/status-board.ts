/** Emissive 5x7 glyphs built from geometry (not textures or external fonts). */
import * as THREE from 'three';

// Five bits per row, seven rows per glyph. Lowercase letters retain their own silhouettes.
const LETTERS: Record<string, string[]> = {
  A: ['01110','10001','10001','11111','10001','10001','10001'],
  B: ['11110','10001','10001','11110','10001','10001','11110'],
  C: ['01111','10000','10000','10000','10000','10000','01111'],
  D: ['11110','10001','10001','10001','10001','10001','11110'],
  E: ['11111','10000','10000','11110','10000','10000','11111'],
  F: ['11111','10000','10000','11110','10000','10000','10000'],
  G: ['01111','10000','10000','10111','10001','10001','01110'],
  H: ['10001','10001','10001','11111','10001','10001','10001'],
  I: ['01110','00100','00100','00100','00100','00100','01110'],
  J: ['00111','00010','00010','00010','10010','10010','01100'],
  K: ['10001','10010','10100','11000','10100','10010','10001'],
  L: ['10000','10000','10000','10000','10000','10000','11111'],
  M: ['10001','11011','10101','10101','10001','10001','10001'],
  N: ['10001','11001','10101','10011','10001','10001','10001'],
  O: ['01110','10001','10001','10001','10001','10001','01110'],
  P: ['11110','10001','10001','11110','10000','10000','10000'],
  Q: ['01110','10001','10001','10001','10101','10010','01101'],
  R: ['11110','10001','10001','11110','10100','10010','10001'],
  S: ['01111','10000','10000','01110','00001','00001','11110'],
  T: ['11111','00100','00100','00100','00100','00100','00100'],
  U: ['10001','10001','10001','10001','10001','10001','01110'],
  V: ['10001','10001','10001','10001','10001','01010','00100'],
  W: ['10001','10001','10001','10101','10101','10101','01010'],
  X: ['10001','10001','01010','00100','01010','10001','10001'],
  Y: ['10001','10001','01010','00100','00100','00100','00100'],
  Z: ['11111','00001','00010','00100','01000','10000','11111'],
  '0': ['01110','10011','10101','10101','11001','10001','01110'],
  '1': ['00100','01100','00100','00100','00100','00100','01110'],
  '2': ['01110','10001','00001','00010','00100','01000','11111'],
  '3': ['11110','00001','00001','01110','00001','00001','11110'],
  '4': ['00010','00110','01010','10010','11111','00010','00010'],
  '5': ['11111','10000','11110','00001','00001','10001','01110'],
  '6': ['01110','10000','10000','11110','10001','10001','01110'],
  '7': ['11111','00001','00010','00100','01000','01000','01000'],
  '8': ['01110','10001','10001','01110','10001','10001','01110'],
  '9': ['01110','10001','10001','01111','00001','00001','01110'],
  a: ['00000','00000','01110','00001','01111','10001','01111'],
  b: ['10000','10000','11110','10001','10001','10001','11110'],
  c: ['00000','00000','01111','10000','10000','10000','01111'],
  d: ['00001','00001','01111','10001','10001','10001','01111'],
  e: ['00000','00000','01110','10001','11111','10000','01110'],
  g: ['00000','01111','10001','10001','01111','00001','01110'],
  h: ['10000','10000','11110','10001','10001','10001','10001'],
  i: ['00100','00000','01100','00100','00100','00100','01110'],
  l: ['01100','00100','00100','00100','00100','00100','01110'],
  n: ['00000','00000','11110','10001','10001','10001','10001'],
  o: ['00000','00000','01110','10001','10001','10001','01110'],
  r: ['00000','00000','10110','11001','10000','10000','10000'],
  s: ['00000','00000','01111','10000','01110','00001','11110'],
  t: ['00100','00100','11111','00100','00100','00100','00011'],
  u: ['00000','00000','10001','10001','10001','10011','01101'],
  v: ['00000','00000','10001','10001','10001','01010','00100'],
};

function pixelText(text: string, pixel: number, material: THREE.Material): THREE.Group {
  const group = new THREE.Group();
  group.name = text;
  const geometry = new THREE.BoxGeometry(pixel * 0.83, pixel * 0.84, 0.012);
  const positions: [number, number][] = [];
  for (let index = 0; index < text.length; index++) {
    const glyph = LETTERS[text[index]] ?? LETTERS[text[index].toUpperCase()];
    if (!glyph) continue;
    for (let row = 0; row < glyph.length; row++) {
      for (let col = 0; col < 5; col++) {
        if (glyph[row][col] === '1') positions.push([index * pixel * 6 + col * pixel, -row * pixel]);
      }
    }
  }
  if (!positions.length) return group;
  const mesh = new THREE.InstancedMesh(geometry, material, positions.length);
  const matrix = new THREE.Matrix4();
  positions.forEach(([x, y], index) => {
    matrix.makeTranslation(x, y, 0);
    mesh.setMatrixAt(index, matrix);
  });
  mesh.instanceMatrix.needsUpdate = true;
  group.add(mesh);
  return group;
}

export function buildStatusBoard(): THREE.Group {
  const board = new THREE.Group();
  board.name = 'Agentes Ativos';
  const dark = new THREE.MeshStandardMaterial({ color: 0x091b36, roughness: 0.3, metalness: 0.3 });
  const trim = new THREE.MeshStandardMaterial({
    color: 0x1875ab, emissive: 0x0c72ba, emissiveIntensity: 0.8,
  });
  const white = new THREE.MeshStandardMaterial({
    color: 0xeaf5ff, emissive: 0x8dc5ff, emissiveIntensity: 1.65, toneMapped: false,
  });
  const green = new THREE.MeshStandardMaterial({
    color: 0x71ffc1, emissive: 0x27ff91, emissiveIntensity: 2.2, toneMapped: false,
  });
  const yellow = new THREE.MeshStandardMaterial({
    color: 0xffdb6b, emissive: 0xffb83d, emissiveIntensity: 2.1, toneMapped: false,
  });
  const frame = new THREE.Mesh(new THREE.BoxGeometry(5.8, 3.35, 0.16), dark);
  frame.position.z = -0.04;
  board.add(frame);
  const edge = new THREE.Mesh(new THREE.BoxGeometry(5.64, 0.035, 0.025), trim);
  edge.position.set(0, 1.57, 0.055);
  board.add(edge);
  const heading = pixelText('Agentes Ativos', 0.063, white);
  heading.position.set(-2.57, 1.06, 0.06);
  board.add(heading);
  const items = [
    { text: 'Trabalhando', value: '5', color: green, y: 0.35 },
    { text: 'Aguardando', value: '2', color: yellow, y: -0.4 },
    { text: 'Concluidas', value: '24', color: green, y: -1.15 },
  ];
  for (const item of items) {
    const indicator = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), item.color);
    indicator.position.set(-2.42, item.y - 0.13, 0.06);
    board.add(indicator);
    const line = pixelText(item.text, 0.058, white);
    line.position.set(-2.12, item.y, 0.06);
    board.add(line);
    const count = pixelText(item.value, 0.073, item.color);
    count.position.set(1.82, item.y, 0.06);
    board.add(count);
  }
  return board;
}
