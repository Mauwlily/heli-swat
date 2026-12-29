import * as THREE from 'three';
import type { DockyardTextures } from './Textures';
import type { MedkitPickup, RampVolume, SolidBox } from './types';

export interface LauncherSite {
  id: string;
  name: string;
  position: THREE.Vector3;
}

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

  private readonly stairBeaconMats: THREE.MeshStandardMaterial[] = [];
  private waterMesh: THREE.Mesh | null = null;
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
    this.buildYardLights();
  }

  private setupAtmosphere(scene: THREE.Scene): void {
    scene.fog = new THREE.FogExp2(0x402737, 0.0042);

    // Sunset sky dome
    const skyGeo = new THREE.SphereGeometry(320, 32, 18);
    const skyMat = new THREE.MeshBasicMaterial({
      map: this.textures.sky,
      side: THREE.BackSide,
      fog: false,
    });
    const skyDome = new THREE.Mesh(skyGeo, skyMat);
    skyDome.rotation.y = Math.PI * 0.35;
    this.group.add(skyDome);

    // Hemisphere twilight fill (bright enough that backlit containers & gunmetal read cleanly)
    const hemi = new THREE.HemisphereLight(0xaac0f0, 0x6b473a, 1.48);
    scene.add(hemi);

    // Dramatic low golden sunset directional light
    const sun = new THREE.DirectionalLight(0xffb05c, 2.85);
    sun.position.set(-72, 48, -68);
    sun.castShadow = true;
    sun.shadow.mapSize.width = 2048;
    sun.shadow.mapSize.height = 2048;
    sun.shadow.camera.near = 10;
    sun.shadow.camera.far = 220;
    const d = 78;
    sun.shadow.camera.left = -d;
    sun.shadow.camera.right = d;
    sun.shadow.camera.top = d;
    sun.shadow.camera.bottom = -d;
    sun.shadow.bias = -0.0005;
    scene.add(sun);

    // Warm bounce fill from opposite horizon so undersides & shadowed cover remain clearly readable
    const fill = new THREE.DirectionalLight(0x9fb8eb, 1.15);
    fill.position.set(55, 34, 72);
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
      map: this.textures.asphalt,
      roughness: 0.88,
      metalness: 0.08,
    });
    const ground = new THREE.Mesh(new THREE.BoxGeometry(132, 2, 132), groundMat);
    ground.position.set(0, -1, 0);
    ground.receiveShadow = true;
    this.group.add(ground);
    this.raycastMeshes.push(ground);

    // Harbor water surrounding north/west dock edge
    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x1b3048,
      emissive: 0x261518,
      emissiveIntensity: 0.45,
      roughness: 0.22,
      metalness: 0.78,
    });
    const water = new THREE.Mesh(new THREE.PlaneGeometry(520, 520), waterMat);
    water.rotation.x = -Math.PI / 2;
    water.position.set(0, -2.4, -220);
    this.group.add(water);
    this.waterMesh = water;

    // Dock edge concrete coping
    const concreteMat = new THREE.MeshStandardMaterial({
      map: this.textures.concrete,
      roughness: 0.9,
    });
    const edge = new THREE.Mesh(new THREE.BoxGeometry(136, 2.4, 3), concreteMat);
    edge.position.set(0, -0.7, -65.5);
    edge.receiveShadow = true;
    this.group.add(edge);
  }

  private buildPerimeterWalls(): void {
    const wallMat = new THREE.MeshStandardMaterial({
      map: this.textures.concrete,
      roughness: 0.85,
    });
    const hazardMat = new THREE.MeshStandardMaterial({
      map: this.textures.hazard,
      roughness: 0.6,
    });

    // Low concrete seawall north
    this.addSolidBox(0, 1.1, -63.5, 128, 2.2, 2.2, wallMat, true);
    this.addSolidBox(0, 2.35, -63.5, 128, 0.35, 2.4, hazardMat, false, false);

    // South, East, West boundary walls
    this.addSolidBox(0, 2.2, 63.5, 128, 4.4, 2.2, wallMat, true);
    this.addSolidBox(63.5, 2.2, 0, 2.2, 4.4, 128, wallMat, true);
    this.addSolidBox(-63.5, 2.2, 0, 2.2, 4.4, 128, wallMat, true);
  }

  private buildCoverContainers(): void {
    const containerMats = this.textures.containers.map(
      (tex) =>
        new THREE.MeshStandardMaterial({
          map: tex,
          roughness: 0.72,
          metalness: 0.32,
        })
    );
    const concreteMat = new THREE.MeshStandardMaterial({
      map: this.textures.concrete,
      roughness: 0.92,
    });

    const addContainer = (
      x: number,
      y: number,
      z: number,
      rotated90: boolean,
      colorIdx: number
    ): void => {
      const w = rotated90 ? 3.2 : 9.6;
      const d = rotated90 ? 9.6 : 3.2;
      this.addSolidBox(x, y + 1.6, z, w, 3.2, d, containerMats[colorIdx % containerMats.length], true);
    };

    // 3 Covered Overhead Bridges (great roof cover from heli minigun!)
    // North-West Bridge Tunnel
    addContainer(-23, 0, -18, true, 0);
    addContainer(-15, 0, -18, true, 1);
    addContainer(-19, 3.2, -18, false, 2);

    // North-East Bridge Tunnel
    addContainer(15, 0, -18, true, 3);
    addContainer(23, 0, -18, true, 0);
    addContainer(19, 3.2, -18, false, 1);

    // South-Center Bridge Tunnel (near player spawn route)
    addContainer(-4.6, 0, 26, true, 2);
    addContainer(4.6, 0, 26, true, 3);
    addContainer(0, 3.2, 26, false, 0);

    // Tactical lane containers across all four quadrants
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

    // Perimeter stacked landmark containers for dramatic skyline silhouette
    addContainer(-55, 0, -48, false, 0);
    addContainer(-55, 3.2, -48, false, 3);
    addContainer(54, 0, -48, false, 1);
    addContainer(54, 3.2, -48, false, 2);
    addContainer(54, 0, 50, true, 0);
    addContainer(-54, 0, 50, true, 3);

    // Concrete jersey barriers scattered along sprint routes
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
      map: this.textures.concrete,
      roughness: 0.85,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      map: this.textures.hazard,
      roughness: 0.55,
    });

    const configs: Array<{ id: string; name: string; x: number; z: number; shieldDirX: number; shieldDirZ: number }> = [
      { id: 'nw', name: 'NW PIER LAUNCHER', x: -38, z: -36, shieldDirX: 1, shieldDirZ: 1 },
      { id: 'ne', name: 'NE YARD LAUNCHER', x: 38, z: -36, shieldDirX: -1, shieldDirZ: 1 },
      { id: 'se', name: 'SE LOADING LAUNCHER', x: 38, z: 36, shieldDirX: -1, shieldDirZ: -1 },
      { id: 'sw', name: 'SW CARGO LAUNCHER', x: -38, z: 36, shieldDirX: 1, shieldDirZ: -1 },
    ];

    for (const cfg of configs) {
      // Concrete pad (slight step-up)
      this.addSolidBox(cfg.x, 0.16, cfg.z, 7.6, 0.32, 7.6, padMat, false, false);
      const border = new THREE.Mesh(new THREE.BoxGeometry(8.0, 0.12, 8.0), trimMat);
      border.position.set(cfg.x, 0.06, cfg.z);
      border.receiveShadow = true;
      this.group.add(border);

      // Low protective blast barrier beside the pad
      this.addSolidBox(
        cfg.x + cfg.shieldDirX * 3.8,
        0.95,
        cfg.z,
        0.9,
        1.9,
        4.4,
        padMat,
        true
      );

      this.launcherSites.push({
        id: cfg.id,
        name: cfg.name,
        position: new THREE.Vector3(cfg.x, 0.32, cfg.z),
      });

      // Place a glowing Medkit crate tucked behind the pad's blast shield
      this.spawnMedkit(
        `med-${cfg.id}`,
        new THREE.Vector3(cfg.x + cfg.shieldDirX * 2.4, 0.35, cfg.z - cfg.shieldDirZ * 2.5)
      );
    }

    // Extra central cover medkit near spawn bridge
    this.spawnMedkit('med-center', new THREE.Vector3(0, 0.05, 26));
  }

  private spawnMedkit(id: string, pos: THREE.Vector3): void {
    const group = new THREE.Group();
    group.position.copy(pos);

    const boxMat = new THREE.MeshStandardMaterial({
      color: 0xeef5f0,
      roughness: 0.4,
      metalness: 0.15,
    });
    const crossMat = new THREE.MeshStandardMaterial({
      color: 0x26e87a,
      emissive: 0x16c963,
      emissiveIntensity: 0.9,
      roughness: 0.3,
    });

    const base = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.52, 0.72), boxMat);
    base.position.y = 0.28;
    base.castShadow = true;
    group.add(base);

    const cross1 = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.08, 0.14), crossMat);
    cross1.position.y = 0.56;
    group.add(cross1);

    const cross2 = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.08, 0.45), crossMat);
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
      color: 0xe8a81c,
      roughness: 0.48,
      metalness: 0.52,
    });
    const steelDark = new THREE.MeshStandardMaterial({
      color: 0x2a303a,
      roughness: 0.6,
      metalness: 0.65,
    });
    const gratingMat = new THREE.MeshStandardMaterial({
      map: this.textures.grating,
      roughness: 0.72,
      metalness: 0.45,
    });
    const concreteMat = new THREE.MeshStandardMaterial({
      map: this.textures.concrete,
      roughness: 0.9,
    });

    // Concrete foundation pedestal
    this.addSolidBox(0, 0.75, 0, 8.8, 1.5, 8.8, concreteMat, true);

    // Central lattice tower core collider (solid mast)
    this.colliders.push({
      minX: -2.2,
      maxX: 2.2,
      minY: 0,
      maxY: 19.2,
      minZ: -2.2,
      maxZ: 2.2,
      isCover: true,
    });

    // Four vertical corner columns of the crane mast
    const mastHeight = 18.6;
    const cornerOffset = 1.95;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const col = new THREE.Mesh(new THREE.BoxGeometry(0.42, mastHeight, 0.42), steelYellow);
        col.position.set(sx * cornerOffset, mastHeight * 0.5 + 0.5, sz * cornerOffset);
        col.castShadow = true;
        col.receiveShadow = true;
        this.group.add(col);
        this.raycastMeshes.push(col);
      }
    }

    // Horizontal & diagonal lattice cross-bracing
    const sections = 6;
    const secH = mastHeight / sections;
    for (let i = 0; i < sections; i++) {
      const yBot = 1.0 + i * secH;
      const yMid = yBot + secH * 0.5;

      // Horizontal ring beams
      for (const s of [-1, 1]) {
        const bx = new THREE.Mesh(new THREE.BoxGeometry(cornerOffset * 2, 0.24, 0.24), steelYellow);
        bx.position.set(0, yBot + secH, s * cornerOffset);
        this.group.add(bx);

        const bz = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, cornerOffset * 2), steelYellow);
        bz.position.set(s * cornerOffset, yBot + secH, 0);
        this.group.add(bz);

        // X-braces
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

    // Walkable 4-Flight Switchback Steel Staircase wrapping around the tower mast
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
      if (axis === 'x') {
        mesh.rotation.z = pitch;
      } else {
        mesh.rotation.x = -pitch;
      }
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      this.raycastMeshes.push(mesh);

      // Glowing outer guide rail strip
      const railMat = new THREE.MeshStandardMaterial({
        color: 0xffb830,
        emissive: 0xff9214,
        emissiveIntensity: 0.35,
        roughness: 0.4,
      });
      this.stairBeaconMats.push(railMat);
      const railGeo =
        axis === 'x'
          ? new THREE.BoxGeometry(slopeLen, 0.12, 0.12)
          : new THREE.BoxGeometry(0.12, 0.12, slopeLen);
      const rail = new THREE.Mesh(railGeo, railMat);
      rail.position.set(
        axis === 'x' ? cx : cx > 0 ? maxX - 0.1 : minX + 0.1,
        cy + 1.05,
        axis === 'z' ? cz : cz > 0 ? maxZ - 0.1 : minZ + 0.1
      );
      if (axis === 'x') {
        rail.rotation.z = pitch;
      } else {
        rail.rotation.x = -pitch;
      }
      this.group.add(rail);
    };

    const addLanding = (minX: number, maxX: number, minZ: number, maxZ: number, topY: number): void => {
      const w = maxX - minX;
      const d = maxZ - minZ;
      this.addSolidBox((minX + maxX) * 0.5, topY - 0.18, (minZ + maxZ) * 0.5, w, 0.36, d, gratingMat, false);

      // Vertical support posts down to ground at outer corner
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.28, topY, 0.28), steelDark);
      post.position.set(minX < 0 ? minX + 0.2 : maxX - 0.2, topY * 0.5, minZ < 0 ? minZ + 0.2 : maxZ - 0.2);
      this.group.add(post);
    };

    // Flight 1: South side going East (-5.6 -> +5.2, y: 0 -> 4.4)
    addRampFlight(-5.6, 5.2, 4.8, 7.8, 'x', 0.0, 4.4);
    addLanding(5.0, 8.2, 4.6, 7.8, 4.4);

    // Flight 2: East side going North (z: 4.8 -> -5.2, y: 4.4 -> 8.8)
    // Note: axis 'z' has yStart at minZ (-5.2 -> 8.8) and yEnd at maxZ (4.8 -> 4.4)
    addRampFlight(5.2, 8.2, -5.2, 4.8, 'z', 8.8, 4.4);
    addLanding(5.0, 8.2, -8.2, -5.0, 8.8);

    // Flight 3: North side going West (x: 5.2 -> -5.2, y: 8.8 -> 13.2)
    addRampFlight(-5.2, 5.2, -8.2, -5.2, 'x', 13.2, 8.8);
    addLanding(-8.2, -5.0, -8.2, -5.0, 13.2);

    // Flight 4: West side going South (z: -5.2 -> +4.4, y: 13.2 -> 17.6)
    addRampFlight(-8.2, -5.2, -5.2, 4.4, 'z', 13.2, 17.6);
    // Top Crane Operator Access Deck
    addLanding(-8.2, -1.8, 3.0, 7.4, 17.6);

    // Express Hydraulic Hoist Console at the stair base (optional instant climb!)
    const hoistMat = new THREE.MeshStandardMaterial({
      color: 0x262c36,
      metalness: 0.6,
      roughness: 0.4,
    });
    const hoistBox = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.5, 1.1), hoistMat);
    hoistBox.position.set(this.craneBaseHoistPos.x, 0.75, this.craneBaseHoistPos.z);
    hoistBox.castShadow = true;
    this.group.add(hoistBox);

    const hoistBeaconMat = new THREE.MeshStandardMaterial({
      color: 0xffc83b,
      emissive: 0xffa818,
      emissiveIntensity: 0.45,
    });
    this.stairBeaconMats.push(hoistBeaconMat);
    const hoistScreen = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.45, 0.2), hoistBeaconMat);
    hoistScreen.position.set(this.craneBaseHoistPos.x, 1.25, this.craneBaseHoistPos.z + 0.52);
    this.group.add(hoistScreen);
  }

  private buildYardLights(): void {
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x2e3440, metalness: 0.6, roughness: 0.5 });
    const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffd58a });
    const coords: Array<[number, number]> = [
      [-52, -26],
      [52, -26],
      [-52, 26],
      [52, 26],
      [-20, 52],
      [20, 52],
    ];
    for (const [px, pz] of coords) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.26, 11, 8), poleMat);
      pole.position.set(px, 5.5, pz);
      this.group.add(pole);
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.35, 0.7), bulbMat);
      lamp.position.set(px, 11.1, pz);
      this.group.add(lamp);
    }
  }

  public setCraneStairsHighlighted(active: boolean, timeSec: number): void {
    const pulse = active ? 1.2 + Math.sin(timeSec * 7.5) * 0.75 : 0.25;
    for (const mat of this.stairBeaconMats) {
      mat.emissiveIntensity = pulse;
    }
  }

  public update(dt: number, timeSec: number): void {
    // Animate medkits bobbing & rotating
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

    if (this.waterMesh) {
      this.waterMesh.position.y = -2.4 + Math.sin(timeSec * 1.1) * 0.12;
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
   * Resolves a player cylinder/capsule against all SolidBox colliders and RampVolumes.
   */
  public resolvePlayerMovement(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    radius: number,
    height: number
  ): boolean {
    let grounded = false;

    // Clamp to arena interior bounds
    pos.x = THREE.MathUtils.clamp(pos.x, -61.5, 61.5);
    pos.z = THREE.MathUtils.clamp(pos.z, -61.5, 61.5);

    // 1. Horizontal push-out + step-up vs solid boxes
    for (const box of this.colliders) {
      const nearestX = Math.max(box.minX, Math.min(pos.x, box.maxX));
      const nearestZ = Math.max(box.minZ, Math.min(pos.z, box.maxZ));
      const dx = pos.x - nearestX;
      const dz = pos.z - nearestZ;
      const distSq = dx * dx + dz * dz;

      if (distSq >= radius * radius) continue;

      const playerFoot = pos.y;
      const playerHead = pos.y + height;

      // Skip if completely above or below
      if (playerFoot >= box.maxY - 0.02 || playerHead <= box.minY + 0.02) {
        continue;
      }

      // Check step-up / landing on top of box
      const stepHeight = box.maxY - playerFoot;
      if (stepHeight <= 0.58 && vel.y <= 1.2) {
        pos.y = box.maxY;
        vel.y = Math.max(0, vel.y);
        grounded = true;
        continue;
      }

      // Head bonk from below
      if (playerHead > box.minY && playerFoot < box.minY && vel.y > 0) {
        pos.y = box.minY - height;
        vel.y = 0;
        continue;
      }

      // Push out horizontally
      const dist = Math.sqrt(distSq);
      if (dist > 0.0001) {
        const push = radius - dist;
        pos.x += (dx / dist) * push;
        pos.z += (dz / dist) * push;
      } else {
        // Inside box center fallback: push along shallowest axis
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

    // 2. Stand on top of boxes when overlapping footprint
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
        }
      }
    }

    // 3. Walkable ramps & crane switchback stairs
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
        }
      }
    }

    // 4. Dockyard ground plane
    if (pos.y <= 0) {
      pos.y = 0;
      vel.y = 0;
      grounded = true;
    }

    return grounded;
  }

  /**
   * Checks whether a segment from origin to target is blocked by world cover.
   */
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
