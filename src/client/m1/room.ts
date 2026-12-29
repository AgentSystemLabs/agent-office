import * as THREE from 'three';
export type Desk = {
  name: string;
  subtitle: string;
  status: string;
  screen: HTMLCanvasElement;
  busy: boolean;
  occupied?: boolean;
};

export function illuminate(scene: THREE.Scene) {
  const key = new THREE.DirectionalLight('#fff6ec', 1.68);
  key.position.set(2.5, 12, 2);
  key.target.position.z = -2;
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -9, right: 9, bottom: -9, top: 9, near: 1, far: 30 });
  key.shadow.bias = -0.00032;
  key.shadow.normalBias = 0.016;
  key.shadow.radius = 3;
  scene.add(key, key.target, new THREE.HemisphereLight('#f7fbff', '#9eb5ff', 1.92));
  for (const z of [-6.3, -1.6, 2.7]) {
    const panel = new THREE.PointLight('#cfe9ff', 6, 6.2);
    panel.position.set(0, 2.85, z);
    scene.add(panel);
  }
  return key;
}
