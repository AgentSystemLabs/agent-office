import * as THREE from 'three';
import { HAIR_COLORS, SKIN_TONES } from '../../../shared/avatar';
import { styleHair } from '../../world/character/person-hair';
import { coffeeMug } from '../../world/character/props';
import { chair } from '../../world/office/seats';
import { lit, placed } from '../../world/station/kit';
import { canvasTexture } from '../../world/texture';
import { mergeByMaterial, mesh, toonUnique } from '../../world/toon';
import type { Desk } from '../room';
import { station } from './layout';
import { block, finish, lettering, picture } from './parts';

const dark = '#152441',
  blue = '#314967';
const shirts = ['#ffb342', '#ee7864', '#dceaff', '#62b1e9', '#61d8b9', '#ad9bfa'];

// Seated in desk coordinates, looking down -Z. Each hand pivots from the elbow.
function employee(parent: THREE.Group, base: THREE.Group, i: number) {
  const { side } = station(i);
  const skin = SKIN_TONES[[2, 5, 1, 3, 4, 2][i]];
  const shirt = shirts[i];
  const seat = placed(-side * 0.115, 0, 1.02);
  const ch = chair('#233c70');
  const chairBase = seat.clone();
  chairBase.add(ch);
  base.add(chairBase);
  const person = new THREE.Group();
  person.add(seat);
  block(seat, blue, 0.43, 0.18, 0.26, 0, 0.59, 0, 0.07);
  block(seat, '#7282a5', 0.28, 0.018, 0.025, 0, 0.935, 0.345);
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2;
    seat.add(mesh(new THREE.SphereGeometry(0.051, 10, 8), finish(dark), Math.sin(a) * 0.3, 0.05, Math.cos(a) * 0.3));
  }
  const torso = placed(0, 0.88, -0.06);
  const jacket = mesh(new THREE.CapsuleGeometry(0.2, 0.22, 6, 14), finish(shirt));
  jacket.scale.z = 0.79;
  torso.add(jacket);
  torso.rotation.x = -0.2;
  seat.add(torso);
  const collar = mesh(new THREE.TorusGeometry(0.146, 0.052, 8, 24), finish(shirt), 0, 0.215, 0.04);
  collar.rotation.x = Math.PI / 2;
  torso.add(collar);
  seat.add(mesh(new THREE.CylinderGeometry(0.091, 0.1, 0.18, 14), finish(skin), 0, 1.15, -0.105));

  const head = new THREE.Group();
  head.add(mesh(new THREE.SphereGeometry(0.34, 24, 18), finish(skin)));
  const hair = new THREE.Group();
  const color = toonUnique(HAIR_COLORS[[0, 1, 5, 2, 0, 4][i]]);
  color.side = THREE.DoubleSide;
  styleHair(hair, color, [0, 2, 5, 3, 1, 4][i]);
  head.add(hair);
  const headset = i % 3 === 0;
  if (headset) {
    head.add(mesh(new THREE.TorusGeometry(0.387, 0.025, 8, 24, Math.PI), finish(dark), 0, 0.005, -0.01));
  }
  head.add(mesh(new THREE.SphereGeometry(0.052, 10, 8), finish(skin), 0, -0.05, 0.334));
  const wrists: THREE.Group[] = [];
  for (const s of [-1, 1]) {
    const pad = mesh(
      new THREE.SphereGeometry(headset ? 0.133 : 0.065, 14, 10),
      finish(headset ? dark : skin),
      0.34 * s,
      -0.015,
      -0.01,
    );
    pad.scale.x = 0.7;
    head.add(pad);
    if (headset) {
      const light = mesh(new THREE.CylinderGeometry(0.077, 0.077, 0.03, 12), lit('#90dcff'), s * 0.427, -0.013, -0.01);
      light.rotation.z = Math.PI / 2;
      head.add(light);
    }
    head.add(mesh(new THREE.SphereGeometry(0.038, 10, 8), finish('#241e2b'), s * 0.132, 0.006, 0.302));
    block(head, '#3b2a32', 0.1, 0.019, 0.03, s * 0.13, 0.078, 0.305).rotation.y = s * 0.36;
    block(seat, dark, 0.059, 0.24, 0.055, s * 0.325, 0.62, -0.018);
    block(seat, blue, 0.086, 0.049, 0.35, s * 0.325, 0.75, -0.035, 0.035);
    seat.add(mesh(new THREE.CapsuleGeometry(0.088, 0.33, 5, 12), finish(blue), s * 0.113, 0.304, -0.4));
    const thigh = mesh(new THREE.CapsuleGeometry(0.097, 0.31, 5, 12), finish(blue), s * 0.113, 0.55, -0.219);
    thigh.rotation.x = 1.38;
    seat.add(thigh);
    block(seat, dark, 0.175, 0.145, 0.32, 0.113 * s, 0.104, -0.47, 0.076);
    block(seat, '#c0c9e1', 0.18, 0.04, 0.325, 0.113 * s, 0.023, -0.47, 0.082);
    const sleeve = mesh(new THREE.CapsuleGeometry(0.08, 0.208, 6, 12), finish(shirt), s * 0.221, 0.945, -0.164);
    sleeve.rotation.x = 0.42;
    seat.add(sleeve);
    const wrist = placed(s * 0.22, 0.835, -0.207, s * 0.18);
    const arm = mesh(new THREE.CapsuleGeometry(0.069, 0.177, 6, 12), finish(shirt), 0, 0, -0.119);
    arm.rotation.x = Math.PI / 2;
    wrist.add(arm);
    const hand = mesh(new THREE.SphereGeometry(0.067, 14, 10), finish(skin), 0, -0.006, -0.322);
    hand.scale.set(1, 0.72, 1.35);
    wrist.add(hand);
    wrist.position.add(seat.position);
    person.add(wrist);
    wrists.push(wrist);
  }
  const face = mergeByMaterial(head);
  face.scale.set(0.61, 0.68, 0.62);
  face.position.set(seat.position.x, 1.325, 0.88);
  const still = mergeByMaterial(seat);
  still.position.copy(seat.position);
  person.remove(seat);
  person.add(still, face);
  parent.add(person);
  return (time: number, busy: boolean, occupied: boolean) => {
    person.visible = occupied;
    if (!occupied) return;
    face.rotation.set(
      0.09 + Math.sin(time * 2.2 + i) * 0.036,
      Math.PI + side * 0.108 + Math.sin(time * 1.6 + i) * 0.084,
      0,
      'YXZ',
    );
    face.position.y = 1.325 + Math.sin(time * 1.6 + i) * 0.006;
    for (let j = 0; j < wrists.length; j++) {
      wrists[j].rotation.x = busy ? 0.042 + 0.07 * Math.sin(time * 18 + j * 3 + i) : 0;
    }
  };
}

export function workstation(scene: THREE.Scene, fixtures: THREE.Group, i: number, desk: Desk) {
  const { side, x, z } = station(i);
  const base = placed(x, 0, z, (-side * Math.PI) / 2);
  const moving = base.clone();
  fixtures.add(base);
  scene.add(moving);
  const animate = employee(moving, base, i);
  const light = lit('#93d9ff');
  block(base, '#e8bc8f', 2.31, 0.067, 1.1, 0, 0.745, 0, 0.055);
  block(base, dark, 2.29, 0.057, 1.08, 0, 0.687, 0, 0.05);
  block(base, light, 2.08, 0.017, 0.038, 0, 0.666, 0.533);
  block(base, '#566d95', 2.335, 1.46, 0.109, 0, 0.846, -0.502);
  block(base, dark, 2.335, 0.04, 0.121, 0, 1.583, -0.502);
  for (const s of [-1, 1]) {
    block(base, dark, 0.072, 0.665, 0.82, s * 1.065, 0.337, 0);
    block(base, '#b3bfdb', 0.08, 0.093, 0.83, s * 1.065, 0.048, 0);
  }
  block(base, '#425278', 0.44, 0.591, 0.84, side * 0.8, 0.327, -0.005, 0.037);
  for (let j = 0; j < 3; j++) {
    block(base, '#becce5', 0.437, 0.187, 0.094, side * 0.8, 0.132 + 0.195 * j, 0.404, 0.027);
    block(base, dark, 0.15, 0.021, 0.016, side * 0.8, 0.17 + 0.195 * j, 0.454);
  }
  block(base, dark, 0.79, 0.022, 0.26, 0, 0.792, 0.371, 0.014);
  for (let row = 0; row < 4; row++)
    for (let k = 0; k < 13; k++) {
      block(base, k === 12 ? '#75c6e2' : '#8ea2bc', 0.046, 0.011, 0.042, (k - 6) * 0.058, 0.807, 0.286 + row * 0.054);
    }
  const mug = coffeeMug(1.4);
  mug.position.set(side * 0.695, 0.783, 0.24);
  base.add(mug);
  const mouse = mesh(new THREE.SphereGeometry(0.062, 16, 10), finish(blue), 0.493, 0.798, 0.355);
  mouse.scale.set(1, 0.64, 1.45);
  base.add(mouse);
  for (let k = 0; k < 3; k++) {
    block(
      base,
      ['#f59c66', '#dce8fa', '#4c79aa'][k],
      0.24,
      0.039,
      0.31,
      -side * 0.861,
      0.8 + k * 0.04,
      0.135,
      0.008,
    ).rotation.y = 0.17 * k;
  }
  block(base, dark, 0.412, 0.029, 0.236, 0, 0.796, -0.055, 0.031);
  block(base, blue, 0.096, 1.25, 0.074, 0, 1.418, -0.265);
  const monitor = placed(0, 1.329, -0.079, side * 0.215);
  base.add(monitor);
  block(monitor, '#101828', 1.526, 0.89, 0.081, 0, 0, 0, 0.038);
  block(monitor, light, 0.055, 0.009, 0.007, 0.683, -0.429, 0.044);
  const screen = new THREE.CanvasTexture(desk.screen);
  screen.colorSpace = THREE.SRGBColorSpace;
  screen.anisotropy = 8;
  const display = picture(moving, screen, 1.465, 0.824, 0, 0, 0);
  display.rotation.copy(monitor.rotation);
  display.position.copy(monitor.position);
  display.translateZ(0.042);
  const sign = placed(0, 2.036, 0.045, side * 0.16);
  base.add(sign);
  block(sign, dark, 1.707, 0.476, 0.073, 0, 0, 0, 0.025);
  const label = canvasTexture(768, 208);
  const panel = picture(moving, label, 1.671, 0.45, 0, 0, 0);
  panel.rotation.copy(sign.rotation);
  panel.position.copy(sign.position);
  panel.translateZ(0.039);
  const g = (label.image as HTMLCanvasElement).getContext('2d')!;
  let name = '',
    subtitle = '',
    status = '',
    busy: boolean | undefined;
  return {
    screen,
    animate(time: number, current: Desk) {
      animate(time, current.busy, !!current.occupied);
      if (name === current.name && subtitle === current.subtitle && status === current.status && busy === current.busy)
        return false;
      ({ name, subtitle, status, busy } = current);
      const accent = busy ? '#68f5c8' : i < 2 ? '#ff9b86' : '#83c6ff';
      g.fillStyle = '#111e38';
      g.fillRect(0, 0, 768, 208);
      g.fillStyle = accent;
      g.fillRect(0, 0, 13, 208);
      lettering(g, name, 85, 384, 61, 690);
      lettering(g, [subtitle, status].filter(Boolean).join('  ·  '), 48, 389, 157, 702, accent);
      label.needsUpdate = true;
      return true;
    },
  };
}
