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
  isColor = true,
  wrap = true
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 8;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.needsUpdate = true;
  return tex;
}

// Deterministic pseudo-random helper for consistent paired albedo/bump/roughness maps
function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface PbrTextureSet {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

export interface DockyardSprites {
  smokePuff: THREE.CanvasTexture;
  fireball: THREE.CanvasTexture;
  flare: THREE.CanvasTexture;
  sparkStreak: THREE.CanvasTexture;
  scorchDecal: THREE.CanvasTexture;
  glassShard: THREE.CanvasTexture;
}

export interface DockyardTextures {
  asphalt: PbrTextureSet;
  concrete: PbrTextureSet;
  hazard: PbrTextureSet;
  gunmetal: PbrTextureSet;
  grating: PbrTextureSet;
  containers: PbrTextureSet[];
  sky: THREE.CanvasTexture;
  sprites: DockyardSprites;
}

function createAsphaltSet(): PbrTextureSet {
  const size = 512;
  const [cCol, col] = makeCanvas(size, size);
  const [cBump, bump] = makeCanvas(size, size);
  const [cRough, rough] = makeCanvas(size, size);
  const rand = mulberry32(101);

  col.fillStyle = '#252a34';
  col.fillRect(0, 0, size, size);
  bump.fillStyle = '#808080';
  bump.fillRect(0, 0, size, size);
  rough.fillStyle = '#d4d4d4'; // Mostly rough dry asphalt
  rough.fillRect(0, 0, size, size);

  // Fine mineral grain across albedo & bump
  for (let i = 0; i < 12000; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const s = 1 + rand() * 2.2;
    const v = 24 + Math.floor(rand() * 34);
    col.fillStyle = `rgb(${v},${v + 2},${v + 6})`;
    col.fillRect(x, y, s, s);

    const bv = 95 + Math.floor(rand() * 85);
    bump.fillStyle = `rgb(${bv},${bv},${bv})`;
    bump.fillRect(x, y, s, s);
  }

  // Subtle aggregate speckles
  for (let i = 0; i < 450; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 1 + rand() * 2.5;
    col.fillStyle = `rgba(92, 98, 112, ${0.12 + rand() * 0.14})`;
    col.beginPath();
    col.arc(x, y, r, 0, Math.PI * 2);
    col.fill();
  }

  // Damp rain-slick puddles (darker albedo, flat bump, low glossy roughness to reflect sunset & blasts!)
  const puddles = [
    { x: 140, y: 170, rx: 95, ry: 58 },
    { x: 380, y: 340, rx: 110, ry: 68 },
    { x: 340, y: 110, rx: 64, ry: 42 },
  ];
  for (const p of puddles) {
    const cg = col.createRadialGradient(p.x, p.y, 10, p.x, p.y, p.rx);
    cg.addColorStop(0, 'rgba(12, 16, 24, 0.58)');
    cg.addColorStop(0.7, 'rgba(16, 20, 30, 0.32)');
    cg.addColorStop(1, 'rgba(16, 20, 30, 0)');
    col.fillStyle = cg;
    col.save();
    col.translate(p.x, p.y);
    col.scale(1, p.ry / p.rx);
    col.beginPath();
    col.arc(0, 0, p.rx, 0, Math.PI * 2);
    col.fill();
    col.restore();

    const rg = rough.createRadialGradient(p.x, p.y, 8, p.x, p.y, p.rx);
    rg.addColorStop(0, 'rgb(28,28,28)'); // very glossy water film
    rg.addColorStop(0.68, 'rgb(52,52,52)');
    rg.addColorStop(1, 'rgba(212,212,212,0)');
    rough.fillStyle = rg;
    rough.save();
    rough.translate(p.x, p.y);
    rough.scale(1, p.ry / p.rx);
    rough.beginPath();
    rough.arc(0, 0, p.rx, 0, Math.PI * 2);
    rough.fill();
    rough.restore();

    const bg = bump.createRadialGradient(p.x, p.y, 6, p.x, p.y, p.rx);
    bg.addColorStop(0, 'rgb(128,128,128)');
    bg.addColorStop(0.72, 'rgba(128,128,128,0.65)');
    bg.addColorStop(1, 'rgba(128,128,128,0)');
    bump.fillStyle = bg;
    bump.save();
    bump.translate(p.x, p.y);
    bump.scale(1, p.ry / p.rx);
    bump.beginPath();
    bump.arc(0, 0, p.rx, 0, Math.PI * 2);
    bump.fill();
    bump.restore();
  }

  // Faint tire tracks
  col.strokeStyle = 'rgba(14, 15, 19, 0.25)';
  col.lineWidth = 10;
  col.beginPath();
  col.moveTo(0, 224);
  col.bezierCurveTo(180, 218, 320, 240, 512, 232);
  col.stroke();
  col.beginPath();
  col.moveTo(0, 266);
  col.bezierCurveTo(180, 260, 320, 282, 512, 274);
  col.stroke();

  // Expansion seams (recessed in bump)
  col.strokeStyle = 'rgba(10, 12, 16, 0.65)';
  col.lineWidth = 3;
  col.strokeRect(2, 2, size - 4, size - 4);
  col.beginPath();
  col.moveTo(size / 2, 0);
  col.lineTo(size / 2, size);
  col.moveTo(0, size / 2);
  col.lineTo(size, size / 2);
  col.stroke();

  bump.strokeStyle = '#1a1a1a';
  bump.lineWidth = 4;
  bump.strokeRect(2, 2, size - 4, size - 4);
  bump.beginPath();
  bump.moveTo(size / 2, 0);
  bump.lineTo(size / 2, size);
  bump.moveTo(0, size / 2);
  bump.lineTo(size, size / 2);
  bump.stroke();

  // Weathered industrial dock bay lines (subtle so repeating asphalt looks natural)
  col.strokeStyle = 'rgba(222, 168, 62, 0.2)';
  col.lineWidth = 4;
  col.setLineDash([32, 24]);
  col.strokeRect(20, 20, size - 40, size - 40);
  col.setLineDash([]);

  return {
    map: finalizeTexture(cCol, 11, 11, true),
    bumpMap: finalizeTexture(cBump, 11, 11, false),
    roughnessMap: finalizeTexture(cRough, 11, 11, false),
  };
}

function createConcreteSet(): PbrTextureSet {
  const size = 256;
  const [cCol, col] = makeCanvas(size, size);
  const [cBump, bump] = makeCanvas(size, size);
  const [cRough, rough] = makeCanvas(size, size);
  const rand = mulberry32(202);

  col.fillStyle = '#7e838c';
  col.fillRect(0, 0, size, size);
  bump.fillStyle = '#808080';
  bump.fillRect(0, 0, size, size);
  rough.fillStyle = '#dcdcdc';
  rough.fillRect(0, 0, size, size);

  for (let i = 0; i < 4200; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const s = 1.5 + rand() * 2.8;
    const v = 96 + Math.floor(rand() * 48);
    col.fillStyle = `rgba(${v},${v + 2},${v + 4},0.42)`;
    col.fillRect(x, y, s, s);

    const bv = 92 + Math.floor(rand() * 75);
    bump.fillStyle = `rgba(${bv},${bv},${bv},0.55)`;
    bump.fillRect(x, y, s, s);

    const rv = 190 + Math.floor(rand() * 55);
    rough.fillStyle = `rgba(${rv},${rv},${rv},0.4)`;
    rough.fillRect(x, y, s, s);
  }

  // Subtle vertical rain streak weathering
  for (let i = 0; i < 16; i++) {
    const x = rand() * size;
    const w = 4 + rand() * 14;
    const g = col.createLinearGradient(x, 0, x, size);
    g.addColorStop(0, 'rgba(38, 40, 46, 0.24)');
    g.addColorStop(0.55, 'rgba(38, 40, 46, 0.06)');
    g.addColorStop(1, 'rgba(38, 40, 46, 0)');
    col.fillStyle = g;
    col.fillRect(x, 0, w, size);
  }

  // Formwork lines & subtle bolt dimples
  col.strokeStyle = 'rgba(42, 46, 54, 0.24)';
  col.lineWidth = 2;
  bump.strokeStyle = '#505050';
  bump.lineWidth = 2.5;
  for (let y = 0; y < size; y += 64) {
    col.beginPath();
    col.moveTo(0, y);
    col.lineTo(size, y);
    col.stroke();

    bump.beginPath();
    bump.moveTo(0, y);
    bump.lineTo(size, y);
    bump.stroke();

    for (let x = 24; x < size; x += 64) {
      col.fillStyle = 'rgba(34, 36, 42, 0.24)';
      col.beginPath();
      col.arc(x, y + 32, 2.0, 0, Math.PI * 2);
      col.fill();
      bump.fillStyle = '#484848';
      bump.beginPath();
      bump.arc(x, y + 32, 2.2, 0, Math.PI * 2);
      bump.fill();
    }
  }

  return {
    map: finalizeTexture(cCol, 2, 2, true),
    bumpMap: finalizeTexture(cBump, 2, 2, false),
    roughnessMap: finalizeTexture(cRough, 2, 2, false),
  };
}

function createHazardSet(): PbrTextureSet {
  const size = 256;
  const [cCol, col] = makeCanvas(size, size);
  const [cBump, bump] = makeCanvas(size, size);
  const [cRough, rough] = makeCanvas(size, size);
  const rand = mulberry32(303);

  col.fillStyle = '#f0b31e';
  col.fillRect(0, 0, size, size);
  bump.fillStyle = '#929292';
  bump.fillRect(0, 0, size, size);
  rough.fillStyle = '#8e8e8e'; // Semi-gloss painted industrial enamel
  rough.fillRect(0, 0, size, size);

  col.fillStyle = '#1a1c22';
  const stripeW = 36;
  for (let i = -size; i < size * 2; i += stripeW * 2) {
    col.beginPath();
    col.moveTo(i, 0);
    col.lineTo(i + stripeW, 0);
    col.lineTo(i + stripeW - size, size);
    col.lineTo(i - size, size);
    col.closePath();
    col.fill();
  }

  // Scuffs and grime
  for (let i = 0; i < 650; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const s = 2 + rand() * 5;
    col.fillStyle = `rgba(22, 16, 12, ${0.08 + rand() * 0.16})`;
    col.fillRect(x, y, s, s);
    bump.fillStyle = `rgba(${70 + Math.floor(rand() * 80)},${70 + Math.floor(rand() * 80)},${70 + Math.floor(rand() * 80)},0.45)`;
    bump.fillRect(x, y, s, s);
    rough.fillStyle = 'rgba(210, 210, 210, 0.35)';
    rough.fillRect(x, y, s, s);
  }

  return {
    map: finalizeTexture(cCol, 2, 1, true),
    bumpMap: finalizeTexture(cBump, 2, 1, false),
    roughnessMap: finalizeTexture(cRough, 2, 1, false),
  };
}

function createContainerSet(
  baseColor: string,
  darkColor: string,
  code: string,
  seed: number
): PbrTextureSet {
  const w = 512;
  const h = 256;
  const [cCol, col] = makeCanvas(w, h);
  const [cBump, bump] = makeCanvas(w, h);
  const [cRough, rough] = makeCanvas(w, h);
  const rand = mulberry32(seed);

  col.fillStyle = baseColor;
  col.fillRect(0, 0, w, h);
  bump.fillStyle = '#707070';
  bump.fillRect(0, 0, w, h);
  rough.fillStyle = '#9c9c9c'; // Semi-gloss marine paint
  rough.fillRect(0, 0, w, h);

  // Corrugated steel vertical ribs with true height gradient in bump map
  for (let x = 0; x < w; x += 16) {
    col.fillStyle = 'rgba(0, 0, 0, 0.28)';
    col.fillRect(x, 14, 6, 228);
    col.fillStyle = 'rgba(255, 255, 255, 0.13)';
    col.fillRect(x + 6, 14, 5, 228);

    const bg = bump.createLinearGradient(x, 0, x + 16, 0);
    bg.addColorStop(0.0, '#2a2a2a');
    bg.addColorStop(0.32, '#2a2a2a');
    bg.addColorStop(0.45, '#e8e8e8');
    bg.addColorStop(0.82, '#e8e8e8');
    bg.addColorStop(1.0, '#2a2a2a');
    bump.fillStyle = bg;
    bump.fillRect(x, 14, 16, 228);
  }

  // Structural corner beams
  col.fillStyle = darkColor;
  col.fillRect(0, 0, w, 16);
  col.fillRect(0, 240, w, 16);
  col.fillRect(0, 0, 16, h);
  col.fillRect(496, 0, 16, h);

  bump.fillStyle = '#ffffff';
  bump.fillRect(0, 0, w, 16);
  bump.fillRect(0, 240, w, 16);
  bump.fillRect(0, 0, 16, h);
  bump.fillRect(496, 0, 16, h);

  // Edge scratches exposing bare shiny steel
  for (let i = 0; i < 65; i++) {
    const x = rand() * w;
    const y = rand() < 0.5 ? rand() * 20 : 236 + rand() * 20;
    const len = 8 + rand() * 28;
    col.fillStyle = 'rgba(185, 195, 205, 0.35)';
    col.fillRect(x, y, len, 2);
    rough.fillStyle = 'rgba(42, 42, 42, 0.65)';
    rough.fillRect(x, y, len, 2);
  }

  // Matte weathering rust patches (high roughness!)
  for (let i = 0; i < 150; i++) {
    const rx = rand() * w;
    const ry = rand() * h;
    const rw = 8 + rand() * 24;
    const rh = 6 + rand() * 18;
    col.fillStyle = `rgba(${78 + Math.floor(rand() * 32)}, ${38 + Math.floor(rand() * 14)}, 18, ${0.14 + rand() * 0.22})`;
    col.fillRect(rx, ry, rw, rh);
    rough.fillStyle = 'rgba(235, 235, 235, 0.72)';
    rough.fillRect(rx, ry, rw, rh);
    bump.fillStyle = 'rgba(65, 65, 65, 0.25)';
    bump.fillRect(rx, ry, rw, rh);
  }

  // Stencil dock label & maritime hazard placard
  col.fillStyle = 'rgba(248, 244, 232, 0.8)';
  col.font = 'bold 30px monospace';
  col.fillText(code, 34, 66);
  col.fillRect(34, 76, 128, 4);
  col.font = 'bold 14px monospace';
  col.fillText('MAX GROSS 30,480 KG', 34, 98);

  // Small warning diamond placard
  col.save();
  col.translate(446, 56);
  col.rotate(Math.PI / 4);
  col.fillStyle = '#e89d24';
  col.fillRect(-16, -16, 32, 32);
  col.strokeStyle = '#181a20';
  col.lineWidth = 3;
  col.strokeRect(-14, -14, 28, 28);
  col.restore();

  return {
    map: finalizeTexture(cCol, 1, 1, true),
    bumpMap: finalizeTexture(cBump, 1, 1, false),
    roughnessMap: finalizeTexture(cRough, 1, 1, false),
  };
}

function createGunmetalSet(): PbrTextureSet {
  const size = 256;
  const [cCol, col] = makeCanvas(size, size);
  const [cBump, bump] = makeCanvas(size, size);
  const [cRough, rough] = makeCanvas(size, size);
  const rand = mulberry32(505);

  col.fillStyle = '#333a46';
  col.fillRect(0, 0, size, size);
  bump.fillStyle = '#909090';
  bump.fillRect(0, 0, size, size);
  rough.fillStyle = '#787878';
  rough.fillRect(0, 0, size, size);

  // Brushed directional grain
  for (let i = 0; i < 650; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 14 + rand() * 54;
    col.fillStyle = `rgba(${rand() > 0.5 ? 255 : 0},${rand() > 0.5 ? 255 : 0},${rand() > 0.5 ? 255 : 0},0.035)`;
    col.fillRect(x, y, len, 1);
    const rv = 90 + Math.floor(rand() * 65);
    rough.fillStyle = `rgba(${rv},${rv},${rv},0.28)`;
    rough.fillRect(x, y, len, 1.5);
  }

  // Armor panel seams
  const drawSeam = (fn: (ctx: CanvasRenderingContext2D) => void) => {
    col.strokeStyle = 'rgba(10, 12, 16, 0.78)';
    col.lineWidth = 2.5;
    fn(col);
    bump.strokeStyle = '#181818';
    bump.lineWidth = 3.5;
    fn(bump);
    rough.strokeStyle = '#d8d8d8';
    rough.lineWidth = 4;
    fn(rough);
  };
  drawSeam((c) => {
    c.strokeRect(4, 4, 248, 248);
    c.beginPath();
    c.moveTo(4, 128);
    c.lineTo(252, 128);
    c.moveTo(128, 4);
    c.lineTo(128, 252);
    c.stroke();
  });

  // Bright metallic worn bevel next to seams
  col.strokeStyle = 'rgba(175, 192, 215, 0.22)';
  col.lineWidth = 1.2;
  col.strokeRect(7, 7, 242, 242);

  // Raised rivets
  for (let x = 16; x < 248; x += 22) {
    for (const ry of [12, 120, 136, 244]) {
      col.fillStyle = 'rgba(195, 210, 228, 0.34)';
      col.fillRect(x, ry, 3, 3);
      bump.fillStyle = '#f2f2f2';
      bump.fillRect(x, ry, 3.5, 3.5);
      rough.fillStyle = '#383838';
      rough.fillRect(x, ry, 3, 3);
    }
  }

  return {
    map: finalizeTexture(cCol, 2, 2, true),
    bumpMap: finalizeTexture(cBump, 2, 2, false),
    roughnessMap: finalizeTexture(cRough, 2, 2, false),
  };
}

function createGratingSet(): PbrTextureSet {
  const size = 128;
  const [cCol, col] = makeCanvas(size, size);
  const [cBump, bump] = makeCanvas(size, size);
  const [cRough, rough] = makeCanvas(size, size);

  col.fillStyle = '#252b34';
  col.fillRect(0, 0, size, size);
  bump.fillStyle = '#1c1c1c';
  bump.fillRect(0, 0, size, size);
  rough.fillStyle = '#c8c8c8';
  rough.fillRect(0, 0, size, size);

  for (let i = 0; i <= size; i += 16) {
    col.strokeStyle = '#6c778b';
    col.lineWidth = 3.5;
    col.beginPath();
    col.moveTo(i, 0);
    col.lineTo(i, size);
    col.moveTo(0, i);
    col.lineTo(size, i);
    col.stroke();

    bump.strokeStyle = '#f0f0f0';
    bump.lineWidth = 4;
    bump.beginPath();
    bump.moveTo(i, 0);
    bump.lineTo(i, size);
    bump.moveTo(0, i);
    bump.lineTo(size, i);
    bump.stroke();

    rough.strokeStyle = '#5c5c5c';
    rough.lineWidth = 3;
    rough.beginPath();
    rough.moveTo(i, 0);
    rough.lineTo(i, size);
    rough.moveTo(0, i);
    rough.lineTo(size, i);
    rough.stroke();
  }

  return {
    map: finalizeTexture(cCol, 3, 3, true),
    bumpMap: finalizeTexture(cBump, 3, 3, false),
    roughnessMap: finalizeTexture(cRough, 3, 3, false),
  };
}

function createSunsetSkyTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(1024, 512);
  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0.0, '#101634');
  grad.addColorStop(0.26, '#272352');
  grad.addColorStop(0.45, '#7f3758');
  grad.addColorStop(0.57, '#d45a38');
  grad.addColorStop(0.65, '#f6983b');
  grad.addColorStop(0.73, '#ffd982');
  grad.addColorStop(0.84, '#59363e');
  grad.addColorStop(1.0, '#1c1d2a');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1024, 512);

  const sunGrad = ctx.createRadialGradient(220, 330, 8, 220, 330, 210);
  sunGrad.addColorStop(0.0, 'rgba(255, 252, 225, 1.0)');
  sunGrad.addColorStop(0.2, 'rgba(255, 210, 120, 0.85)');
  sunGrad.addColorStop(0.52, 'rgba(255, 118, 46, 0.34)');
  sunGrad.addColorStop(1.0, 'rgba(255, 70, 24, 0)');
  ctx.fillStyle = sunGrad;
  ctx.fillRect(0, 100, 1024, 380);

  return finalizeTexture(canvas, 1, 1, true, false);
}

function createSmokePuffTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);
  ctx.clearRect(0, 0, 256, 256);
  const rand = mulberry32(901);

  // Overlapping soft multi-lobe cloud puffs so silhouettes feel organic & volumetric
  for (let i = 0; i < 16; i++) {
    const angle = (i / 16) * Math.PI * 2 + rand() * 0.4;
    const dist = i < 4 ? rand() * 18 : 22 + rand() * 34;
    const cx = 128 + Math.cos(angle) * dist;
    const cy = 128 + Math.sin(angle) * dist;
    const r = 46 + rand() * 32;
    const g = ctx.createRadialGradient(cx, cy, r * 0.08, cx, cy, r);
    g.addColorStop(0, 'rgba(255, 255, 255, 0.42)');
    g.addColorStop(0.5, 'rgba(235, 235, 240, 0.22)');
    g.addColorStop(1, 'rgba(220, 220, 228, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  return finalizeTexture(canvas, 1, 1, true, false);
}

function createFireballTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);
  ctx.clearRect(0, 0, 256, 256);
  const rand = mulberry32(902);

  // Outer ember billow
  for (let i = 0; i < 10; i++) {
    const angle = rand() * Math.PI * 2;
    const dist = rand() * 36;
    const cx = 128 + Math.cos(angle) * dist;
    const cy = 128 + Math.sin(angle) * dist;
    const r = 58 + rand() * 34;
    const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, r);
    g.addColorStop(0, 'rgba(255, 235, 165, 0.65)');
    g.addColorStop(0.38, 'rgba(255, 132, 28, 0.48)');
    g.addColorStop(0.75, 'rgba(180, 38, 12, 0.18)');
    g.addColorStop(1, 'rgba(60, 12, 4, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Hot incandescent center
  const core = ctx.createRadialGradient(128, 128, 4, 128, 128, 72);
  core.addColorStop(0, 'rgba(255, 255, 240, 1.0)');
  core.addColorStop(0.32, 'rgba(255, 214, 108, 0.85)');
  core.addColorStop(0.7, 'rgba(255, 92, 18, 0.35)');
  core.addColorStop(1, 'rgba(255, 40, 0, 0)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(128, 128, 72, 0, Math.PI * 2);
  ctx.fill();

  return finalizeTexture(canvas, 1, 1, true, false);
}

function createFlareTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);
  ctx.clearRect(0, 0, 256, 256);

  const g = ctx.createRadialGradient(128, 128, 2, 128, 128, 124);
  g.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  g.addColorStop(0.14, 'rgba(255, 245, 210, 0.88)');
  g.addColorStop(0.36, 'rgba(255, 185, 96, 0.35)');
  g.addColorStop(0.7, 'rgba(255, 110, 40, 0.08)');
  g.addColorStop(1.0, 'rgba(255, 80, 20, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);

  return finalizeTexture(canvas, 1, 1, true, false);
}

function createSparkStreakTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(128, 32);
  ctx.clearRect(0, 0, 128, 32);

  const g = ctx.createLinearGradient(0, 16, 128, 16);
  g.addColorStop(0, 'rgba(255, 110, 20, 0)');
  g.addColorStop(0.35, 'rgba(255, 185, 65, 0.65)');
  g.addColorStop(0.85, 'rgba(255, 252, 224, 1.0)');
  g.addColorStop(1, 'rgba(255, 255, 255, 0)');

  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(64, 16, 62, 7.5, 0, 0, Math.PI * 2);
  ctx.fill();

  return finalizeTexture(canvas, 1, 1, true, false);
}

function createScorchDecalTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);
  ctx.clearRect(0, 0, 256, 256);
  const rand = mulberry32(903);

  // Soft charred soot base
  const g = ctx.createRadialGradient(128, 128, 12, 128, 128, 118);
  g.addColorStop(0, 'rgba(10, 8, 8, 0.96)');
  g.addColorStop(0.45, 'rgba(18, 14, 12, 0.84)');
  g.addColorStop(0.75, 'rgba(26, 22, 20, 0.36)');
  g.addColorStop(1, 'rgba(20, 18, 16, 0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(128, 128, 118, 0, Math.PI * 2);
  ctx.fill();

  // Radial blast soot streaks
  ctx.strokeStyle = 'rgba(12, 10, 9, 0.65)';
  for (let i = 0; i < 24; i++) {
    const a = rand() * Math.PI * 2;
    const len = 68 + rand() * 54;
    ctx.lineWidth = 3 + rand() * 7;
    ctx.beginPath();
    ctx.moveTo(128 + Math.cos(a) * 18, 128 + Math.sin(a) * 18);
    ctx.lineTo(128 + Math.cos(a) * len, 128 + Math.sin(a) * len);
    ctx.stroke();
  }

  return finalizeTexture(canvas, 1, 1, true, false);
}

function createGlassShardTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(64, 64);
  ctx.clearRect(0, 0, 64, 64);
  ctx.fillStyle = 'rgba(180, 225, 255, 0.72)';
  ctx.beginPath();
  ctx.moveTo(8, 12);
  ctx.lineTo(58, 22);
  ctx.lineTo(36, 58);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 240, 210, 0.9)';
  ctx.lineWidth = 2;
  ctx.stroke();
  return finalizeTexture(canvas, 1, 1, true, false);
}

export class CraneDashDisplay {
  public readonly texture: THREE.CanvasTexture;
  private readonly ctx: CanvasRenderingContext2D;

  constructor() {
    const [canvas, ctx] = makeCanvas(512, 192);
    this.ctx = ctx;
    this.texture = finalizeTexture(canvas, 1, 1, true, false);
    this.update(0, 0, 0, 0, false, false, false, false, 0);
  }

  public update(
    momentumFrac: number,
    tipSpeedKmh: number,
    angularVelocity: number,
    heliRelYaw: number,
    inRange: boolean,
    occupied: boolean,
    braking: boolean,
    fullThrottle: boolean,
    timeSec: number
  ): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#0c1012';
    ctx.fillRect(0, 0, 512, 192);

    // Subtle rugged CRT amber/olive scan grid
    ctx.strokeStyle = 'rgba(214, 154, 48, 0.13)';
    ctx.lineWidth = 1;
    for (let x = 0; x < 512; x += 32) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 192);
      ctx.stroke();
    }
    for (let y = 0; y < 192; y += 32) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(512, y);
      ctx.stroke();
    }

    const lethalFrac = 21 / (1.56 * 24); // ~0.56
    const isLethal = momentumFrac >= lethalFrac;

    // Left: circular industrial slew-arc radar
    const rx = 102;
    const ry = 96;
    const rr = 68;
    ctx.strokeStyle = inRange ? '#68c982' : '#c98e2b';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(rx, ry, rr, 0, Math.PI * 2);
    ctx.stroke();

    // Inner range reference ring
    ctx.strokeStyle = 'rgba(201, 142, 43, 0.25)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(rx, ry, rr * 0.52, 0, Math.PI * 2);
    ctx.stroke();

    // Dynamic angular velocity sweep arc showing live rotational momentum
    if (Math.abs(angularVelocity) > 0.08) {
      const sweepSpan = Math.min(Math.PI * 0.75, Math.abs(angularVelocity) * 0.95);
      const startA = -Math.PI / 2;
      const endA = angularVelocity > 0 ? startA - sweepSpan : startA + sweepSpan;
      ctx.strokeStyle = isLethal ? '#68e292' : '#e09a32';
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.arc(rx, ry, rr - 10, startA, endA, angularVelocity > 0);
      ctx.stroke();
    }

    // Boom forward line (top) & rear counterweight stub
    ctx.strokeStyle = '#d9b566';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(rx, ry + rr * 0.38);
    ctx.lineTo(rx, ry - rr + 6);
    ctx.stroke();

    // Heli target bearing blip
    const bx = rx + Math.sin(-heliRelYaw) * (rr * 0.72);
    const by = ry - Math.cos(-heliRelYaw) * (rr * 0.72);
    const blink = Math.sin(timeSec * 10) > 0;
    ctx.fillStyle = inRange ? (blink ? '#e84632' : '#e0922e') : '#d96b45';
    ctx.beginPath();
    ctx.arc(bx, by, 6.5, 0, Math.PI * 2);
    ctx.fill();

    // Right: Slew Momentum & Tip Speed industrial instrumentation
    ctx.fillStyle = '#d9a441';
    ctx.font = 'bold 19px monospace';
    ctx.fillText('SLEW MOMENTUM // JIB TIP', 204, 42);

    const barX = 204;
    const barY = 56;
    const barW = 280;
    const barH = 36;
    ctx.fillStyle = '#171c1f';
    ctx.fillRect(barX, barY, barW, barH);

    // Subtle lethal mass zone shading
    const lethalX = barX + Math.round(barW * lethalFrac);
    ctx.fillStyle = 'rgba(104, 201, 130, 0.14)';
    ctx.fillRect(lethalX, barY + 2, barX + barW - lethalX - 2, barH - 4);

    // Momentum fill bar (grounded amber -> emerald when lethal -> burnt crimson at redline)
    ctx.fillStyle = braking
      ? '#c94332'
      : momentumFrac >= 0.88
        ? '#e8782c'
        : isLethal
          ? '#58c97a'
          : '#c98e2b';
    ctx.fillRect(barX + 3, barY + 3, Math.max(0, (barW - 6) * Math.min(1, momentumFrac)), barH - 6);

    // Lethal threshold vertical notch
    ctx.strokeStyle = '#e8dec8';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(lethalX, barY - 3);
    ctx.lineTo(lethalX, barY + barH + 3);
    ctx.stroke();

    ctx.strokeStyle = braking ? '#d94836' : '#a87c32';
    ctx.lineWidth = 2;
    ctx.strokeRect(barX, barY, barW, barH);

    ctx.fillStyle = 'rgba(232, 222, 200, 0.78)';
    ctx.font = 'bold 12px monospace';
    ctx.fillText('LETHAL MASS', lethalX - 38, barY + barH + 15);

    // Status line
    ctx.font = 'bold 21px monospace';
    if (!occupied) {
      ctx.fillStyle = '#7e8c96';
      ctx.fillText('STANDBY // SLEW LOCKED', 204, 146);
    } else if (braking) {
      ctx.fillStyle = '#e8523e';
      ctx.fillText('SLEW BRAKE ENGAGED', 204, 146);
    } else if (isLethal && inRange) {
      ctx.fillStyle = '#68e292';
      ctx.fillText('LETHAL MASS — INTERCEPT!', 204, 146);
    } else if (fullThrottle) {
      ctx.fillStyle = '#e89b38';
      ctx.fillText('GOVERNOR BYPASS // FULL', 204, 146);
    } else {
      ctx.fillStyle = '#d9a441';
      ctx.fillText('WIND UP ARC FOR IMPACT', 204, 146);
    }

    const dirTxt =
      Math.abs(angularVelocity) < 0.08 ? 'IDLE' : angularVelocity > 0 ? 'CCW <<<' : '>>> CW';
    ctx.fillStyle = 'rgba(222, 196, 138, 0.85)';
    ctx.font = 'bold 16px monospace';
    ctx.fillText(`TIP: ${String(Math.round(tipSpeedKmh)).padStart(3, ' ')} KM/H   [${dirTxt}]`, 204, 175);

    this.texture.needsUpdate = true;
  }
}

export function createDockyardTextures(): DockyardTextures {
  return {
    asphalt: createAsphaltSet(),
    concrete: createConcreteSet(),
    hazard: createHazardSet(),
    gunmetal: createGunmetalSet(),
    grating: createGratingSet(),
    sky: createSunsetSkyTexture(),
    containers: [
      createContainerSet('#a43528', '#681f17', 'PORT-09', 401),
      createContainerSet('#245d72', '#163b48', 'HARBOR-4', 402),
      createContainerSet('#bf6f22', '#7d4512', 'CARGO-12', 403),
      createContainerSet('#344966', '#213046', 'IRON-88', 404),
    ],
    sprites: {
      smokePuff: createSmokePuffTexture(),
      fireball: createFireballTexture(),
      flare: createFlareTexture(),
      sparkStreak: createSparkStreakTexture(),
      scorchDecal: createScorchDecalTexture(),
      glassShard: createGlassShardTexture(),
    },
  };
}
