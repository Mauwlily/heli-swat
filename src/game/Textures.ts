import * as THREE from 'three';

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context for procedural texture.');
  }
  return [canvas, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  repeatX = 1,
  repeatY = 1,
  isColor = true
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.needsUpdate = true;
  return tex;
}

export interface DockyardTextures {
  asphalt: THREE.CanvasTexture;
  concrete: THREE.CanvasTexture;
  hazard: THREE.CanvasTexture;
  gunmetal: THREE.CanvasTexture;
  containers: THREE.CanvasTexture[];
  sky: THREE.CanvasTexture;
  grating: THREE.CanvasTexture;
}

function createAsphaltTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512, 512);
  ctx.fillStyle = '#252932';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle asphalt grain
  for (let i = 0; i < 6500; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    const v = 26 + Math.floor(Math.random() * 28);
    ctx.fillStyle = `rgb(${v},${v + 2},${v + 6})`;
    ctx.fillRect(x, y, 2, 2);
  }

  // Expansion seams
  ctx.strokeStyle = 'rgba(12, 14, 18, 0.55)';
  ctx.lineWidth = 3;
  ctx.strokeRect(2, 2, 508, 508);
  ctx.beginPath();
  ctx.moveTo(256, 0);
  ctx.lineTo(256, 512);
  ctx.moveTo(0, 256);
  ctx.lineTo(512, 256);
  ctx.stroke();

  // Faded industrial bay lines
  ctx.strokeStyle = 'rgba(220, 165, 58, 0.28)';
  ctx.lineWidth = 6;
  ctx.setLineDash([28, 18]);
  ctx.strokeRect(18, 18, 476, 476);
  ctx.setLineDash([]);

  return finalizeTexture(canvas, 16, 16);
}

function createConcreteTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = '#7c818a';
  ctx.fillRect(0, 0, 256, 256);

  for (let i = 0; i < 3200; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const v = 98 + Math.floor(Math.random() * 44);
    ctx.fillStyle = `rgba(${v},${v + 2},${v + 4},0.4)`;
    ctx.fillRect(x, y, 3, 3);
  }

  // Formwork lines
  ctx.strokeStyle = 'rgba(50, 54, 62, 0.35)';
  ctx.lineWidth = 2;
  for (let y = 0; y < 256; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(256, y);
    ctx.stroke();
  }

  return finalizeTexture(canvas, 2, 2);
}

function createHazardTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = '#ebb01e';
  ctx.fillRect(0, 0, 256, 256);

  ctx.fillStyle = '#181a20';
  const stripeW = 36;
  for (let i = -256; i < 512; i += stripeW * 2) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + stripeW, 0);
    ctx.lineTo(i + stripeW - 256, 256);
    ctx.lineTo(i - 256, 256);
    ctx.closePath();
    ctx.fill();
  }

  // Grime overlay
  ctx.fillStyle = 'rgba(20, 14, 10, 0.14)';
  for (let i = 0; i < 500; i++) {
    ctx.fillRect(Math.random() * 256, Math.random() * 256, 4, 4);
  }

  return finalizeTexture(canvas, 2, 1);
}

function createContainerTexture(baseColor: string, darkColor: string, code: string): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512, 256);
  ctx.fillStyle = baseColor;
  ctx.fillRect(0, 0, 512, 256);

  // Corrugated steel vertical ribs
  for (let x = 0; x < 512; x += 16) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
    ctx.fillRect(x, 14, 6, 228);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.11)';
    ctx.fillRect(x + 6, 14, 4, 228);
  }

  // Top & bottom structural beams
  ctx.fillStyle = darkColor;
  ctx.fillRect(0, 0, 512, 16);
  ctx.fillRect(0, 240, 512, 16);
  ctx.fillRect(0, 0, 16, 256);
  ctx.fillRect(496, 0, 16, 256);

  // Weathering rust patches
  for (let i = 0; i < 120; i++) {
    ctx.fillStyle = 'rgba(65, 35, 18, 0.18)';
    ctx.fillRect(Math.random() * 512, Math.random() * 256, 10 + Math.random() * 22, 6 + Math.random() * 14);
  }

  // Stencil dock label
  ctx.fillStyle = 'rgba(245, 242, 232, 0.72)';
  ctx.font = 'bold 28px monospace';
  ctx.fillText(code, 34, 66);
  ctx.fillRect(34, 76, 118, 4);

  return finalizeTexture(canvas, 1, 1);
}

function createGunmetalTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = '#2d333d';
  ctx.fillRect(0, 0, 256, 256);

  // Panel lines
  ctx.strokeStyle = 'rgba(10, 12, 16, 0.7)';
  ctx.lineWidth = 2;
  ctx.strokeRect(4, 4, 248, 248);
  ctx.strokeRect(4, 128, 248, 124);
  ctx.beginPath();
  ctx.moveTo(128, 4);
  ctx.lineTo(128, 252);
  ctx.stroke();

  // Rivets
  ctx.fillStyle = 'rgba(180, 195, 215, 0.25)';
  for (let x = 14; x < 250; x += 24) {
    ctx.fillRect(x, 10, 3, 3);
    ctx.fillRect(x, 134, 3, 3);
    ctx.fillRect(x, 242, 3, 3);
  }

  return finalizeTexture(canvas, 2, 2);
}

function createGratingTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(128, 128);
  ctx.fillStyle = '#3c434f';
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = '#606b7d';
  ctx.lineWidth = 3;
  for (let i = 0; i <= 128; i += 16) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 128);
    ctx.moveTo(0, i);
    ctx.lineTo(128, i);
    ctx.stroke();
  }
  return finalizeTexture(canvas, 3, 3);
}

function createSunsetSkyTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(1024, 512);
  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0.0, '#121833');
  grad.addColorStop(0.28, '#28264f');
  grad.addColorStop(0.47, '#753957');
  grad.addColorStop(0.58, '#c9563c');
  grad.addColorStop(0.66, '#f2923c');
  grad.addColorStop(0.73, '#ffd275');
  grad.addColorStop(0.82, '#5a3b42');
  grad.addColorStop(1.0, '#1c1d28');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1024, 512);

  // Soft sunset sun glow disk near horizon
  const sunX = 220;
  const sunY = 335;
  const sunGrad = ctx.createRadialGradient(sunX, sunY, 8, sunX, sunY, 175);
  sunGrad.addColorStop(0.0, 'rgba(255, 252, 224, 1.0)');
  sunGrad.addColorStop(0.16, 'rgba(255, 210, 115, 0.85)');
  sunGrad.addColorStop(0.45, 'rgba(255, 115, 48, 0.35)');
  sunGrad.addColorStop(1.0, 'rgba(255, 80, 30, 0)');
  ctx.fillStyle = sunGrad;
  ctx.fillRect(0, 140, 1024, 340);

  // Wispy dusk clouds
  for (let i = 0; i < 28; i++) {
    const cx = Math.random() * 1024;
    const cy = 150 + Math.random() * 165;
    const cw = 90 + Math.random() * 200;
    const ch = 8 + Math.random() * 18;
    const cGrad = ctx.createLinearGradient(cx, cy - ch, cx, cy + ch);
    cGrad.addColorStop(0, 'rgba(42, 26, 48, 0.42)');
    cGrad.addColorStop(1, 'rgba(255, 154, 72, 0.32)');
    ctx.fillStyle = cGrad;
    ctx.beginPath();
    ctx.ellipse(cx, cy, cw, ch, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createDockyardTextures(): DockyardTextures {
  return {
    asphalt: createAsphaltTexture(),
    concrete: createConcreteTexture(),
    hazard: createHazardTexture(),
    gunmetal: createGunmetalTexture(),
    grating: createGratingTexture(),
    sky: createSunsetSkyTexture(),
    containers: [
      createContainerTexture('#9d3428', '#682018', 'PORT-09'),
      createContainerTexture('#265b6e', '#173b48', 'HARBOR-4'),
      createContainerTexture('#b96c24', '#7e4614', 'CARGO-12'),
      createContainerTexture('#354863', '#223044', 'IRON-88'),
    ],
  };
}
