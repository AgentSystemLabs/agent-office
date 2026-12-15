import { BoxGeometry, Color, Float32BufferAttribute, InstancedMesh, MeshBasicMaterial, Object3D, OrthographicCamera, Scene, Vector3, WebGLRenderer } from 'three';
import type { MapPlan } from '../../../shared/maps';
import type { Box } from './layout';

type Bounds = MapPlan['bounds'];

/** One static instanced draw. Face tints give depth without lighting, shadow maps or postprocessing. */
export class IsometricScene {
  private readonly renderer: WebGLRenderer;
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10000);
  private readonly scene = new Scene();
  private readonly geometry = new BoxGeometry();
  private readonly material = new MeshBasicMaterial({ vertexColors: true });
  private readonly point = new Vector3();
  private mesh?: InstancedMesh;
  private width = 1;
  private height = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, alpha: true, antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(1);
    this.renderer.setClearColor(0, 0);
    const shades = [0.79, 0.69, 1, 0.48, 0.88, 0.76];
    this.geometry.setAttribute('color', new Float32BufferAttribute(shades.flatMap((v) => Array<number>(12).fill(v)), 3));
  }

  layout(boxes: readonly Box[]) {
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.dispose();
    }
    const mesh = new InstancedMesh(this.geometry, this.material, boxes.length);
    const transform = new Object3D();
    const color = new Color();
    for (const [i, box] of boxes.entries()) {
      transform.position.set(box.x, box.y, box.z);
      transform.rotation.set(0, box.angle, 0);
      transform.scale.set(box.width, box.height, box.depth);
      transform.updateMatrix();
      mesh.setMatrixAt(i, transform.matrix);
      mesh.setColorAt(i, color.set(box.color));
    }
    this.scene.add(mesh);
    this.mesh = mesh;
  }

  resize(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.renderer.setSize(width, height, false);
  }

  draw(bounds: Bounds, zoom: number, panX: number, panY: number) {
    const { minX, maxX, minZ, maxZ } = bounds;
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const distance = Math.max(maxX - minX, maxZ - minZ, 12);
    this.camera.position.set(cx + distance, distance, cz + distance);
    this.camera.far = distance * 8;
    this.camera.lookAt(cx, 0, cz);
    this.camera.updateMatrixWorld();

    const corners = [minX, maxX].flatMap((x) => [minZ, maxZ].flatMap((z) => [-0.9, 1.55].map((y) =>
      new Vector3(x, y, z).applyMatrix4(this.camera.matrixWorldInverse))));
    const left = Math.min(...corners.map((p) => p.x));
    const right = Math.max(...corners.map((p) => p.x));
    const bottom = Math.min(...corners.map((p) => p.y));
    const top = Math.max(...corners.map((p) => p.y));
    const margin = 0.86;
    const unitsPerPixel = Math.max((right - left) / this.width, (top - bottom) / this.height) / (margin * zoom);
    const centerX = (left + right) / 2 - panX * unitsPerPixel;
    const centerY = (top + bottom) / 2 + panY * unitsPerPixel;
    const halfW = this.width * unitsPerPixel / 2;
    const halfH = this.height * unitsPerPixel / 2;
    this.camera.left = centerX - halfW;
    this.camera.right = centerX + halfW;
    this.camera.bottom = centerY - halfH;
    this.camera.top = centerY + halfH;
    this.camera.updateProjectionMatrix();
    this.renderer.render(this.scene, this.camera);
  }

  screen(x: number, y: number, z: number) {
    const p = this.point.set(x, y, z).project(this.camera);
    return { x: (p.x + 1) * this.width / 2, y: (1 - p.y) * this.height / 2 };
  }
}
