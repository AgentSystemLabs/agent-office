import * as THREE from 'three';
import { lit } from '../../world/station/kit';
import { mesh, mergeByMaterial } from '../../world/toon';
import { block, finish } from './parts';

function glove(side: number) {
  const glove = new THREE.Group();
  const fabric = finish('#455f86');
  const palm = mesh(new THREE.SphereGeometry(0.163, 24, 16), fabric);
  palm.scale.set(1.09, 1.21, 0.61);
  glove.add(palm);
  for (const [i, length] of [0.13, 0.177, 0.19, 0.16].entries()) {
    const finger = mesh(new THREE.CapsuleGeometry(0.044, length, 7, 12), fabric,
      (i - 1.5) * 0.082 * side, 0.115 + length / 2, -0.008);
    finger.rotation.set(-0.27, 0, side * (1.5 - i) * 0.058);
    glove.add(finger);
  }
  const thumb = mesh(new THREE.CapsuleGeometry(0.055, 0.13, 8, 14), fabric, -0.135 * side, 0.058, 0.068);
  thumb.rotation.set(-0.2, 0, side * 0.54);
  glove.add(thumb);
  for (const [y, radius, h, color] of [[-0.375, 0.185, 0.34, '#354669'],
    [-0.186, 0.166, 0.105, '#1e304c'], [-0.132, 0.155, 0.016, '#eff3ff']] as const) {
    const band = mesh(new THREE.CylinderGeometry(radius * 0.95, radius, h, 24), finish(color), 0, y, 0);
    band.scale.z = 0.8;
    glove.add(band);
  }
  block(glove, '#0e223b', 0.159, 0.075, 0.037, 0, -0.187, 0.12, 0.018);
  block(glove, lit('#8fdfff'), 0.097, 0.015, 0.006, 0, -0.186, 0.14);
  return mergeByMaterial(glove);
}

// Like world/hands, render in camera space after clearing depth so nearby desks cannot cut off fingers.
export function hands() {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 6);
  camera.position.z = 3;
  const light = new THREE.DirectionalLight('#d5efff', 2.1);
  light.position.set(-0.25, 1, 0.4);
  const left = glove(-1), right = glove(1);
  scene.add(left, right, light, new THREE.HemisphereLight('#f8fcff', '#758dd9', 2.3));
  return {
    scene, camera,
    pose(aspect: number, time: number, stride: number) {
      if (aspect !== camera.right) {
        camera.left = -aspect;
        camera.right = aspect;
        camera.updateProjectionMatrix();
      }
      for (const side of [-1, 1]) {
        const hand = side < 0 ? left : right;
        const scale = Math.min(1, aspect);
        hand.scale.setScalar(scale);
        hand.rotation.set(-0.31, -side * 0.58, side * 0.71);
        hand.position.set(side * aspect * 0.523, -0.934 + side * stride + Math.sin(time * 1.8 + side) * 0.01, 0);
      }
    },
  };
}
