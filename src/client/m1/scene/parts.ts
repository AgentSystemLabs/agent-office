import * as THREE from 'three';
import { box } from '../../world/station/kit';
import { mesh, roundedBox } from '../../world/toon';

const finishes = new Map<string, THREE.MeshPhongMaterial>();

export function finish(color: string) {
  let mat = finishes.get(color);
  if (!mat) {
    mat = new THREE.MeshPhongMaterial({ color, specular: '#171a24', shininess: 22 });
    finishes.set(color, mat);
  }
  return mat;
}

export function block(parent: THREE.Object3D, paint: string | THREE.Material, w: number, h: number, d: number,
  x: number, y: number, z: number, radius = 0) {
  const part = mesh(radius ? roundedBox(w, h, d, radius) : box(w, h, d),
    typeof paint === 'string' ? finish(paint) : paint, x, y, z);
  parent.add(part);
  return part;
}

export function picture(parent: THREE.Object3D, map: THREE.Texture, w: number, h: number, x: number, y: number, z: number) {
  const face = mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map }), x, y, z, false);
  parent.add(face);
  return face;
}

export function lettering(g: CanvasRenderingContext2D, text: string, size: number, x: number, y: number,
  width: number, color = '#f6fbff', align: CanvasTextAlign = 'center') {
  g.font = `bold ${size}px "Segoe UI", "Microsoft YaHei", sans-serif`;
  g.textAlign = align;
  g.textBaseline = 'middle';
  g.fillStyle = color;
  g.fillText(text, x, y, width);
}
