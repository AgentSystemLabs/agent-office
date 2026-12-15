/** Procedural canvas textures for the Dubai night world: no image files, so nothing extra ships. */
import * as THREE from 'three';

function canvasTexture(size: [number, number], draw: (g: CanvasRenderingContext2D) => void, repeat: [number, number]): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = size[0];
  c.height = size[1];
  const g = c.getContext('2d');
  if (g) draw(g);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat[0], repeat[1]);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Wood deck: planks with colour variation and grain. */
export function deckTexture(): THREE.CanvasTexture {
  return canvasTexture(
    [512, 512],
    (g) => {
      const tones = ['#9c6f45', '#a87a4e', '#8e6440', '#b08255'];
      for (let i = 0; i < 8; i++) {
        g.fillStyle = tones[i % tones.length];
        g.fillRect(0, i * 64, 512, 64);
        for (let k = 0; k < 24; k++) {
          g.strokeStyle = `rgba(60,36,20,${0.08 + Math.random() * 0.1})`;
          const y = i * 64 + Math.random() * 64;
          g.beginPath();
          g.moveTo(0, y);
          g.bezierCurveTo(128, y + (Math.random() - 0.5) * 10, 384, y + (Math.random() - 0.5) * 10, 512, y);
          g.stroke();
        }
        g.fillStyle = 'rgba(30,18,10,0.5)';
        g.fillRect(0, i * 64, 512, 2);
      }
    },
    [4, 4],
  );
}

/** Large stone tiles with soft grout, for the pool rim and terrace. */
export function stoneTexture(): THREE.CanvasTexture {
  return canvasTexture(
    [512, 512],
    (g) => {
      g.fillStyle = '#d9d2c5';
      g.fillRect(0, 0, 512, 512);
      for (let y = 0; y < 2; y++) {
        for (let x = 0; x < 2; x++) {
          const shade = 215 + Math.round(Math.random() * 14);
          g.fillStyle = `rgb(${shade},${shade - 6},${shade - 14})`;
          g.fillRect(x * 256 + 4, y * 256 + 4, 248, 248);
        }
      }
      g.fillStyle = 'rgba(120,110,95,0.35)';
      for (let i = 0; i <= 2; i++) {
        g.fillRect(i * 256 - 2, 0, 4, 512);
        g.fillRect(0, i * 256 - 2, 512, 4);
      }
    },
    [3, 3],
  );
}

/** Cream plaster with faint mottling, for the facade. */
export function plasterTexture(): THREE.CanvasTexture {
  return canvasTexture(
    [256, 256],
    (g) => {
      g.fillStyle = '#efe6d6';
      g.fillRect(0, 0, 256, 256);
      for (let i = 0; i < 1200; i++) {
        const v = Math.round(Math.random() * 20);
        g.fillStyle = `rgba(${120 + v},${110 + v},${95 + v},0.04)`;
        g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
      }
    },
    [4, 2],
  );
}
