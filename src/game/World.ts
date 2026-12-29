import * as THREE from 'three';
import type { DockyardTextures } from './Textures';
import type { MedkitPickup, RampVolume, SolidBox } from './types';

export interface LauncherSite {
  id: string;
  name: string;
  position: THREE.Vector3;
}

export interface WreckCollisionHit {
  normal: THREE.Vector3;
  point: THREE.Vector3;
}

export interface MovementResolution {
  grounded: boolean;
  surface: 'asphalt' | 'metal';
}

const SKY_VERT = `
  varying vec3 vWorldDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SKY_FRAG = `
  uniform float uTime;
  uniform vec3 uSunDir;
  varying vec3 vWorldDir;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p *= 2.04;
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    float h = dir.y;

    // Rich golden-hour twilight gradient
    vec3 zenith = vec3(0.06, 0.09, 0.21);
    vec3 midSky = vec3(0.24, 0.16, 0.34);
    vec3 duskBand = vec3(0.68, 0.28, 0.28);
    vec3 horizon = vec3(0.95, 0.56, 0.26);
    vec3 groundTint = vec3(0.14, 0.12, 0.17);

    vec3 col = mix(horizon, duskBand, smoothstep(-0.02, 0.16, h));
    col = mix(col, midSky, smoothstep(0.12, 0.42, h));
    col = mix(col, zenith, smoothstep(0.36, 0.88, h));
    col = mix(groundTint, col, smoothstep(-0.18, 0.02, h));

    // Low golden sunset sun + Mie atmospheric corona (kept crisp under bloom)
    float sunDot = clamp(dot(dir, normalize(uSunDir)), 0.0, 1.0);
    float sunDotSafe = max(sunDot, 1e-4);
    col += vec3(0.85, 0.38, 0.14) * pow(sunDotSafe, 7.0) * 0.32;
    col += vec3(0.95, 0.62, 0.30) * pow(sunDotSafe, 64.0) * 0.48;
    float sunDisc = smoothstep(0.9974, 0.9990, sunDot);
    col = mix(col, vec3(1.18, 0.90, 0.58), sunDisc);

    // Rich drifting dual-layer dusk clouds lit warm underneath
    if (h > 0.015) {
      vec2 cloudUv = dir.xz / (h + 0.2);
      float c1 = fbm(cloudUv * 0.72 + vec2(uTime * 0.012, -uTime * 0.005));
      float c2 = fbm(cloudUv * 1.55 - vec2(uTime * 0.018, uTime * 0.008));
      float density = smoothstep(0.42, 0.76, c1 * 0.7 + c2 * 0.4);
      density *= smoothstep(0.015, 0.12, h) * (1.0 - smoothstep(0.55, 0.94, h));

      vec3 cloudShadow = vec3(0.13, 0.08, 0.20);
      vec3 cloudLit = vec3(0.95, 0.48, 0.22) + vec3(0.32, 0.15, 0.05) * pow(sunDotSafe, 2.5);
      vec3 cloudCol = mix(cloudShadow, cloudLit, smoothstep(0.34, 0.78, c2 * 0.55 + pow(sunDotSafe, 1.8) * 0.52));
      col = mix(col, cloudCol, density * 0.82);
    }

    // Subtle high-altitude twilight stars
    if (h > 0.28) {
      vec2 starGrid = floor(dir.xz / max(h, 0.05) * 95.0);
      float s = hash(starGrid);
      if (s > 0.996) {
        float twinkle = 0.5 + 0.5 * sin(uTime * 2.4 + s * 60.0);
        col += vec3(0.75, 0.82, 1.0) * smoothstep(0.28, 0.75, h) * twinkle * 0.45;
      }
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

const WATER_VERT = `
  uniform float uTime;
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    float w1 = sin(wp.x * 0.085 + uTime * 1.15) * 0.16;
    float w2 = cos(wp.z * 0.11 - uTime * 0.95) * 0.12;
    wp.y += w1 + w2;
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const WATER_FRAG = `
  uniform float uTime;
  uniform vec3 uSunDir;
  varying vec3 vWorldPos;

  float waveHeight(vec2 p) {
    float a = sin(p.x * 0.19 + uTime * 1.25) * cos(p.y * 0.15 - uTime * 0.85);
    float b = sin(p.x * 0.37 - uTime * 1.55 + p.y * 0.23) * 0.5;
    float c = cos(p.x * 0.73 + p.y * 0.61 + uTime * 2.1) * 0.25;
    return a + b + c;
  }

  void main() {
    vec2 p = vWorldPos.xz;
    float eps = 0.45;
    float hC = waveHeight(p);
    float hX = waveHeight(p + vec2(eps, 0.0));
    float hZ = waveHeight(p + vec2(0.0, eps));
    vec3 N = normalize(vec3((hC - hX) * 0.32, 1.0, (hC - hZ) * 0.32));

    vec3 toCam = cameraPosition - vWorldPos;
    float camLen = length(toCam);
    vec3 V = camLen > 1e-5 ? toCam / camLen : vec3(0.0, 1.0, 0.0);
    vec3 L = normalize(uSunDir);
    vec3 R = reflect(-V, N);

    float ndotv = clamp(dot(N, V), 0.0, 1.0);
    float fresnel = pow(max(1.0 - ndotv, 1e-4), 3.6);
    vec3 deepWater = vec3(0.04, 0.08, 0.14);
    vec3 reflHorizon = vec3(0.76, 0.38, 0.24);
    vec3 reflSky = vec3(0.18, 0.21, 0.36);
    vec3 skyRefl = mix(reflHorizon, reflSky, clamp(R.y * 1.8, 0.0, 1.0));

    vec3 col = mix(deepWater, skyRefl, clamp(fresnel * 0.92 + 0.12, 0.0, 0.92));

    // Glittering golden sun path across water ripples
    float rdotl = max(clamp(dot(R, L), 0.0, 1.0), 1e-4);
    float spec = pow(rdotl, 72.0);
    float broadSpec = pow(rdotl, 10.0);
    col += vec3(1.15, 0.74, 0.36) * spec * 1.35;
    col += vec3(0.85, 0.42, 0.20) * broadSpec * 0.28;

    // Subtle shoreline foam near dock coping edge (z ~ -66, |x| < 68)
    float dNorth = (vWorldPos.z + 67.2) * 0.28;
    float nearNorth = exp(-(dNorth * dNorth)) * step(abs(vWorldPos.x), 71.0);
    float foamNoise = 0.5 + 0.5 * sin(vWorldPos.x * 0.6 + uTime * 2.2 + hC * 3.0);
    col = mix(col, vec3(0.62, 0.58, 0.56), nearNorth * foamNoise * 0.36);

    // Atmospheric distance fog blend toward sunset haze
    float dist = length(vWorldPos.xz - cameraPosition.xz);
    float fogArg = dist * 0.0033;
    float fogF = 1.0 - exp(-(fogArg * fogArg));
    col = mix(col, vec3(0.29, 0.16, 0.22), clamp(fogF, 0.0, 0.92));

    gl_FragColor = vec4(col, 1.0);
  }
`;

export class DockyardWorld {
  public readonly group = new THREE.Group();
  public readonly colliders: SolidBox[] = [];
  public readonly ramps: RampVolume[] = [];
  public readonly raycastMeshes: THREE.Object3D[] = [];
  public readonly launcherSites: LauncherSite[] = [];
  public readonly medkits: MedkitPickup[] = [];

  public readonly craneBaseHoistPos = new THREE.Vector3(-7.4, 1.0, 6.4);
  public readonly craneTopDeckPos = new THREE.Vector3(-4.2, 17.6, 5.2);
  public readonly craneCabInteractPos = new THREE.Vector3(-2.4, 18.6, 3.6);

  public readonly sunDirection = new THREE.Vector3(-0.68, 0.30, -0.66).normalize();
  public skyMaterial!: THREE.ShaderMaterial;

  private readonly stairBeaconMats: THREE.MeshStandardMaterial[] = [];
  private readonly blinkBeacons: Array<{ mat: THREE.MeshBasicMaterial; phase: number }> = [];
  private waterUniforms: { uTime: { value: number }; uSunDir: { value: THREE.Vector3 } } | null = null;
  private skyUniforms: { uTime: { value: number }; uSunDir: { value: THREE.Vector3 } } | null = null;
  private dustPoints: THREE.Points | null = null;
  private dustBaseY: Float32Array | null = null;
  private textures: DockyardTextures;

  constructor(scene: THREE.Scene, textures: DockyardTextures) {
    this.textures = textures;
    scene.add(this.group);

    this.setupAtmosphere(scene);
    this.buildGroundAndHarbor();
    this.buildPerimeterWalls();
    this.buildCoverContainers();
    this.buildLauncherPadsAndMedkits();
    this.buildTowerCraneMastAndStairs();
    this.buildDockyardProps();
    this.buildDistantHarborSilhouettes();
    this.buildYardLights();
    this.buildAtmosphericDust();
  }

  private setupAtmosphere(scene: THREE.Scene): void {
    scene.fog = new THREE.FogExp2(0x3a2132, 0.0036);

    // Custom GLSL Sunset Sky Dome
    this.skyUniforms = {
      uTime: { value: 0 },
      uSunDir: { value: this.sunDirection.clone() },
    };
    this.skyMaterial = new THREE.ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      uniforms: this.skyUniforms,
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
    });
    const skyDome = new THREE.Mesh(new THREE.SphereGeometry(360, 40, 22), this.skyMaterial);
    this.group.add(skyDome);

    // Twilight hemisphere fill
    const hemi = new THREE.HemisphereLight(0xaabef2, 0x704436, 1.38);
    scene.add(hemi);

    // Dramatic low golden sunset directional key light aligned with sky sun disc
    const sun = new THREE.DirectionalLight(0xffb15c, 2.95);
    sun.position.copy(this.sunDirection).multiplyScalar(115);
    sun.castShadow = true;
    sun.shadow.mapSize.width = 2048;
    sun.shadow.mapSize.height = 2048;
    sun.shadow.camera.near = 15;
    sun.shadow.camera.far = 260;
    const d = 80;
    sun.shadow.camera.left = -d;
    sun.shadow.camera.right = d;
    sun.shadow.camera.top = d;
    sun.shadow.camera.bottom = -d;
    sun.shadow.bias = -0.00045;
    scene.add(sun);

    // Cool opposite sky bounce fill
    const fill = new THREE.DirectionalLight(0x88a8eb, 1.05);
    fill.position.set(60, 38, 72);
    scene.add(fill);
  }

  private addSolidBox(
    cx: number,
    cy: number,
    cz: number,
    w: number,
    h: number,
    d: number,
    material: THREE.Material,
    isCover = true,
    castShadow = true
  ): THREE.Mesh {
    const geo = new THREE.BoxGeometry(w, h, d);
    const mesh = new THREE.Mesh(geo, material);
    mesh.position.set(cx, cy, cz);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    this.group.add(mesh);
    this.raycastMeshes.push(mesh);

    this.colliders.push({
      minX: cx - w * 0.5,
      maxX: cx + w * 0.5,
      minY: cy - h * 0.5,
      maxY: cy + h * 0.5,
      minZ: cz - d * 0.5,
      maxZ: cz + d * 0.5,
      isCover,
    });
    return mesh;
  }

  private buildGroundAndHarbor(): void {
    const groundMat = new THREE.MeshStandardMaterial({
      map: this.textures.asphalt.map,
      bumpMap: this.textures.asphalt.bumpMap,
      bumpScale: 0.08,
      roughnessMap: this.textures.asphalt.roughnessMap,
      roughness: 1.0,
      metalness: 0.14,
      envMapIntensity: 1.1,
    });
    const ground = new THREE.Mesh(new THREE.BoxGeometry(132, 2, 132), groundMat);
    ground.position.set(0, -1, 0);
    ground.receiveShadow = true;
    this.group.add(ground);
    this.raycastMeshes.push(ground);

    // Animated GLSL Harbor Water surrounding the north, west, and east piers
    this.waterUniforms = {
      uTime: { value: 0 },
      uSunDir: { value: this.sunDirection.clone() },
    };
    const waterMat = new THREE.ShaderMaterial({
      vertexShader: WATER_VERT,
      fragmentShader: WATER_FRAG,
      uniforms: this.waterUniforms,
    });
    const waterGeo = new THREE.PlaneGeometry(760, 760, 72, 72);
    waterGeo.rotateX(-Math.PI / 2);
    const water = new THREE.Mesh(waterGeo, waterMat);
    water.position.set(0, -2.15, -180);
    this.group.add(water);

    // Dock concrete coping edges on north/west/east sides
    const concreteMat = new THREE.MeshStandardMaterial({
      map: this.textures.concrete.map,
      bumpMap: this.textures.concrete.bumpMap,
      bumpScale: 0.06,
      roughnessMap: this.textures.concrete.roughnessMap,
      roughness: 1.0,
    });
    const edgeN = new THREE.Mesh(new THREE.BoxGeometry(138, 2.8, 3.2), concreteMat);
    edgeN.position.set(0, -0.9, -66.2);
    edgeN.receiveShadow = true;
    this.group.add(edgeN);

    for (const sx of [-1, 1]) {
      const edgeSide = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.8, 136), concreteMat);
      edgeSide.position.set(sx * 66.2, -0.9, 0);
      edgeSide.receiveShadow = true;
      this.group.add(edgeSide);
    }
  }

  private buildPerimeterWalls(): void {
    const wallMat = new THREE.MeshStandardMaterial({
      map: this.textures.concrete.map,
      bumpMap: this.textures.concrete.bumpMap,
      bumpScale: 0.07,
      roughnessMap: this.textures.concrete.roughnessMap,
      roughness: 1.0,
    });
    const hazardMat = new THREE.MeshStandardMaterial({
      map: this.textures.hazard.map,
      bumpMap: this.textures.hazard.bumpMap,
      bumpScale: 0.04,
      roughnessMap: this.textures.hazard.roughnessMap,
      roughness: 1.0,
      metalness: 0.2,
    });

    // Low seawall north overlooking harbor
    this.addSolidBox(0, 1.1, -63.5, 128, 2.2, 2.2, wallMat, true);
    this.addSolidBox(0, 2.35, -63.5, 128, 0.35, 2.4, hazardMat, false, false);

    // South, East, West boundary walls
    this.addSolidBox(0, 2.2, 63.5, 128, 4.4, 2.2, wallMat, true);
    this.addSolidBox(63.5, 2.2, 0, 2.2, 4.4, 128, wallMat, true);
    this.addSolidBox(-63.5, 2.2, 0, 2.2, 4.4, 128, wallMat, true);
  }

  private buildCoverContainers(): void {
    const containerMats = this.textures.containers.map(
      (set) =>
        new THREE.MeshStandardMaterial({
          map: set.map,
          bumpMap: set.bumpMap,
          bumpScale: 0.14,
          roughnessMap: set.roughnessMap,
          roughness: 1.0,
          metalness: 0.42,
          envMapIntensity: 0.9,
        })
    );
    const cornerSteelMat = new THREE.MeshStandardMaterial({
      color: 0x262c35,
      metalness: 0.72,
      roughness: 0.4,
    });
    const concreteMat = new THREE.MeshStandardMaterial({
      map: this.textures.concrete.map,
      bumpMap: this.textures.concrete.bumpMap,
      bumpScale: 0.08,
      roughnessMap: this.textures.concrete.roughnessMap,
      roughness: 1.0,
    });

    const castingGeo = new THREE.BoxGeometry(0.32, 0.32, 0.32);
    const addContainer = (
      x: number,
      y: number,
      z: number,
      rotated90: boolean,
      colorIdx: number
    ): void => {
      const w = rotated90 ? 3.2 : 9.6;
      const h = 3.2;
      const d = rotated90 ? 9.6 : 3.2;
      this.addSolidBox(x, y + h * 0.5, z, w, h, d, containerMats[colorIdx % containerMats.length], true);

      // Decorative 3D corner castings & roof ribs (zero collider change)
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          for (const sy of [0.16, h - 0.16]) {
            const c = new THREE.Mesh(castingGeo, cornerSteelMat);
            c.position.set(x + sx * (w * 0.5 - 0.08), y + sy, z + sz * (d * 0.5 - 0.08));
            this.group.add(c);
          }
        }
      }
      // Subtle locking bar pair on end doors
      const barGeo = new THREE.CylinderGeometry(0.035, 0.035, h - 0.45, 6);
      for (const side of [-0.42, 0.42]) {
        const bar = new THREE.Mesh(barGeo, cornerSteelMat);
        if (rotated90) {
          bar.position.set(x + side, y + h * 0.5, z + d * 0.5 + 0.04);
        } else {
          bar.position.set(x + w * 0.5 + 0.04, y + h * 0.5, z + side);
        }
        this.group.add(bar);
      }
    };

    // 3 Covered Overhead Bridges
    addContainer(-23, 0, -18, true, 0);
    addContainer(-15, 0, -18, true, 1);
    addContainer(-19, 3.2, -18, false, 2);

    addContainer(15, 0, -18, true, 3);
    addContainer(23, 0, -18, true, 0);
    addContainer(19, 3.2, -18, false, 1);

    addContainer(-4.6, 0, 26, true, 2);
    addContainer(4.6, 0, 26, true, 3);
    addContainer(0, 3.2, 26, false, 0);

    // Tactical lane containers
    addContainer(-44, 0, -10, false, 1);
    addContainer(-44, 3.2, -10, false, 2);
    addContainer(-30, 0, 10, true, 3);
    addContainer(-46, 0, 18, true, 0);
    addContainer(-22, 0, 42, false, 1);

    addContainer(44, 0, -10, false, 2);
    addContainer(44, 3.2, -10, false, 0);
    addContainer(30, 0, 10, true, 1);
    addContainer(46, 0, 18, true, 3);
    addContainer(22, 0, 42, false, 2);

    // Perimeter stacked landmark containers
    addContainer(-55, 0, -48, false, 0);
    addContainer(-55, 3.2, -48, false, 3);
    addContainer(54, 0, -48, false, 1);
    addContainer(54, 3.2, -48, false, 2);
    addContainer(54, 0, 50, true, 0);
    addContainer(-54, 0, 50, true, 3);

    // Concrete jersey barriers
    const barriers: Array<[number, number, boolean]> = [
      [-12, 38, false],
      [12, 38, false],
      [-26, 24, true],
      [26, 24, true],
      [-18, -36, false],
      [18, -36, false],
      [0, -30, false],
      [-32, -2, false],
      [32, -2, false],
    ];
    for (const [bx, bz, rot] of barriers) {
      this.addSolidBox(bx, 0.72, bz, rot ? 1.1 : 5.2, 1.44, rot ? 5.2 : 1.1, concreteMat, true);
    }
  }

  private buildLauncherPadsAndMedkits(): void {
    const padMat = new THREE.MeshStandardMaterial({
      map: this.textures.concrete.map,
      bumpMap: this.textures.concrete.bumpMap,
      bumpScale: 0.06,
      roughnessMap: this.textures.concrete.roughnessMap,
      roughness: 1.0,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      map: this.textures.hazard.map,
      bumpMap: this.textures.hazard.bumpMap,
      bumpScale: 0.04,
      roughnessMap: this.textures.hazard.roughnessMap,
      roughness: 1.0,
    });

    const configs: Array<{ id: string; name: string; x: number; z: number; shieldDirX: number; shieldDirZ: number }> = [
      { id: 'nw', name: 'NW PIER LAUNCHER', x: -38, z: -36, shieldDirX: 1, shieldDirZ: 1 },
      { id: 'ne', name: 'NE YARD LAUNCHER', x: 38, z: -36, shieldDirX: -1, shieldDirZ: 1 },
      { id: 'se', name: 'SE LOADING LAUNCHER', x: 38, z: 36, shieldDirX: -1, shieldDirZ: -1 },
      { id: 'sw', name: 'SW CARGO LAUNCHER', x: -38, z: 36, shieldDirX: 1, shieldDirZ: -1 },
    ];

    for (const cfg of configs) {
      this.addSolidBox(cfg.x, 0.16, cfg.z, 7.6, 0.32, 7.6, padMat, false, false);
      const border = new THREE.Mesh(new THREE.BoxGeometry(8.1, 0.12, 8.1), trimMat);
      border.position.set(cfg.x, 0.06, cfg.z);
      border.receiveShadow = true;
      this.group.add(border);

      this.addSolidBox(cfg.x + cfg.shieldDirX * 3.8, 0.95, cfg.z, 0.9, 1.9, 4.4, padMat, true);

      this.launcherSites.push({
        id: cfg.id,
        name: cfg.name,
        position: new THREE.Vector3(cfg.x, 0.32, cfg.z),
      });

      this.spawnMedkit(
        `med-${cfg.id}`,
        new THREE.Vector3(cfg.x + cfg.shieldDirX * 2.4, 0.35, cfg.z - cfg.shieldDirZ * 2.5)
      );
    }

    this.spawnMedkit('med-center', new THREE.Vector3(0, 0.05, 26));
  }

  private spawnMedkit(id: string, pos: THREE.Vector3): void {
    const group = new THREE.Group();
    group.position.copy(pos);

    const boxMat = new THREE.MeshStandardMaterial({
      color: 0xf0f6f2,
      roughness: 0.35,
      metalness: 0.2,
    });
    const crossMat = new THREE.MeshStandardMaterial({
      color: 0x35ff8d,
      emissive: 0x1ee874,
      emissiveIntensity: 1.4,
      roughness: 0.25,
    });

    const base = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.52, 0.72), boxMat);
    base.position.y = 0.28;
    base.castShadow = true;
    group.add(base);

    const cross1 = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.08, 0.15), crossMat);
    cross1.position.y = 0.56;
    group.add(cross1);

    const cross2 = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.08, 0.46), crossMat);
    cross2.position.y = 0.56;
    group.add(cross2);

    this.group.add(group);
    this.medkits.push({
      id,
      position: pos.clone(),
      mesh: group,
      available: true,
      respawnTimer: 0,
    });
  }

  private buildTowerCraneMastAndStairs(): void {
    const steelYellow = new THREE.MeshStandardMaterial({
      color: 0xeaa91d,
      roughness: 0.42,
      metalness: 0.58,
      envMapIntensity: 1.1,
    });
    const steelDark = new THREE.MeshStandardMaterial({
      color: 0x262c36,
      roughness: 0.52,
      metalness: 0.72,
    });
    const gratingMat = new THREE.MeshStandardMaterial({
      map: this.textures.grating.map,
      bumpMap: this.textures.grating.bumpMap,
      bumpScale: 0.08,
      roughnessMap: this.textures.grating.roughnessMap,
      roughness: 1.0,
      metalness: 0.55,
    });
    const concreteMat = new THREE.MeshStandardMaterial({
      map: this.textures.concrete.map,
      bumpMap: this.textures.concrete.bumpMap,
      bumpScale: 0.07,
      roughnessMap: this.textures.concrete.roughnessMap,
      roughness: 1.0,
    });

    this.addSolidBox(0, 0.75, 0, 8.8, 1.5, 8.8, concreteMat, true);

    this.colliders.push({
      minX: -2.2,
      maxX: 2.2,
      minY: 0,
      maxY: 19.2,
      minZ: -2.2,
      maxZ: 2.2,
      isCover: true,
    });

    const mastHeight = 18.6;
    const cornerOffset = 1.95;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const col = new THREE.Mesh(new THREE.BoxGeometry(0.44, mastHeight, 0.44), steelYellow);
        col.position.set(sx * cornerOffset, mastHeight * 0.5 + 0.5, sz * cornerOffset);
        col.castShadow = true;
        col.receiveShadow = true;
        this.group.add(col);
        this.raycastMeshes.push(col);
      }
    }

    const sections = 6;
    const secH = mastHeight / sections;
    for (let i = 0; i < sections; i++) {
      const yBot = 1.0 + i * secH;
      const yMid = yBot + secH * 0.5;
      for (const s of [-1, 1]) {
        const bx = new THREE.Mesh(new THREE.BoxGeometry(cornerOffset * 2, 0.25, 0.25), steelYellow);
        bx.position.set(0, yBot + secH, s * cornerOffset);
        this.group.add(bx);

        const bz = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.25, cornerOffset * 2), steelYellow);
        bz.position.set(s * cornerOffset, yBot + secH, 0);
        this.group.add(bz);

        const diagLen = Math.hypot(cornerOffset * 2, secH);
        const angle = Math.atan2(secH, cornerOffset * 2);

        const d1 = new THREE.Mesh(new THREE.BoxGeometry(diagLen, 0.16, 0.16), steelYellow);
        d1.position.set(0, yMid, s * cornerOffset);
        d1.rotation.z = i % 2 === 0 ? angle : -angle;
        this.group.add(d1);

        const d2 = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, diagLen), steelYellow);
        d2.position.set(s * cornerOffset, yMid, 0);
        d2.rotation.x = i % 2 === 0 ? angle : -angle;
        this.group.add(d2);
      }
    }

    const addRampFlight = (
      minX: number,
      maxX: number,
      minZ: number,
      maxZ: number,
      axis: 'x' | 'z',
      yStart: number,
      yEnd: number
    ): void => {
      this.ramps.push({ minX, maxX, minZ, maxZ, axis, yStart, yEnd });

      const lenX = maxX - minX;
      const lenZ = maxZ - minZ;
      const horizLen = axis === 'x' ? lenX : lenZ;
      const dy = yEnd - yStart;
      const slopeLen = Math.hypot(horizLen, dy);
      const pitch = Math.atan2(dy, horizLen);

      const cx = (minX + maxX) * 0.5;
      const cy = (yStart + yEnd) * 0.5 - 0.14;
      const cz = (minZ + maxZ) * 0.5;

      const geo =
        axis === 'x'
          ? new THREE.BoxGeometry(slopeLen, 0.28, lenZ)
          : new THREE.BoxGeometry(lenX, 0.28, slopeLen);
      const mesh = new THREE.Mesh(geo, gratingMat);
      mesh.position.set(cx, cy, cz);
      if (axis === 'x') mesh.rotation.z = pitch;
      else mesh.rotation.x = -pitch;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      this.raycastMeshes.push(mesh);

      // Glowing outer guide rail strip
      const railMat = new THREE.MeshStandardMaterial({
        color: 0xffc038,
        emissive: 0xff9214,
        emissiveIntensity: 0.45,
        roughness: 0.35,
      });
      this.stairBeaconMats.push(railMat);
      const railGeo =
        axis === 'x'
          ? new THREE.BoxGeometry(slopeLen, 0.12, 0.12)
          : new THREE.BoxGeometry(0.12, 0.12, slopeLen);
      const rail = new THREE.Mesh(railGeo, railMat);
      const railX = axis === 'x' ? cx : cx > 0 ? maxX - 0.1 : minX + 0.1;
      const railZ = axis === 'z' ? cz : cz > 0 ? maxZ - 0.1 : minZ + 0.1;
      rail.position.set(railX, cy + 1.05, railZ);
      if (axis === 'x') rail.rotation.z = pitch;
      else rail.rotation.x = -pitch;
      this.group.add(rail);

      // Vertical handrail stanchions along outer side
      const postCount = 4;
      for (let k = 0; k <= postCount; k++) {
        const t = k / postCount;
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.08, 0.08), steelDark);
        if (axis === 'x') {
          const px = THREE.MathUtils.lerp(minX + 0.2, maxX - 0.2, t);
          const py = THREE.MathUtils.lerp(yStart, yEnd, t) + 0.48;
          post.position.set(px, py, railZ);
        } else {
          const pz = THREE.MathUtils.lerp(minZ + 0.2, maxZ - 0.2, t);
          const py = THREE.MathUtils.lerp(yStart, yEnd, t) + 0.48;
          post.position.set(railX, py, pz);
        }
        this.group.add(post);
      }
    };

    const addLanding = (minX: number, maxX: number, minZ: number, maxZ: number, topY: number): void => {
      const w = maxX - minX;
      const d = maxZ - minZ;
      this.addSolidBox((minX + maxX) * 0.5, topY - 0.18, (minZ + maxZ) * 0.5, w, 0.36, d, gratingMat, false);

      const post = new THREE.Mesh(new THREE.BoxGeometry(0.28, topY, 0.28), steelDark);
      post.position.set(minX < 0 ? minX + 0.2 : maxX - 0.2, topY * 0.5, minZ < 0 ? minZ + 0.2 : maxZ - 0.2);
      this.group.add(post);
    };

    addRampFlight(-5.6, 5.2, 4.8, 7.8, 'x', 0.0, 4.4);
    addLanding(5.0, 8.2, 4.6, 7.8, 4.4);

    addRampFlight(5.2, 8.2, -5.2, 4.8, 'z', 8.8, 4.4);
    addLanding(5.0, 8.2, -8.2, -5.0, 8.8);

    addRampFlight(-5.2, 5.2, -8.2, -5.2, 'x', 13.2, 8.8);
    addLanding(-8.2, -5.0, -8.2, -5.0, 13.2);

    addRampFlight(-8.2, -5.2, -5.2, 4.4, 'z', 13.2, 17.6);
    addLanding(-8.2, -1.8, 3.0, 7.4, 17.6);

    // Express Hydraulic Hoist Console
    const hoistMat = new THREE.MeshStandardMaterial({
      color: 0x262c36,
      metalness: 0.65,
      roughness: 0.36,
    });
    const hoistBox = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.5, 1.1), hoistMat);
    hoistBox.position.set(this.craneBaseHoistPos.x, 0.75, this.craneBaseHoistPos.z);
    hoistBox.castShadow = true;
    this.group.add(hoistBox);

    const hoistBeaconMat = new THREE.MeshStandardMaterial({
      color: 0xffc83b,
      emissive: 0xffa818,
      emissiveIntensity: 0.6,
    });
    this.stairBeaconMats.push(hoistBeaconMat);
    const hoistScreen = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.45, 0.2), hoistBeaconMat);
    hoistScreen.position.set(this.craneBaseHoistPos.x, 1.25, this.craneBaseHoistPos.z + 0.52);
    this.group.add(hoistScreen);

    const hoistGlow = new THREE.PointLight(0xffad28, 3.2, 10);
    hoistGlow.position.set(this.craneBaseHoistPos.x, 2.1, this.craneBaseHoistPos.z);
    this.group.add(hoistGlow);
  }

  private buildDockyardProps(): void {
    const steelDark = new THREE.MeshStandardMaterial({ color: 0x20252d, metalness: 0.7, roughness: 0.42 });
    const drumRed = new THREE.MeshStandardMaterial({ color: 0x8e2c22, metalness: 0.4, roughness: 0.55 });
    const drumBlue = new THREE.MeshStandardMaterial({ color: 0x244f6e, metalness: 0.4, roughness: 0.52 });
    const coneMat = new THREE.MeshStandardMaterial({ color: 0xf0651c, roughness: 0.6 });

    // Mooring bollards along north seawall coping (outside playable wall)
    for (let x = -56; x <= 56; x += 16) {
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.42, 0.75, 8), steelDark);
      base.position.set(x, 0.85, -65.8);
      this.group.add(base);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.36, 0.22, 8), steelDark);
      cap.position.set(x, 1.32, -65.8);
      this.group.add(cap);
    }

    // Small non-blocking fuel drum clusters tucked tightly against perimeter corners
    const drumClusters: Array<[number, number]> = [
      [-60, -28],
      [60, -28],
      [-59, 4],
      [59, 4],
      [-58, 36],
      [58, 36],
    ];
    const drumGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.96, 10);
    for (const [cx, cz] of drumClusters) {
      for (let i = 0; i < 3; i++) {
        const drum = new THREE.Mesh(drumGeo, i % 2 === 0 ? drumRed : drumBlue);
        drum.position.set(cx + (i === 1 ? 0.76 : i === 2 ? 0.35 : 0), 0.48, cz + (i === 2 ? 0.68 : 0));
        drum.castShadow = true;
        drum.receiveShadow = true;
        this.group.add(drum);
      }
    }

    // Caution cones near launcher pad corners
    const coneGeo = new THREE.ConeGeometry(0.2, 0.58, 8);
    const coneCoords: Array<[number, number]> = [
      [-33.5, -31.5],
      [33.5, -31.5],
      [33.5, 31.5],
      [-33.5, 31.5],
      [-8.8, 7.6],
      [-8.8, 4.8],
    ];
    for (const [cx, cz] of coneCoords) {
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.set(cx, 0.29, cz);
      this.group.add(cone);
    }
  }

  private buildDistantHarborSilhouettes(): void {
    const silhouetteMat = new THREE.MeshStandardMaterial({
      color: 0x1b1e28,
      roughness: 0.85,
      metalness: 0.25,
    });
    const hullMat = new THREE.MeshStandardMaterial({
      color: 0x262028,
      roughness: 0.8,
      metalness: 0.3,
    });
    const windowGlow = new THREE.MeshBasicMaterial({ color: 0xffd082 });

    const addRedBeacon = (x: number, y: number, z: number, phase: number) => {
      const mat = new THREE.MeshBasicMaterial({ color: 0xff2f24 });
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.75, 8, 8), mat);
      bulb.position.set(x, y, z);
      this.group.add(bulb);
      this.blinkBeacons.push({ mat, phase });
    };

    // 3 Towering Ship-to-Shore Gantry Cranes along the far north-west / north-east piers
    const gantries: Array<[number, number, number]> = [
      [-92, -125, 0.18],
      [0, -148, 0.0],
      [96, -122, -0.22],
    ];
    for (let i = 0; i < gantries.length; i++) {
      const [gx, gz, rotY] = gantries[i];
      const g = new THREE.Group();
      g.position.set(gx, -2, gz);
      g.rotation.y = rotY;

      for (const sx of [-7, 7]) {
        for (const sz of [-5, 5]) {
          const leg = new THREE.Mesh(new THREE.BoxGeometry(1.6, 46, 1.6), silhouetteMat);
          leg.position.set(sx, 23, sz);
          g.add(leg);
        }
      }
      const bridge = new THREE.Mesh(new THREE.BoxGeometry(18, 2.8, 13), silhouetteMat);
      bridge.position.set(0, 32, 0);
      g.add(bridge);

      const boom = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.6, 62), silhouetteMat);
      boom.position.set(0, 34, 16);
      boom.rotation.x = -0.05;
      g.add(boom);

      const apex = new THREE.Mesh(new THREE.BoxGeometry(2.2, 16, 2.2), silhouetteMat);
      apex.position.set(0, 46, -2);
      g.add(apex);

      // Diagonal stay cables connecting apex tower to boom tip & back
      const frontStayLen = Math.hypot(32, 18);
      const frontStay = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.45, frontStayLen), silhouetteMat);
      frontStay.position.set(0, 43.5, 14);
      frontStay.rotation.x = Math.atan2(18, 32);
      g.add(frontStay);

      const backStayLen = Math.hypot(22, 18);
      const backStay = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.45, backStayLen), silhouetteMat);
      backStay.position.set(0, 43.5, -13);
      backStay.rotation.x = -Math.atan2(18, 22);
      g.add(backStay);

      this.group.add(g);
      addRedBeacon(gx, 52.5, gz, i * 1.4);
    }

    // Moored Cargo Freighter Silhouette in the harbor
    const ship = new THREE.Group();
    ship.position.set(-48, -1.6, -195);
    ship.rotation.y = 0.08;
    const hull = new THREE.Mesh(new THREE.BoxGeometry(92, 12, 22), hullMat);
    hull.position.y = 5;
    ship.add(hull);
    const bow = new THREE.Mesh(new THREE.ConeGeometry(12, 22, 4), hullMat);
    bow.rotation.z = -Math.PI / 2;
    bow.rotation.x = Math.PI / 4;
    bow.position.set(55, 6, 0);
    ship.add(bow);
    const superStruct = new THREE.Mesh(new THREE.BoxGeometry(16, 19, 17), silhouetteMat);
    superStruct.position.set(-30, 19, 0);
    ship.add(superStruct);
    // Warm bridge windows
    for (let w = -5; w <= 5; w += 3.2) {
      const win = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.4, 0.4), windowGlow);
      win.position.set(-22, 24, w);
      win.rotation.y = Math.PI / 2;
      ship.add(win);
    }
    // Stacked cargo blocks on deck
    for (let cx = -12; cx <= 34; cx += 11) {
      const block = new THREE.Mesh(new THREE.BoxGeometry(9.5, 6 + ((cx + 20) % 5), 16), silhouetteMat);
      block.position.set(cx, 14, 0);
      ship.add(block);
    }
    this.group.add(ship);
    addRedBeacon(-78, 28, -195, 2.2);

    // Distant Shoreline Industrial Skyline & Silos
    for (let i = 0; i < 16; i++) {
      const angle = -Math.PI * 0.92 + (i / 15) * Math.PI * 0.84;
      const dist = 235 + (i % 3) * 28;
      const bx = Math.cos(angle) * dist;
      const bz = Math.sin(angle) * dist - 60;
      const bw = 14 + (i % 4) * 8;
      const bh = 16 + ((i * 17) % 34);
      const b = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, 14), silhouetteMat);
      b.position.set(bx, bh * 0.5 - 3, bz);
      this.group.add(b);

      if (i % 3 === 0) {
        const stack = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 2.2, bh + 18, 8), silhouetteMat);
        stack.position.set(bx + 4, (bh + 18) * 0.5 - 3, bz);
        this.group.add(stack);
        addRedBeacon(bx + 4, bh + 15.5, bz, i * 0.7);
      }
      // Subtle distant warm window lights
      for (let wi = 0; wi < 3; wi++) {
        const win = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.0, 0.4), windowGlow);
        win.position.set(bx + (wi - 1) * 4, 6 + ((i + wi) % 4) * 5, bz + 7.2);
        this.group.add(win);
      }
    }
  }

  private buildYardLights(): void {
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x2a303c, metalness: 0.65, roughness: 0.45 });
    const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffe099 });
    const coneMat = new THREE.MeshBasicMaterial({
      color: 0xffc668,
      transparent: true,
      opacity: 0.055,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const coords: Array<[number, number]> = [
      [-52, -26],
      [52, -26],
      [-52, 26],
      [52, 26],
      [-20, 52],
      [20, 52],
    ];
    for (let i = 0; i < coords.length; i++) {
      const [px, pz] = coords[i];
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.28, 11.4, 8), poleMat);
      pole.position.set(px, 5.7, pz);
      pole.castShadow = true;
      this.group.add(pole);

      const arm = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.22, 0.26), poleMat);
      arm.position.set(px + (px < 0 ? 0.6 : -0.6), 11.2, pz);
      this.group.add(arm);

      const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.34, 0.72), bulbMat);
      lamp.position.set(px + (px < 0 ? 1.1 : -1.1), 11.1, pz);
      this.group.add(lamp);

      // Soft downward volumetric light cone
      const cone = new THREE.Mesh(new THREE.ConeGeometry(6.8, 11.5, 16, 1, true), coneMat);
      cone.position.set(px + (px < 0 ? 1.1 : -1.1), 5.3, pz);
      this.group.add(cone);

      // Add real warm pool point lights on 2 key poles for ambient contrast
      if (i === 0 || i === 3) {
        const pl = new THREE.PointLight(0xffbe68, 14, 34, 1.5);
        pl.position.set(px + (px < 0 ? 1.1 : -1.1), 10.2, pz);
        this.group.add(pl);
      }
    }
  }

  private buildAtmosphericDust(): void {
    const count = 420;
    const positions = new Float32Array(count * 3);
    const baseY = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 124;
      const y = 1.2 + Math.random() * 24;
      positions[i * 3 + 1] = y;
      baseY[i] = y;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 124;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      map: this.textures.sprites.flare,
      color: 0xffb866,
      size: 0.36,
      transparent: true,
      opacity: 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.dustPoints = new THREE.Points(geo, mat);
    this.dustBaseY = baseY;
    this.group.add(this.dustPoints);
  }

  public setCraneStairsHighlighted(active: boolean, timeSec: number): void {
    const pulse = active ? 1.45 + Math.sin(timeSec * 7.5) * 0.95 : 0.35;
    for (const mat of this.stairBeaconMats) {
      mat.emissiveIntensity = pulse;
    }
  }

  public update(dt: number, timeSec: number): void {
    if (this.skyUniforms) this.skyUniforms.uTime.value = timeSec;
    if (this.waterUniforms) this.waterUniforms.uTime.value = timeSec;

    for (const mk of this.medkits) {
      if (!mk.available) {
        mk.respawnTimer -= dt;
        if (mk.respawnTimer <= 0) {
          mk.available = true;
          mk.mesh.visible = true;
        }
      } else {
        mk.mesh.rotation.y = timeSec * 1.4;
        mk.mesh.position.y = mk.position.y + Math.sin(timeSec * 3.0) * 0.08;
      }
    }

    for (const b of this.blinkBeacons) {
      const on = Math.sin(timeSec * 3.2 + b.phase) > 0.62;
      b.mat.color.setHex(on ? 0xff4234 : 0x3b1210);
    }

    if (this.dustPoints && this.dustBaseY) {
      const posAttr = this.dustPoints.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < posAttr.count; i++) {
        const y = this.dustBaseY[i] + Math.sin(timeSec * 0.45 + i * 0.7) * 0.8;
        posAttr.setY(i, y);
        let x = posAttr.getX(i) + dt * 0.45;
        if (x > 62) x = -62;
        posAttr.setX(i, x);
      }
      posAttr.needsUpdate = true;
    }
  }

  public resetMedkits(): void {
    for (const mk of this.medkits) {
      mk.available = true;
      mk.respawnTimer = 0;
      mk.mesh.visible = true;
    }
  }

  /**
   * Checks a crashing helicopter fuselage sphere against dockyard containers/walls
   * so mid-air wrecks ricochet dramatically with sparks off structures.
   */
  public getWreckCollision(pos: THREE.Vector3, radius: number): WreckCollisionHit | null {
    for (const box of this.colliders) {
      if (box.maxY < 2.1) continue; // ignore low pads/steps
      const nearestX = Math.max(box.minX, Math.min(pos.x, box.maxX));
      const nearestY = Math.max(box.minY, Math.min(pos.y, box.maxY));
      const nearestZ = Math.max(box.minZ, Math.min(pos.z, box.maxZ));
      const dx = pos.x - nearestX;
      const dy = pos.y - nearestY;
      const dz = pos.z - nearestZ;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < radius * radius) {
        const dist = Math.sqrt(dSq) || 0.001;
        return {
          normal: new THREE.Vector3(dx / dist, dy / dist, dz / dist),
          point: new THREE.Vector3(nearestX, nearestY, nearestZ),
        };
      }
    }
    return null;
  }

  public resolvePlayerMovement(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    radius: number,
    height: number
  ): MovementResolution {
    let grounded = false;
    let surface: 'asphalt' | 'metal' = 'asphalt';

    pos.x = THREE.MathUtils.clamp(pos.x, -61.5, 61.5);
    pos.z = THREE.MathUtils.clamp(pos.z, -61.5, 61.5);

    for (const box of this.colliders) {
      const nearestX = Math.max(box.minX, Math.min(pos.x, box.maxX));
      const nearestZ = Math.max(box.minZ, Math.min(pos.z, box.maxZ));
      const dx = pos.x - nearestX;
      const dz = pos.z - nearestZ;
      const distSq = dx * dx + dz * dz;

      if (distSq >= radius * radius) continue;

      const playerFoot = pos.y;
      const playerHead = pos.y + height;

      if (playerFoot >= box.maxY - 0.02 || playerHead <= box.minY + 0.02) {
        continue;
      }

      const stepHeight = box.maxY - playerFoot;
      if (stepHeight <= 0.58 && vel.y <= 1.2) {
        pos.y = box.maxY;
        vel.y = Math.max(0, vel.y);
        grounded = true;
        if (box.maxY > 1.8) surface = 'metal';
        continue;
      }

      if (playerHead > box.minY && playerFoot < box.minY && vel.y > 0) {
        pos.y = box.minY - height;
        vel.y = 0;
        continue;
      }

      const dist = Math.sqrt(distSq);
      if (dist > 0.0001) {
        const push = radius - dist;
        pos.x += (dx / dist) * push;
        pos.z += (dz / dist) * push;
      } else {
        const penLeft = Math.abs(pos.x - box.minX);
        const penRight = Math.abs(box.maxX - pos.x);
        const penBack = Math.abs(pos.z - box.minZ);
        const penFront = Math.abs(box.maxZ - pos.z);
        const minPen = Math.min(penLeft, penRight, penBack, penFront);
        if (minPen === penLeft) pos.x = box.minX - radius;
        else if (minPen === penRight) pos.x = box.maxX + radius;
        else if (minPen === penBack) pos.z = box.minZ - radius;
        else pos.z = box.maxZ + radius;
      }
    }

    for (const box of this.colliders) {
      if (
        pos.x >= box.minX - radius * 0.7 &&
        pos.x <= box.maxX + radius * 0.7 &&
        pos.z >= box.minZ - radius * 0.7 &&
        pos.z <= box.maxZ + radius * 0.7
      ) {
        if (pos.y <= box.maxY + 0.12 && pos.y >= box.maxY - 0.55 && vel.y <= 0.5) {
          pos.y = box.maxY;
          vel.y = 0;
          grounded = true;
          if (box.maxY > 1.8) surface = 'metal';
        }
      }
    }

    for (const ramp of this.ramps) {
      if (
        pos.x >= ramp.minX - 0.15 &&
        pos.x <= ramp.maxX + 0.15 &&
        pos.z >= ramp.minZ - 0.15 &&
        pos.z <= ramp.maxZ + 0.15
      ) {
        const t =
          ramp.axis === 'x'
            ? THREE.MathUtils.clamp((pos.x - ramp.minX) / (ramp.maxX - ramp.minX), 0, 1)
            : THREE.MathUtils.clamp((pos.z - ramp.minZ) / (ramp.maxZ - ramp.minZ), 0, 1);
        const surfaceY = THREE.MathUtils.lerp(ramp.yStart, ramp.yEnd, t);
        if (pos.y <= surfaceY + 0.45 && pos.y >= surfaceY - 1.1 && vel.y <= 1.5) {
          pos.y = surfaceY;
          vel.y = 0;
          grounded = true;
          surface = 'metal';
        }
      }
    }

    if (pos.y <= 0) {
      pos.y = 0;
      vel.y = 0;
      grounded = true;
      surface = 'asphalt';
    }

    return { grounded, surface };
  }

  public hasLineOfSight(origin: THREE.Vector3, target: THREE.Vector3): boolean {
    const dir = target.clone().sub(origin);
    const dist = dir.length();
    if (dist < 0.01) return true;
    dir.divideScalar(dist);
    const ray = new THREE.Raycaster(origin, dir, 0.2, dist - 0.4);
    const hits = ray.intersectObjects(this.raycastMeshes, false);
    return hits.length === 0;
  }
}
