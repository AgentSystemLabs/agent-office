import * as THREE from 'three';
import { lit } from '../../world/station/kit';
import { canvasTexture } from '../../world/texture';
import { mergeByMaterial, mesh } from '../../world/toon';
import type { Desk } from '../room';
import { BACK, DOOR, HALL, station } from './layout';
import { block, lettering, picture } from './parts';

// Contact shadows and bounce light on the carpet stay still as the player walks.
function floor(count: number) {
  const map = canvasTexture(1024, 1126, (g) => {
    const wash = g.createLinearGradient(0, 0, 1024, 0);
    for (const [at, color] of [
      [0, '#4e66a0'],
      [0.25, '#88aaff'],
      [0.5, '#9ebeff'],
      [0.75, '#88aaff'],
      [1, '#4e66a0'],
    ] as const)
      wash.addColorStop(at, color);
    g.fillStyle = wash;
    g.fillRect(0, 0, 1024, 1126);
    g.translate(512, 1126);
    g.scale(128, 128);
    function shade(x: number, z: number, w: number, h: number, color: string) {
      g.save();
      g.translate(x, z);
      g.scale(w, h);
      const shadow = g.createRadialGradient(0, 0, 0, 0, 0, 1);
      shadow.addColorStop(0, color);
      shadow.addColorStop(1, 'transparent');
      g.fillStyle = shadow;
      g.fillRect(-1, -1, 2, 2);
      g.restore();
    }
    shade(0, BACK, 4.2, 0.8, '#223469ad');
    for (let i = 0; i < count; i++) {
      const { x, z, side } = station(i);
      shade(x, z, 1.65, 2.2, '#132560df');
      shade(x - side * 1.02, z - 0.13, 0.92, 0.76, '#1b285fba');
      shade(x - side * 0.65, z, 0.72, 1.4, '#555aff9f');
    }
    for (const side of [-1, 1]) {
      g.fillStyle = '#e1f2ff5f';
      g.fillRect(side * 1.42, -7.95, 0.022, 7.6);
      for (let row = 0; row < count / 2; row++) {
        g.fillRect(side * 1.42, station(row * 2).z, side * 0.18, 0.04);
      }
    }
  });
  const carpet = mesh(
    new THREE.PlaneGeometry(8, -BACK),
    new THREE.MeshPhongMaterial({
      map,
      shininess: 8,
      specular: '#101533',
    }),
    0,
    0,
    BACK / 2,
    false,
  );
  carpet.rotation.x = -Math.PI / 2;
  return carpet;
}

function doorPlate(project: string, number = '01') {
  return canvasTexture(2048, 196, (g) => {
    const stripe = g.createLinearGradient(0, 0, 2048, 120);
    stripe.addColorStop(0, '#0c225e');
    stripe.addColorStop(0.68, '#193672');
    stripe.addColorStop(1, '#315187');
    g.fillStyle = stripe;
    g.fillRect(0, 0, 2048, 196);
    g.fillStyle = '#ff897c';
    g.fillRect(0, 0, 212, 196);
    lettering(g, number, 106, 105, 100, 190, '#132956');
    lettering(g, project, 119, 1040, 99, 1480);
    g.fillStyle = '#a8ddff';
    for (let i = 0; i < 3; i++) g.fillRect(1880, 61 + i * 33, 99, 10);
  });
}

export function shell(scene: THREE.Scene, project: string, count: number, connected = false) {
  const span = connected ? 4 : 8;
  const room = new THREE.Group();
  const white = lit('#f7fcff'),
    sky = lit('#92dbff'),
    coral = lit('#ff948c');
  const frame = '#213961',
    trim = '#5d789e',
    wall = '#d7e5ff';
  scene.add(floor(count));
  block(room, '#a7c0df', span * 2, 0.12, HALL, 0, -0.06, HALL / 2);
  block(room, frame, 8.1, 3.2, 0.12, 0, 1.6, BACK - 0.06);
  for (let x = -3.25; x <= 3.25; x += 1.3) {
    block(room, wall, 1.287, 2.83, 0.12, x, 1.52, BACK + 0.04);
  }
  // The corridor continues across the entrance. Both ends have inset wall lights.
  block(room, trim, span * 2, 3.2, 0.2, 0, 1.6, HALL + 0.1);
  for (let x = -span + 0.8; x < span; x += 1.6) {
    block(room, wall, 1.58, 2.88, 0.1, x, 1.55, HALL);
  }
  for (const side of [-1, 1]) {
    const x = side * 3.95;
    block(room, frame, 0.1, 3.2, -BACK, x, 1.6, BACK / 2);
    for (let i = 0; i < 5; i++) {
      block(room, wall, 0.1, 2.83, 1.746, x - side * 0.065, 1.52, -0.88 - 1.76 * i);
    }
    for (const y of [0.12, 2.98]) {
      block(room, trim, 0.14, 0.065, -BACK, x - side * 0.065, y, BACK / 2);
    }
    block(room, sky, 0.035, 0.022, -BACK, x - side * 0.16, 2.935, BACK / 2);
    if (!connected) {
      block(room, frame, 0.1, 3.2, HALL, side * 8.05, 1.6, HALL / 2);
      block(room, trim, 0.17, 2.95, 3, side * 8, 1.57, HALL / 2);
      for (const offset of [-1.3, 1.3]) {
        block(room, white, 0.19, 2.7, 0.065, side * 8, 1.55, HALL / 2 + offset);
      }
    }
    const end = span - DOOR;
    block(room, frame, end, 3.2, 0.18, side * (span - end / 2), 1.6, 0);
    for (let i = 0; i < 3; i++) {
      block(room, wall, end / 3 - 0.025, 2.89, 0.235, side * (DOOR + (end / 3) * (i + 0.5)), 1.54, 0);
    }
    block(room, coral, end, 0.042, 0.25, side * (span - end / 2), 0.87, 0);
    block(room, frame, 0.23, 3.15, 0.36, side * (DOOR + 0.11), 1.575, 0);
    block(room, coral, 0.034, 3.02, 0.03, side * (DOOR + 0.055), 1.51, 0.19);
    block(room, trim, 0.23, 0.33, 0.12, side * (DOOR + 0.106), 1.12, 0.19);
    block(room, frame, 0.194, 0.29, 0.14, side * (DOOR + 0.106), 1.12, 0.19);
    block(room, sky, 0.12, 0.022, 0.15, side * (DOOR + 0.106), 1.19, 0.194);
    block(room, frame, 0.21, 2.59, 0.17, side * 2.64, 1.54, BACK + 0.18);
    block(room, sky, 0.028, 2.53, 0.04, side * 2.727, 1.54, BACK + 0.27);
  }
  block(room, frame, 5.28, 0.013, 0.3, 0, 0.003, 0);
  block(room, sky, 5.26, 0.015, 0.028, 0, 0.004, 0.08);
  block(room, frame, 5.39, 0.68, 0.36, 0, 2.83, 0);
  block(room, white, 5.33, 0.031, 0.34, 0, 2.515, 0.02);
  block(room, coral, 5.53, 0.023, 0.03, 0, 3.07, 0.19);
  const sign = picture(scene, doorPlate(project), 5.38, 0.51, 0, 2.8, 0.185);
  block(room, frame, 5.15, 2.66, 0.17, 0, 1.54, BACK + 0.18);
  block(room, white, 5.09, 2.6, 0.025, 0, 1.54, BACK + 0.27);

  // Luminous ceiling tiles have a shallow double reveal around the diffuser.
  const panel = lit('#b2c7f4'),
    gap = lit('#7990c3'),
    rim = lit('#dae9ff');
  function ceiling(width: number, depth: number, columns: number, rows: number, start: number) {
    block(room, gap, width, 0.11, depth, 0, 3.23, start + depth / 2);
    const w = width / columns,
      d = depth / rows;
    for (let i = 0; i < columns; i++)
      for (let j = 0; j < rows; j++) {
        const x = -width / 2 + (i + 0.5) * w,
          z = start + (j + 0.5) * d;
        block(room, panel, w - 0.024, 0.065, d - 0.024, x, 3.175, z);
        if (i % 2 || j % 2) continue;
        block(room, gap, 1.14, 0.035, 0.96, x, 3.132, z);
        block(room, rim, 1.1, 0.028, 0.92, x, 3.116, z);
        block(room, white, 1.03, 0.025, 0.85, x, 3.1, z);
      }
  }
  ceiling(8, -BACK, 5, 6, BACK);
  ceiling(span * 2, HALL, connected ? 5 : 9, 3, 0);
  const walls = mergeByMaterial(room);
  for (const part of walls.children) part.castShadow = false;
  scene.add(walls);
  return (name: string, number: string) => {
    const surface = sign.material as THREE.MeshBasicMaterial;
    surface.map?.dispose();
    surface.map = doorPlate(name, number);
  };
}

export function board(scene: THREE.Scene, project: string, desks: Desk[]) {
  const map = canvasTexture(1280, 640);
  picture(scene, map, 5.03, 2.54, 0, 1.54, BACK + 0.286);
  const g = (map.image as HTMLCanvasElement).getContext('2d')!;
  return (name = project, number = '01') => {
    const gradient = g.createRadialGradient(640, 360, 0, 640, 360, 620);
    gradient.addColorStop(0, '#175480');
    gradient.addColorStop(1, '#071633');
    g.fillStyle = gradient;
    g.fillRect(0, 0, 1280, 640);
    g.fillStyle = '#92ccff39';
    for (let x = 16; x < 1280; x += 32) for (let y = 96; y < 640; y += 32) g.fillRect(x, y, 3, 3);
    g.fillStyle = '#1c3656';
    g.fillRect(0, 0, 1280, 86);
    lettering(g, number, 42, 65, 42, 90, '#ff978b');
    lettering(g, name, 44, 640, 42, 900);
    lettering(g, `${desks.filter((d) => d.busy).length} / ${desks.length}`, 35, 1184, 43, 135, '#87eaff');
    // The wall monitor shows the most active station and the rest of this room's roster.
    const focus = desks.find((d) => d.busy) ?? desks.find((d) => d.occupied);
    if (focus) {
      g.drawImage(focus.screen, 18, 110, 900, 506);
      desks.forEach((desk, i) => {
        const y = 112 + i * 85;
        g.fillStyle = desk === focus ? '#244e72' : '#0a1d34';
        g.fillRect(936, y, 326, 80);
        lettering(g, desk.name, 32, 1098, y + 24, 292);
        lettering(g, desk.status, 24, 1098, y + 59, 286, desk.busy ? '#6ff3c9' : '#a7cfe7');
      });
      map.needsUpdate = true;
      return;
    }
    // One spoke per station, laid out as seen from the entrance.
    for (const [i, desk] of desks.entries()) {
      const { side } = station(i);
      const y = 500 - Math.floor(i / 2) * 145;
      const ink = desk.busy ? '#5cffe0' : '#80baff';
      g.strokeStyle = ink;
      g.lineWidth = 4;
      g.beginPath();
      g.moveTo(640, 355);
      g.lineTo(640 + 190 * side, y);
      g.lineTo(640 + 245 * side, y);
      g.stroke();
      g.fillStyle = ink;
      g.fillRect(633 + 245 * side, y - 7, 14, 14);
      lettering(g, desk.name, 42, 640 + 444 * side, y - 21, 323);
      lettering(g, desk.status, 28, 640 + 444 * side, y + 27, 323, ink);
    }
    for (const [x, y] of [
      [-64, 40],
      [64, 40],
      [0, -62],
    ]) {
      g.save();
      g.translate(640 + x, 360 + y);
      for (const color of ['#b4fdff', '#448aff', '#60dfff']) {
        g.fillStyle = color;
        g.beginPath();
        g.moveTo(0, 0);
        g.lineTo(54, -31);
        g.lineTo(0, -62);
        g.lineTo(-54, -31);
        g.fill();
        g.rotate((Math.PI * 2) / 3);
      }
      g.restore();
    }
    map.needsUpdate = true;
  };
}
