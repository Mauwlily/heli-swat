import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { AudioEngine } from './AudioEngine';
import type { EffectsManager } from './Effects';
import type { DockyardTextures } from './Textures';
import type { DockyardWorld } from './World';
import type { FuseState } from './types';

interface BellySlot {
  index: number;
  localOffset: THREE.Vector3;
  plateMesh: THREE.Mesh;
  plateAttached: boolean;
  fuseGroup: THREE.Group;
  fuseCoreMat: THREE.MeshStandardMaterial;
  fuseHaloMat: THREE.MeshBasicMaterial;
  fuseHitbox: THREE.Mesh;
  fuseLight: THREE.PointLight;
  hitFlashTimer: number;
}

interface IncomingHeliRocket {
  mesh: THREE.Group;
  markerMesh: THREE.Group;
  innerRing: THREE.Mesh;
  startPos: THREE.Vector3;
  targetPos: THREE.Vector3;
  progress: number;
  duration: number;
}

type AttackState = 'COOLDOWN' | 'MINIGUN_WINDUP' | 'MINIGUN_FIRE' | 'ROCKET_BARRAGE';
type CrashStage = 'NONE' | 'SPINNING_DOWN' | 'SKIDDING' | 'SETTLED';

const SEARCHLIGHT_VERT = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SEARCHLIGHT_FRAG = `
  varying vec2 vUv;
  void main() {
    float ySafe = clamp(vUv.y, 1e-4, 1.0);
    float fade = smoothstep(0.0, 0.25, ySafe) * smoothstep(1.0, 0.0, 1.0 - ySafe);
    float alpha = pow(ySafe, 1.65) * 0.14;
    gl_FragColor = vec4(1.0, 0.86, 0.62, alpha * (0.65 + fade * 0.35));
  }
`;

export class HelicopterBoss {
  public readonly root = new THREE.Group();
  public readonly hullMeshes: THREE.Object3D[] = [];
  public readonly fuseHitboxes: THREE.Mesh[] = [];

  public readonly position = new THREE.Vector3(0, 26, -38);
  public readonly prevPosition = new THREE.Vector3(0, 26, -38);
  public readonly velocity = new THREE.Vector3();
  public isWonky = false;
  public isCrashing = false;
  public hasCrashed = false;
  public hasCookedOff = false;

  private crashStage: CrashStage = 'NONE';
  private crashElapsed = 0;
  private skidElapsed = 0;
  private settledElapsed = 0;
  private didRightWingBreak = false;
  private didTailBreak = false;
  private didSkidsBreak = false;
  private groundBounced = false;
  private wallBounceCooldown = 0;

  private mainRotor = new THREE.Group();
  private tailRotor = new THREE.Group();
  private rotorDiscMat: THREE.MeshBasicMaterial | null = null;
  private rotorBladeGroups: THREE.Group[] = [];
  private leftWingGroup = new THREE.Group();
  private rightWingGroup = new THREE.Group();
  private tailBoomGroup = new THREE.Group();
  private canopyGroup = new THREE.Group();
  private skidsGroup = new THREE.Group();
  private leftWingAttached = true;
  private rightWingAttached = true;
  private tailBoomAttached = true;

  private minigunBarrels: THREE.Group[] = [];
  private bellySlots: BellySlot[] = [];
  private navRedMat: THREE.MeshBasicMaterial | null = null;
  private navGreenMat: THREE.MeshBasicMaterial | null = null;
  private strobeWhiteMat: THREE.MeshBasicMaterial | null = null;
  private turbineGlowMats: THREE.MeshBasicMaterial[] = [];

  private readonly laserBeamMesh: THREE.Mesh;
  private readonly laserMat: THREE.MeshBasicMaterial;
  private readonly laserUpAxis = new THREE.Vector3(0, 1, 0);
  private readonly laserTmpDir = new THREE.Vector3();
  private readonly laserTmpQuat = new THREE.Quaternion();
  private spotlightCone!: THREE.Mesh;
  private readonly heliRockets: IncomingHeliRocket[] = [];

  private orbitAngle = 0;
  private orbitDir = 1;
  private attackState: AttackState = 'COOLDOWN';
  private attackTimer = 2.6;
  private minigunShotTimer = 0;
  private rocketBurstLeft = 0;
  private rocketBurstCooldown = 0;
  private flinchTimer = 0;
  private smokeTimer = 0;
  private skidTrailTimer = 0;
  private grazeBounceVel = new THREE.Vector3();
  private crashAngVel = new THREE.Vector3();
  private currentYaw = 0;
  private currentPitch = 0;
  private currentRoll = 0;

  private readonly scene: THREE.Scene;
  private readonly textures: DockyardTextures;
  private readonly effects: EffectsManager;
  private readonly audio: AudioEngine;
  private readonly gunmetalMat: THREE.MeshStandardMaterial;
  private readonly hazardMat: THREE.MeshStandardMaterial;
  private readonly darkMetalMat: THREE.MeshStandardMaterial;
  private readonly armorTrimMat: THREE.MeshStandardMaterial;

  constructor(
    scene: THREE.Scene,
    textures: DockyardTextures,
    effects: EffectsManager,
    audio: AudioEngine
  ) {
    this.scene = scene;
    this.textures = textures;
    this.effects = effects;
    this.audio = audio;

    this.gunmetalMat = new THREE.MeshStandardMaterial({
      map: textures.gunmetal.map,
      bumpMap: textures.gunmetal.bumpMap,
      bumpScale: 0.08,
      roughnessMap: textures.gunmetal.roughnessMap,
      color: 0x454f5e,
      metalness: 0.72,
      roughness: 0.92,
      envMapIntensity: 1.2,
    });
    this.hazardMat = new THREE.MeshStandardMaterial({
      map: textures.hazard.map,
      bumpMap: textures.hazard.bumpMap,
      bumpScale: 0.04,
      roughnessMap: textures.hazard.roughnessMap,
      roughness: 1.0,
      metalness: 0.25,
    });
    this.darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x1e232c,
      metalness: 0.78,
      roughness: 0.34,
      envMapIntensity: 1.15,
    });
    this.armorTrimMat = new THREE.MeshStandardMaterial({
      color: 0x5d697c,
      metalness: 0.68,
      roughness: 0.38,
      envMapIntensity: 1.15,
    });

    this.laserMat = new THREE.MeshBasicMaterial({
      color: 0xff3422,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const laserGeo = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true);
    this.laserBeamMesh = new THREE.Mesh(laserGeo, this.laserMat);
    this.laserBeamMesh.visible = false;

    this.rebuildModel();

    this.root.position.copy(this.position);
    scene.add(this.root);
    scene.add(this.laserBeamMesh);
  }

  private registerHullMesh(mesh: THREE.Mesh, parent: THREE.Object3D = this.root): THREE.Mesh {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    this.hullMeshes.push(mesh);
    return mesh;
  }

  private rebuildModel(): void {
    // Clear previous children & references cleanly
    while (this.root.children.length > 0) {
      this.root.remove(this.root.children[0]);
    }
    this.hullMeshes.length = 0;
    this.fuseHitboxes.length = 0;
    this.minigunBarrels.length = 0;
    this.bellySlots.length = 0;
    this.rotorBladeGroups.length = 0;
    this.turbineGlowMats.length = 0;

    this.mainRotor = new THREE.Group();
    this.tailRotor = new THREE.Group();
    this.leftWingGroup = new THREE.Group();
    this.rightWingGroup = new THREE.Group();
    this.tailBoomGroup = new THREE.Group();
    this.canopyGroup = new THREE.Group();
    this.skidsGroup = new THREE.Group();
    this.leftWingAttached = true;
    this.rightWingAttached = true;
    this.tailBoomAttached = true;

    const canopyGlassMat = new THREE.MeshStandardMaterial({
      color: 0x162b40,
      emissive: 0xff6a1c,
      emissiveIntensity: 0.28,
      metalness: 0.92,
      roughness: 0.1,
      envMapIntensity: 1.5,
    });

    // =========================================================================
    // 1. Sculpted Armored Fuselage
    // =========================================================================
    const fuselage = new THREE.Mesh(
      new RoundedBoxGeometry(3.85, 2.65, 8.6, 3, 0.42),
      this.gunmetalMat
    );
    fuselage.position.set(0, 0.22, 0.1);
    this.registerHullMesh(fuselage);

    // Side armored cheek fairings
    for (const sx of [-1, 1]) {
      const cheek = new THREE.Mesh(
        new RoundedBoxGeometry(0.65, 1.35, 5.4, 2, 0.18),
        this.armorTrimMat
      );
      cheek.position.set(sx * 1.95, -0.25, -0.6);
      cheek.rotation.z = sx * -0.14;
      this.registerHullMesh(cheek);
    }

    // Upper spine cowling & avionics hump
    const spine = new THREE.Mesh(
      new RoundedBoxGeometry(2.5, 0.92, 6.2, 2, 0.28),
      this.armorTrimMat
    );
    spine.position.set(0, 1.68, 0.4);
    this.registerHullMesh(spine);

    // Armored nose radome (tapered multi-step gunship chin)
    const nose = new THREE.Mesh(
      new RoundedBoxGeometry(2.9, 1.85, 3.4, 3, 0.45),
      this.gunmetalMat
    );
    nose.position.set(0, -0.16, -5.05);
    nose.rotation.x = 0.18;
    this.registerHullMesh(nose);

    const chinTurret = new THREE.Mesh(new THREE.SphereGeometry(0.58, 12, 10), this.darkMetalMat);
    chinTurret.position.set(0, -0.95, -5.65);
    this.registerHullMesh(chinTurret);
    const lens = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.24, 0.3, 10),
      new THREE.MeshBasicMaterial({ color: 0xff5a22 })
    );
    lens.rotation.x = Math.PI / 2;
    lens.position.set(0, -0.95, -6.12);
    this.root.add(lens);

    // =========================================================================
    // 2. Faceted Cockpit Canopy (shatters on crane swat!)
    // =========================================================================
    this.canopyGroup.position.set(0, 1.12, -3.45);
    const canopyPane = new THREE.Mesh(
      new RoundedBoxGeometry(2.75, 1.38, 3.35, 2, 0.22),
      canopyGlassMat
    );
    canopyPane.rotation.x = 0.28;
    this.registerHullMesh(canopyPane, this.canopyGroup);

    // Canopy window frame mullions
    for (const sx of [-0.95, 0, 0.95]) {
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.11, 1.35, 0.12), this.darkMetalMat);
      strut.position.set(sx, 0.08, -1.35);
      strut.rotation.x = 0.56;
      this.canopyGroup.add(strut);
    }
    const crossBar = new THREE.Mesh(new THREE.BoxGeometry(2.72, 0.12, 0.14), this.darkMetalMat);
    crossBar.position.set(0, 0.28, -1.48);
    this.canopyGroup.add(crossBar);
    this.root.add(this.canopyGroup);

    // =========================================================================
    // 3. Twin Turboshaft Engine Nacelles with Exhaust Heat Glow
    // =========================================================================
    for (const sx of [-1.52, 1.52]) {
      const nacelle = new THREE.Mesh(new THREE.CylinderGeometry(0.68, 0.82, 4.6, 12), this.darkMetalMat);
      nacelle.rotation.x = Math.PI / 2;
      nacelle.position.set(sx, 1.85, 0.35);
      this.registerHullMesh(nacelle);

      const intakeRing = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.11, 8, 16), this.armorTrimMat);
      intakeRing.position.set(sx, 1.85, -1.96);
      this.root.add(intakeRing);

      const exhaustRing = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.68, 0.9, 10), this.darkMetalMat);
      exhaustRing.rotation.x = Math.PI / 2;
      exhaustRing.position.set(sx, 1.85, 2.8);
      this.root.add(exhaustRing);

      const glowMat = new THREE.MeshBasicMaterial({ color: 0xff6e1c, transparent: true, opacity: 0.72 });
      const exhaustGlow = new THREE.Mesh(new THREE.CircleGeometry(0.46, 12), glowMat);
      exhaustGlow.position.set(sx, 1.85, 3.26);
      this.root.add(exhaustGlow);
      this.turbineGlowMats.push(glowMat);
    }

    // =========================================================================
    // 4. Heavy Landing Skids (detachable on ground slam!)
    // =========================================================================
    for (const sx of [-2.05, 2.05]) {
      const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 7.6, 8), this.darkMetalMat);
      rail.rotation.x = Math.PI / 2;
      rail.position.set(sx, -2.05, -0.35);
      this.skidsGroup.add(rail);
      for (const sz of [-2.2, 1.6]) {
        const strut = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.15, 0.24), this.darkMetalMat);
        strut.position.set(sx * 0.82, -1.52, sz);
        strut.rotation.z = sx > 0 ? -0.45 : 0.45;
        this.skidsGroup.add(strut);
      }
      const tip = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.24, 0.9), this.hazardMat);
      tip.position.set(sx, -1.9, -4.15);
      tip.rotation.x = -0.38;
      this.skidsGroup.add(tip);
    }
    this.root.add(this.skidsGroup);

    // =========================================================================
    // 5. Detachable Weapon Stub Wings (Rocket Pods + 6-Barrel Gatling Miniguns)
    // =========================================================================
    const buildWing = (side: -1 | 1, targetGroup: THREE.Group, navMat: THREE.MeshBasicMaterial) => {
      targetGroup.position.set(side * 1.9, 0.15, -0.6);

      const wing = new THREE.Mesh(new RoundedBoxGeometry(3.75, 0.56, 2.45, 2, 0.14), this.armorTrimMat);
      wing.position.set(side * 1.85, 0, 0);
      wing.rotation.z = side * -0.06;
      this.registerHullMesh(wing, targetGroup);

      const wingTip = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.68, 2.0), this.hazardMat);
      wingTip.position.set(side * 3.75, -0.06, 0.05);
      targetGroup.add(wingTip);

      // Nav light bulb at wingtip
      const navBulb = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 8), navMat);
      navBulb.position.set(side * 3.92, 0.05, -0.55);
      targetGroup.add(navBulb);

      // Rocket Pod with visible red warhead tips
      const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.58, 0.58, 2.6, 12), this.darkMetalMat);
      pod.rotation.x = Math.PI / 2;
      pod.position.set(side * 2.05, -0.68, -0.15);
      this.registerHullMesh(pod, targetGroup);

      const warheadMat = new THREE.MeshBasicMaterial({ color: 0xff3b26 });
      for (let ri = 0; ri < 6; ri++) {
        const ang = (ri / 6) * Math.PI * 2;
        const cone = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.28, 6), warheadMat);
        cone.rotation.x = -Math.PI / 2;
        cone.position.set(side * 2.05 + Math.cos(ang) * 0.3, -0.68 + Math.sin(ang) * 0.3, -1.52);
        targetGroup.add(cone);
      }

      // Multi-barrel 6-tube rotary Gatling cluster
      const gunCluster = new THREE.Group();
      gunCluster.position.set(side * 0.85, -0.95, -2.55);
      const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.32, 0.8, 10), this.darkMetalMat);
      housing.rotation.x = Math.PI / 2;
      housing.position.z = 1.05;
      gunCluster.add(housing);
      for (let bi = 0; bi < 6; bi++) {
        const a = (bi / 6) * Math.PI * 2;
        const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 2.6, 6), this.darkMetalMat);
        barrel.rotation.x = Math.PI / 2;
        barrel.position.set(Math.cos(a) * 0.14, Math.sin(a) * 0.14, -0.45);
        gunCluster.add(barrel);
      }
      const clamp = new THREE.Mesh(new THREE.CylinderGeometry(0.23, 0.23, 0.16, 10), this.armorTrimMat);
      clamp.rotation.x = Math.PI / 2;
      clamp.position.z = -1.42;
      gunCluster.add(clamp);
      targetGroup.add(gunCluster);
      this.minigunBarrels.push(gunCluster);

      this.root.add(targetGroup);
    };

    this.navRedMat = new THREE.MeshBasicMaterial({ color: 0xff2820 });
    this.navGreenMat = new THREE.MeshBasicMaterial({ color: 0x30ff78 });
    this.strobeWhiteMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    buildWing(-1, this.leftWingGroup, this.navRedMat);
    buildWing(1, this.rightWingGroup, this.navGreenMat);

    // =========================================================================
    // 6. Detachable Tail Boom Assembly (Snaps off mid-air!)
    // =========================================================================
    this.tailBoomGroup.position.set(0, 0.72, 4.2);

    const tailBoom = new THREE.Mesh(
      new RoundedBoxGeometry(1.18, 1.32, 7.6, 2, 0.22),
      this.gunmetalMat
    );
    tailBoom.position.set(0, 0, 3.6);
    this.registerHullMesh(tailBoom, this.tailBoomGroup);

    const shaftRidge = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.42, 6.8), this.armorTrimMat);
    shaftRidge.position.set(0, 0.78, 3.4);
    this.tailBoomGroup.add(shaftRidge);

    const tailFin = new THREE.Mesh(
      new RoundedBoxGeometry(0.42, 3.4, 2.1, 2, 0.1),
      this.hazardMat
    );
    tailFin.position.set(0, 1.55, 6.8);
    tailFin.rotation.x = -0.24;
    this.registerHullMesh(tailFin, this.tailBoomGroup);

    const stab = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.24, 1.25), this.armorTrimMat);
    stab.position.set(0, 0.16, 5.7);
    this.registerHullMesh(stab, this.tailBoomGroup);
    for (const sx of [-2.3, 2.3]) {
      const endPlate = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.95, 1.3), this.hazardMat);
      endPlate.position.set(sx, 0.35, 5.7);
      this.tailBoomGroup.add(endPlate);
    }

    const tailStrobe = new THREE.Mesh(new THREE.SphereGeometry(0.19, 8, 8), this.strobeWhiteMat);
    tailStrobe.position.set(0, 3.35, 7.2);
    this.tailBoomGroup.add(tailStrobe);

    // Tail Rotor
    this.tailRotor.position.set(0.55, 1.68, 7.15);
    const tailHub = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.26, 8), this.darkMetalMat);
    tailHub.rotation.z = Math.PI / 2;
    this.tailRotor.add(tailHub);
    for (let i = 0; i < 4; i++) {
      const tb = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.5, 0.22), this.darkMetalMat);
      tb.rotation.x = (i * Math.PI) / 2;
      this.tailRotor.add(tb);
    }
    this.tailBoomGroup.add(this.tailRotor);
    this.root.add(this.tailBoomGroup);

    // =========================================================================
    // 7. Main Rotor Mast, Swashplate, 4 Detachable Blades & Blur Disc
    // =========================================================================
    const mastCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.95, 0.55, 12), this.armorTrimMat);
    mastCollar.position.set(0, 2.25, -0.15);
    this.root.add(mastCollar);

    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.44, 1.35, 10), this.darkMetalMat);
    mast.position.set(0, 2.7, -0.15);
    this.root.add(mast);

    this.mainRotor.position.set(0, 3.25, -0.15);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.72, 0.4, 12), this.darkMetalMat);
    this.mainRotor.add(hub);

    for (let i = 0; i < 4; i++) {
      const bladePivot = new THREE.Group();
      bladePivot.rotation.y = (i * Math.PI) / 2;
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.08, 7.6), this.darkMetalMat);
      blade.position.z = 3.9;
      blade.castShadow = true;
      bladePivot.add(blade);
      const tip = new THREE.Mesh(new THREE.BoxGeometry(0.47, 0.09, 0.78), this.hazardMat);
      tip.position.z = 7.3;
      bladePivot.add(tip);
      this.mainRotor.add(bladePivot);
      this.rotorBladeGroups.push(bladePivot);
    }

    // Motion-blur translucent rotor disc (shimmers at full RPM, fades when wonky!)
    this.rotorDiscMat = new THREE.MeshBasicMaterial({
      color: 0xd0d8e8,
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const rotorDisc = new THREE.Mesh(new THREE.RingGeometry(1.1, 7.65, 36), this.rotorDiscMat);
    rotorDisc.rotation.x = -Math.PI / 2;
    this.mainRotor.add(rotorDisc);
    this.root.add(this.mainRotor);

    // =========================================================================
    // 8. Volumetric Searchlight Cone Shader
    // =========================================================================
    const coneGeo = new THREE.ConeGeometry(4.8, 25, 20, 1, true);
    coneGeo.translate(0, -12.5, 0);
    coneGeo.rotateX(Math.PI / 2 - 0.56);
    const coneMat = new THREE.ShaderMaterial({
      vertexShader: SEARCHLIGHT_VERT,
      fragmentShader: SEARCHLIGHT_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.spotlightCone = new THREE.Mesh(coneGeo, coneMat);
    this.spotlightCone.position.set(0, -0.85, -5.85);
    this.root.add(this.spotlightCone);

    // =========================================================================
    // 9. 4 Belly Armor Plates + Exposed Glowing Red Fuses
    // =========================================================================
    const slotOffsets = [
      new THREE.Vector3(-1.05, -1.25, -1.85),
      new THREE.Vector3(1.05, -1.25, -1.85),
      new THREE.Vector3(-1.05, -1.25, 1.85),
      new THREE.Vector3(1.05, -1.25, 1.85),
    ];

    slotOffsets.forEach((offset, idx) => {
      const fuseGroup = new THREE.Group();
      fuseGroup.position.copy(offset);

      const socket = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.36, 2.12), this.darkMetalMat);
      socket.position.y = 0.16;
      fuseGroup.add(socket);

      const fuseCoreMat = new THREE.MeshStandardMaterial({
        color: 0xff281c,
        emissive: 0xff2014,
        emissiveIntensity: 0.25,
        roughness: 0.2,
        metalness: 0.15,
      });
      const fuseCore = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.44, 1.68, 14), fuseCoreMat);
      fuseCore.rotation.x = Math.PI / 2;
      fuseCore.position.y = -0.18;
      fuseGroup.add(fuseCore);

      const capGeo = new THREE.CylinderGeometry(0.49, 0.49, 0.26, 12);
      const capF = new THREE.Mesh(capGeo, this.armorTrimMat);
      capF.rotation.x = Math.PI / 2;
      capF.position.set(0, -0.18, -0.82);
      fuseGroup.add(capF);
      const capB = capF.clone();
      capB.position.z = 0.82;
      fuseGroup.add(capB);

      const fuseHaloMat = new THREE.MeshBasicMaterial({
        color: 0xff3b28,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const fuseHalo = new THREE.Mesh(new THREE.SphereGeometry(1.08, 14, 10), fuseHaloMat);
      fuseHalo.position.y = -0.25;
      fuseGroup.add(fuseHalo);

      const hitbox = new THREE.Mesh(
        new THREE.BoxGeometry(1.85, 1.18, 2.25),
        new THREE.MeshBasicMaterial({ visible: false })
      );
      hitbox.position.y = -0.25;
      hitbox.userData = { fuseIndex: idx };
      fuseGroup.add(hitbox);
      this.fuseHitboxes.push(hitbox);

      const fuseLight = new THREE.PointLight(0xff2c1a, 0, 14);
      fuseLight.position.set(0, -0.9, 0);
      fuseGroup.add(fuseLight);

      this.root.add(fuseGroup);

      const plateMesh = this.createBellyPlateMesh();
      plateMesh.position.set(offset.x, offset.y - 0.36, offset.z);
      this.root.add(plateMesh);
      this.hullMeshes.push(plateMesh);

      this.bellySlots.push({
        index: idx,
        localOffset: offset,
        plateMesh,
        plateAttached: true,
        fuseGroup,
        fuseCoreMat,
        fuseHaloMat,
        fuseHitbox: hitbox,
        fuseLight,
        hitFlashTimer: 0,
      });
    });
  }

  private createBellyPlateMesh(): THREE.Mesh {
    const plate = new THREE.Mesh(
      new RoundedBoxGeometry(1.86, 0.34, 2.52, 2, 0.06),
      this.gunmetalMat
    );
    const trim = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.12, 0.38), this.hazardMat);
    trim.position.set(0, -0.14, 0);
    plate.add(trim);
    plate.castShadow = true;
    return plate;
  }

  public reset(): void {
    this.position.set(0, 26, -38);
    this.prevPosition.copy(this.position);
    this.velocity.set(0, 0, 0);
    this.grazeBounceVel.set(0, 0, 0);
    this.crashAngVel.set(0, 0, 0);
    this.isWonky = false;
    this.isCrashing = false;
    this.hasCrashed = false;
    this.hasCookedOff = false;
    this.crashStage = 'NONE';
    this.crashElapsed = 0;
    this.skidElapsed = 0;
    this.settledElapsed = 0;
    this.didRightWingBreak = false;
    this.didTailBreak = false;
    this.didSkidsBreak = false;
    this.groundBounced = false;
    this.wallBounceCooldown = 0;

    this.orbitAngle = -Math.PI / 2;
    this.orbitDir = 1;
    this.attackState = 'COOLDOWN';
    this.attackTimer = 2.8;
    this.flinchTimer = 0;
    this.currentYaw = 0;
    this.currentPitch = 0;
    this.currentRoll = 0;
    this.laserBeamMesh.visible = false;

    for (const r of this.heliRockets) {
      this.scene.remove(r.mesh);
      this.scene.remove(r.markerMesh);
    }
    this.heliRockets.length = 0;

    this.rebuildModel();
    this.root.position.copy(this.position);
    this.root.rotation.set(0, 0, 0);
  }

  public detachBellyPlate(fuseIndex: number): THREE.Vector3 {
    const slot = this.bellySlots[fuseIndex];
    const worldPos = new THREE.Vector3();
    if (!slot) return this.position.clone();

    slot.plateMesh.getWorldPosition(worldPos);
    const worldQuat = new THREE.Quaternion();
    slot.plateMesh.getWorldQuaternion(worldQuat);

    if (slot.plateAttached) {
      slot.plateAttached = false;
      this.root.remove(slot.plateMesh);
      const hullIdx = this.hullMeshes.indexOf(slot.plateMesh);
      if (hullIdx !== -1) this.hullMeshes.splice(hullIdx, 1);

      slot.plateMesh.position.copy(worldPos);
      slot.plateMesh.quaternion.copy(worldQuat);

      const fallVel = new THREE.Vector3(
        (Math.random() - 0.5) * 10,
        -4 - Math.random() * 4,
        (Math.random() - 0.5) * 10
      );
      const rotVel = new THREE.Vector3(
        (Math.random() - 0.5) * 12,
        (Math.random() - 0.5) * 12,
        (Math.random() - 0.5) * 12
      );
      this.effects.addFallingDebris(slot.plateMesh, fallVel, rotVel, 22, { smokeTrail: true });
    }

    this.flinchTimer = 1.1;
    this.attackState = 'COOLDOWN';
    this.attackTimer = 2.6;
    this.laserBeamMesh.visible = false;
    this.effects.spawnExplosion(worldPos, 1.25);
    this.audio.playPlateDetach();

    return worldPos;
  }

  public triggerFuseHitFeedback(fuseIndex: number): void {
    const slot = this.bellySlots[fuseIndex];
    if (!slot) return;
    slot.hitFlashTimer = 0.085;
    this.flinchTimer = Math.max(this.flinchTimer, 0.24);
  }

  public markFusePopped(fuseIndex: number, isFinalFourth: boolean): THREE.Vector3 {
    const slot = this.bellySlots[fuseIndex];
    const worldPos = new THREE.Vector3();
    if (!slot) return this.position.clone();

    slot.fuseGroup.getWorldPosition(worldPos);
    slot.fuseCoreMat.color.setHex(0x1f1d20);
    slot.fuseCoreMat.emissive.setHex(0x000000);
    slot.fuseCoreMat.emissiveIntensity = 0;
    slot.fuseHaloMat.opacity = 0;
    slot.fuseLight.intensity = 0;

    this.flinchTimer = isFinalFourth ? 1.8 : 1.0;
    this.effects.spawnExplosion(worldPos, isFinalFourth ? 1.85 : 1.3);
    this.effects.spawnSparks(worldPos, isFinalFourth ? 58 : 32, 0xff5a28, 18);
    this.audio.playFusePop(isFinalFourth);

    if (isFinalFourth) {
      this.isWonky = true;
      this.attackState = 'COOLDOWN';
      this.laserBeamMesh.visible = false;
      this.spotlightCone.visible = false;
    }

    return worldPos;
  }

  public getFuseWorldPosition(fuseIndex: number, out = new THREE.Vector3()): THREE.Vector3 {
    const slot = this.bellySlots[fuseIndex];
    if (!slot) return out.copy(this.position);
    return slot.fuseGroup.getWorldPosition(out);
  }

  public applyScrapeShove(
    shoveDir: THREE.Vector3,
    shoveSpeed: number,
    reverseOrbit = false
  ): void {
    this.grazeBounceVel.copy(shoveDir).multiplyScalar(Math.max(8, shoveSpeed));
    this.flinchTimer = 0.85;
    if (reverseOrbit) {
      this.orbitDir *= -1;
    }
  }

  /**
   * Unconditional hard solid separation so the helicopter never clips through
   * a stationary or slow-moving crane boom, counterweight, or mast.
   */
  public applySolidSeparation(resolvedPos: THREE.Vector3, normal: THREE.Vector3): void {
    this.position.copy(resolvedPos);
    this.root.position.copy(this.position);
    const vn = this.velocity.dot(normal);
    if (vn < 0) {
      this.velocity.addScaledVector(normal, -vn);
    }
    const bn = this.grazeBounceVel.dot(normal);
    if (bn < 0) {
      this.grazeBounceVel.addScaledVector(normal, -bn);
    }
  }

  private detachSubAssembly(
    group: THREE.Object3D,
    vel: THREE.Vector3,
    rotVel: THREE.Vector3,
    smokeTrail: boolean,
    fireTrail: boolean
  ): THREE.Vector3 {
    const wp = new THREE.Vector3();
    const wq = new THREE.Quaternion();
    group.getWorldPosition(wp);
    group.getWorldQuaternion(wq);
    if (group.parent) group.parent.remove(group);
    group.position.copy(wp);
    group.quaternion.copy(wq);
    this.effects.addFallingDebris(group, vel, rotVel, 20, {
      smokeTrail,
      fireTrail,
      restitution: 0.28,
    });
    return wp;
  }

  /**
   * Grounded heavy mass-transfer swat — clubs the gunship sideways/downward and
   * triggers multi-stage structural breakup!
   */
  public launchFromSwat(
    impulseDir: THREE.Vector3,
    launchSpeedMs: number,
    verticalVelMs: number,
    isCrushing = false
  ): void {
    this.isCrashing = true;
    this.hasCrashed = false;
    this.hasCookedOff = false;
    this.crashStage = 'SPINNING_DOWN';
    this.crashElapsed = 0;
    this.skidElapsed = 0;
    this.settledElapsed = 0;
    this.didRightWingBreak = false;
    this.didTailBreak = false;
    this.didSkidsBreak = false;
    this.groundBounced = false;
    this.laserBeamMesh.visible = false;
    this.spotlightCone.visible = false;

    const launchSpeed = Math.max(20, Math.min(39, launchSpeedMs));
    this.velocity.copy(impulseDir).multiplyScalar(launchSpeed);
    this.velocity.y = verticalVelMs;
    const spinMult = isCrushing ? 1.22 : 1.0;
    this.crashAngVel.set(
      (2.4 + Math.random() * 1.4) * spinMult,
      (3.6 + Math.random() * 1.1) * (Math.random() > 0.5 ? 1 : -1) * spinMult,
      (2.9 + Math.random() * 1.2) * spinMult
    );

    // STAGE 1: Immediately shear off ALL 4 main rotor blades individually!
    const rotorWorld = new THREE.Vector3();
    this.mainRotor.getWorldPosition(rotorWorld);
    this.mainRotor.visible = false;
    for (let i = 0; i < 4; i++) {
      const ang = (i * Math.PI) / 2 + Math.random() * 0.4;
      const bladeGroup = new THREE.Group();
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.08, 7.6), this.darkMetalMat);
      b.position.z = 2.6;
      bladeGroup.add(b);
      const t = new THREE.Mesh(new THREE.BoxGeometry(0.47, 0.09, 0.78), this.hazardMat);
      t.position.z = 6.0;
      bladeGroup.add(t);
      bladeGroup.position.copy(rotorWorld);
      bladeGroup.rotation.y = ang;
      const bVel = impulseDir
        .clone()
        .multiplyScalar(8 + Math.random() * 8)
        .add(new THREE.Vector3(Math.cos(ang) * 9, 2.5 + Math.random() * 4.5, Math.sin(ang) * 9));
      this.effects.addFallingDebris(
        bladeGroup,
        bVel,
        new THREE.Vector3((Math.random() - 0.5) * 7, 13 * (i % 2 === 0 ? 1 : -1), (Math.random() - 0.5) * 7),
        14,
        { smokeTrail: true, fireTrail: i === 0 }
      );
    }

    // Shatter cockpit canopy glass immediately
    this.canopyGroup.visible = false;

    // Immediately rip off LEFT WING + rocket pod + minigun!
    if (this.leftWingAttached) {
      this.leftWingAttached = false;
      const lwVel = this.velocity
        .clone()
        .multiplyScalar(0.55)
        .add(new THREE.Vector3(-7, 3.5, (Math.random() - 0.5) * 6));
      const wp = this.detachSubAssembly(
        this.leftWingGroup,
        lwVel,
        new THREE.Vector3(5, -6, 7),
        true,
        true
      );
      this.effects.spawnSubAssemblyBreak(wp, 0.9);
    }
  }

  public update(
    dt: number,
    timeSec: number,
    fuseStates: FuseState[],
    hasExposedFuse: boolean,
    playerPos: THREE.Vector3,
    playerEyePos: THREE.Vector3,
    world: DockyardWorld,
    allowAttacks: boolean,
    onDamagePlayer: (dmg: number, sourcePos: THREE.Vector3) => void,
    onAlert: (msg: string | null) => void,
    onCrashImpact: (pos: THREE.Vector3) => void,
    onExplosionNearPlayer?: (pos: THREE.Vector3, dist: number) => void
  ): void {
    this.prevPosition.copy(this.position);

    // Animate nav/strobe lights
    if (this.navRedMat && this.navGreenMat && this.strobeWhiteMat) {
      const strobe = Math.sin(timeSec * 11) > 0.72;
      this.strobeWhiteMat.color.setHex(strobe ? 0xffffff : 0x333742);
      const navPulse = 0.7 + 0.3 * Math.sin(timeSec * 4.5);
      this.navRedMat.color.setRGB(navPulse * 1.4, 0.14, 0.1);
      this.navGreenMat.color.setRGB(0.15, navPulse * 1.35, 0.48);
    }
    for (const gm of this.turbineGlowMats) {
      gm.opacity = this.isWonky ? 0.35 + 0.45 * Math.sin(timeSec * 19) : 0.72 + 0.18 * Math.sin(timeSec * 9);
    }

    // Smoke emission cadence
    this.smokeTimer -= dt;
    const emitSmokeNow = this.smokeTimer <= 0;
    if (emitSmokeNow) {
      this.smokeTimer = this.crashStage === 'SPINNING_DOWN' ? 0.032 : this.isWonky ? 0.065 : 0.14;
    }

    // Update belly fuse glow, 3D hit-flash & smoke
    for (let i = 0; i < this.bellySlots.length; i++) {
      const slot = this.bellySlots[i];
      const state = fuseStates[i];
      if (slot.hitFlashTimer > 0) {
        slot.hitFlashTimer = Math.max(0, slot.hitFlashTimer - dt);
      }
      if (state === 'EXPOSED') {
        const pulse = 0.5 + 0.5 * Math.sin(timeSec * 12);
        if (slot.hitFlashTimer > 0) {
          slot.fuseCoreMat.color.setHex(0xfff4d8);
          slot.fuseCoreMat.emissive.setHex(0xffd280);
          slot.fuseCoreMat.emissiveIntensity = 7.5;
          slot.fuseHaloMat.color.setHex(0xffe096);
          slot.fuseHaloMat.opacity = 0.92;
          slot.fuseLight.intensity = 18;
        } else {
          slot.fuseCoreMat.color.setHex(0xff281c);
          slot.fuseCoreMat.emissive.setHex(0xff2014);
          slot.fuseCoreMat.emissiveIntensity = 1.9 + pulse * 2.1;
          slot.fuseHaloMat.color.setHex(0xff3b28);
          slot.fuseHaloMat.opacity = 0.35 + pulse * 0.35;
          slot.fuseLight.intensity = 5.5 + pulse * 4.5;
        }
        if (emitSmokeNow && Math.random() < 0.4) {
          const wp = new THREE.Vector3();
          slot.fuseGroup.getWorldPosition(wp);
          this.effects.spawnSparks(wp, 3, 0xff4c30, 7);
        }
      } else if (state === 'POPPED' && emitSmokeNow && this.crashStage === 'NONE') {
        const wp = new THREE.Vector3();
        slot.fuseGroup.getWorldPosition(wp);
        this.effects.spawnSmoke(wp, 0x202229, 1.1, 2.2, 1.45, false);
        if (this.isWonky && Math.random() < 0.6) {
          this.effects.spawnSmoke(wp, 0xff621a, 0.85, 1.4, 0.45, true);
        }
      }
    }

    // =========================================================================
    // MULTI-STAGE CRASH & DESTRUCTION STATE MACHINE
    // =========================================================================
    if (this.isCrashing) {
      this.crashElapsed += dt;
      if (this.wallBounceCooldown > 0) this.wallBounceCooldown -= dt;

      if (this.crashStage === 'SPINNING_DOWN') {
        this.velocity.y -= 23.5 * dt;
        this.position.addScaledVector(this.velocity, dt);
        this.root.position.copy(this.position);
        this.root.rotation.x += this.crashAngVel.x * dt;
        this.root.rotation.y += this.crashAngVel.y * dt;
        this.root.rotation.z += this.crashAngVel.z * dt;

        // Dense corkscrewing fire & black kerosene smoke trail!
        if (emitSmokeNow) {
          this.effects.spawnSmoke(this.position, 0x181a22, 2.6, 2.6, 2.2, false);
          this.effects.spawnSmoke(this.position, 0xff6e1c, 1.85, 1.4, 0.55, true);
          if (Math.random() < 0.55) {
            this.effects.spawnSparks(this.position, 4, 0xffb84a, 12);
          }
        }

        // STAGE 2: Mid-Air Turbine Blowout rips off RIGHT WING (~0.40s)
        if (!this.didRightWingBreak && this.crashElapsed >= 0.4 && this.rightWingAttached) {
          this.didRightWingBreak = true;
          this.rightWingAttached = false;
          const rwVel = this.velocity
            .clone()
            .multiplyScalar(0.65)
            .add(new THREE.Vector3(14, 9, (Math.random() - 0.5) * 12));
          const wp = this.detachSubAssembly(
            this.rightWingGroup,
            rwVel,
            new THREE.Vector3(-8, 12, -10),
            true,
            true
          );
          this.effects.spawnSubAssemblyBreak(wp, 1.35);
          this.audio.playStructuralSnap();
          this.crashAngVel.x += 2.4;
          this.crashAngVel.z -= 2.2;
        }

        // STAGE 3: Mid-Air Structural Snap breaks off ENTIRE TAIL BOOM (~0.70s)
        if (!this.didTailBreak && this.crashElapsed >= 0.7 && this.tailBoomAttached) {
          this.didTailBreak = true;
          this.tailBoomAttached = false;
          const tbVel = this.velocity
            .clone()
            .multiplyScalar(0.5)
            .add(new THREE.Vector3((Math.random() - 0.5) * 14, 11, (Math.random() - 0.5) * 14));
          const wp = this.detachSubAssembly(
            this.tailBoomGroup,
            tbVel,
            new THREE.Vector3(10, -7, 8),
            true,
            true
          );
          this.effects.spawnSubAssemblyBreak(wp, 1.55);
          this.audio.playStructuralSnap();
          this.crashAngVel.y *= -1.25;
        }

        // Check mid-air container / seawall collision for sparky ricochet!
        if (this.wallBounceCooldown <= 0 && this.position.y > 2.4) {
          const hit = world.getWreckCollision(this.position, 2.5);
          if (hit) {
            this.wallBounceCooldown = 0.35;
            this.effects.spawnExplosion(hit.point, 1.25);
            this.effects.spawnDirectedSparks(hit.point, hit.normal, 1.2, 34, 0xffd068, 22);
            this.audio.playStructuralSnap();
            this.velocity.reflect(hit.normal).multiplyScalar(0.58);
          }
        }

        // STAGE 4: Ground Slam -> Transition into SKIDDING!
        if (this.position.y <= 2.15 || Math.abs(this.position.x) > 59 || Math.abs(this.position.z) > 59) {
          this.position.y = Math.max(1.9, this.position.y);
          this.position.x = THREE.MathUtils.clamp(this.position.x, -58, 58);
          this.position.z = THREE.MathUtils.clamp(this.position.z, -58, 58);
          this.root.position.copy(this.position);

          const fwd = new THREE.Vector3(this.velocity.x, 0, this.velocity.z);
          this.effects.spawnGroundCrash(this.position, fwd, 1.45);
          this.audio.playCrashExplosion();
          this.audio.playWreckSkid();

          // Detach landing skids violently on slam
          if (!this.didSkidsBreak) {
            this.didSkidsBreak = true;
            this.detachSubAssembly(
              this.skidsGroup,
              new THREE.Vector3(
                (Math.random() - 0.5) * 18,
                8 + Math.random() * 6,
                (Math.random() - 0.5) * 18
              ),
              new THREE.Vector3(10, 12, 9),
              true,
              false
            );
          }

          // Retain horizontal momentum to skid & plow forward across asphalt (heavy thud, low bounce)
          if (!this.groundBounced) {
            this.groundBounced = true;
            this.velocity.y = 3.4;
            this.velocity.x *= 0.54;
            this.velocity.z *= 0.54;
            this.crashAngVel.multiplyScalar(0.45);
          }
          this.crashStage = 'SKIDDING';
          this.skidElapsed = 0;
          this.hasCrashed = true;
          onCrashImpact(this.position.clone());
        }
      } else if (this.crashStage === 'SKIDDING') {
        this.skidElapsed += dt;
        this.velocity.y -= 24 * dt;
        this.position.addScaledVector(this.velocity, dt);

        // Keep inside dock perimeter
        if (Math.abs(this.position.x) > 57) {
          this.position.x = Math.sign(this.position.x) * 57;
          this.velocity.x *= -0.35;
          this.effects.spawnSparks(this.position, 28, 0xffd066, 18);
        }
        if (Math.abs(this.position.z) > 57) {
          this.position.z = Math.sign(this.position.z) * 57;
          this.velocity.z *= -0.35;
          this.effects.spawnSparks(this.position, 28, 0xffd066, 18);
        }

        if (this.position.y <= 1.72) {
          this.position.y = 1.72;
          this.velocity.y = Math.max(0, -this.velocity.y * 0.22);
          // Heavy asphalt grinding friction
          const hSpeed = Math.hypot(this.velocity.x, this.velocity.z);
          if (hSpeed > 0.2) {
            const decel = 14.5 * dt;
            const scale = Math.max(0, (hSpeed - decel) / hSpeed);
            this.velocity.x *= scale;
            this.velocity.z *= scale;
          }
          // Twin roaring spark & scorch streaks while plowing!
          this.skidTrailTimer -= dt;
          if (this.skidTrailTimer <= 0 && hSpeed > 1.8) {
            this.skidTrailTimer = 0.06;
            const groundPt = new THREE.Vector3(this.position.x, 0.25, this.position.z);
            const backDir = new THREE.Vector3(-this.velocity.x, 0.25, -this.velocity.z).normalize();
            this.effects.spawnDirectedSparks(groundPt, backDir, 0.9, 10, 0xffd268, 16);
            this.effects.spawnSmoke(groundPt, 0x1e2028, 2.2, 2.8, 1.8, false);
            this.effects.spawnScorchDecal(groundPt, 2.0);
          }
        }

        this.root.position.copy(this.position);
        this.root.rotation.x += this.crashAngVel.x * dt;
        this.root.rotation.y += this.crashAngVel.y * dt;
        this.root.rotation.z += this.crashAngVel.z * dt;
        this.crashAngVel.multiplyScalar(Math.max(0, 1 - dt * 2.2));

        const speedNow = Math.hypot(this.velocity.x, this.velocity.z);
        if ((speedNow < 1.2 && this.position.y <= 1.85) || this.skidElapsed > 2.2) {
          this.crashStage = 'SETTLED';
          this.settledElapsed = 0;
        }
      } else if (this.crashStage === 'SETTLED') {
        this.settledElapsed += dt;
        // Continuous burning wreck smoke & flames
        if (emitSmokeNow) {
          this.effects.spawnSmoke(
            this.position.clone().add(new THREE.Vector3(0, 0.6, 0)),
            0xff7b20,
            2.1,
            3.8,
            0.58,
            true
          );
          this.effects.spawnSmoke(
            this.position.clone().add(new THREE.Vector3(0, 2.0, 0)),
            0x15171e,
            3.2,
            5.2,
            2.6,
            false
          );
        }

        // STAGE 5: Delayed Secondary Fuel-Tank Cook-Off Explosion!
        if (!this.hasCookedOff && this.settledElapsed >= 0.72) {
          this.hasCookedOff = true;
          this.effects.spawnCookOffExplosion(this.position);
          this.audio.playCookOffExplosion();
        }
      }

      this.updateHeliRockets(dt, playerPos, onDamagePlayer, onExplosionNearPlayer);
      return;
    }

    // Spin Rotors & fade motion-blur disc
    if (this.isWonky) {
      const stutter = 12 + Math.sin(timeSec * 8.5) * 6.5 + Math.cos(timeSec * 17) * 3.5;
      this.mainRotor.rotation.y += Math.max(3, stutter) * dt;
      this.tailRotor.rotation.x += 16 * dt;
      if (this.rotorDiscMat) this.rotorDiscMat.opacity = 0.03;
    } else {
      this.mainRotor.rotation.y += 28 * dt;
      this.tailRotor.rotation.x += 38 * dt;
      if (this.rotorDiscMat) this.rotorDiscMat.opacity = 0.14;
    }

    if (this.flinchTimer > 0) {
      this.flinchTimer = Math.max(0, this.flinchTimer - dt);
    }

    let desiredPos: THREE.Vector3;

    if (this.isWonky) {
      const sputterSpeed = 0.4 + Math.sin(timeSec * 2.3) * 0.1;
      this.orbitAngle += dt * sputterSpeed * this.orbitDir;
      const wobbleR = 19.4 + Math.sin(timeSec * 1.35) * 3.2;
      const wobbleY = 19.0 + Math.sin(timeSec * 2.9) * 1.15 + Math.cos(timeSec * 5.2) * 0.45;
      desiredPos = new THREE.Vector3(
        Math.cos(this.orbitAngle) * wobbleR,
        wobbleY,
        Math.sin(this.orbitAngle) * wobbleR
      );

      if (emitSmokeNow) {
        this.effects.spawnSmoke(
          this.position.clone().add(new THREE.Vector3(0, 1.5, 0)),
          0x1c1e26,
          1.85,
          3.2,
          1.7,
          false
        );
        if (Math.random() < 0.45) {
          this.effects.spawnSparks(this.position, 6, 0xffaa33, 11);
        }
      }
    } else if (hasExposedFuse) {
      this.orbitAngle += dt * 0.34 * this.orbitDir;
      const centerX = THREE.MathUtils.clamp(playerPos.x * 0.45, -18, 18);
      const centerZ = THREE.MathUtils.clamp(playerPos.z * 0.45, -18, 18);
      const r = 25.5;
      desiredPos = new THREE.Vector3(
        centerX + Math.cos(this.orbitAngle) * r,
        19.5 + Math.sin(timeSec * 1.5) * 1.5,
        centerZ + Math.sin(this.orbitAngle) * r
      );
    } else {
      this.orbitAngle += dt * 0.28 * this.orbitDir;
      const r = 37 + Math.sin(timeSec * 0.45) * 6;
      desiredPos = new THREE.Vector3(
        Math.cos(this.orbitAngle) * r,
        24.5 + Math.sin(timeSec * 0.9) * 2.4,
        Math.sin(this.orbitAngle) * r
      );
    }

    const prevPos = this.position.clone();
    const followRate = this.isWonky ? 2.6 : 1.9;
    this.position.lerp(desiredPos, Math.min(1, dt * followRate));
    if (this.grazeBounceVel.lengthSq() > 0.01) {
      this.position.addScaledVector(this.grazeBounceVel, dt);
      this.grazeBounceVel.multiplyScalar(Math.max(0, 1 - dt * 3.8));
    }
    this.velocity.copy(this.position).sub(prevPos).divideScalar(Math.max(dt, 0.001));

    let targetYaw: number;
    let targetPitch: number;
    let targetRoll: number;

    if (this.isWonky) {
      targetYaw = Math.atan2(-this.velocity.x, -this.velocity.z) + Math.sin(timeSec * 4.2) * 0.45;
      targetPitch = Math.sin(timeSec * 4.8) * 0.32 + Math.cos(timeSec * 8.1) * 0.14;
      targetRoll = 0.28 + Math.sin(timeSec * 5.6) * 0.44 + Math.cos(timeSec * 11.3) * 0.12;
    } else {
      const toPlayerX = playerPos.x - this.position.x;
      const toPlayerZ = playerPos.z - this.position.z;
      targetYaw = Math.atan2(-toPlayerX, -toPlayerZ);
      targetPitch = hasExposedFuse ? 0.22 : -0.1;
      targetRoll =
        Math.sin(timeSec * 1.4) * 0.14 +
        (hasExposedFuse ? 0.16 * this.orbitDir : 0) +
        (this.flinchTimer > 0 ? Math.sin(timeSec * 28) * 0.38 * this.flinchTimer : 0);
    }

    let dYaw = targetYaw - this.currentYaw;
    while (dYaw > Math.PI) dYaw -= Math.PI * 2;
    while (dYaw < -Math.PI) dYaw += Math.PI * 2;
    this.currentYaw += dYaw * Math.min(1, dt * 3.2);
    this.currentPitch = THREE.MathUtils.lerp(this.currentPitch, targetPitch, Math.min(1, dt * 4.5));
    this.currentRoll = THREE.MathUtils.lerp(this.currentRoll, targetRoll, Math.min(1, dt * 5.0));

    this.root.position.copy(this.position);
    this.root.rotation.order = 'YXZ';
    this.root.rotation.y = this.currentYaw;
    this.root.rotation.x = this.currentPitch;
    this.root.rotation.z = this.currentRoll;

    if (allowAttacks && !this.isWonky) {
      this.updateCombatAI(dt, playerPos, playerEyePos, world, onDamagePlayer, onAlert);
    } else {
      this.laserBeamMesh.visible = false;
    }

    this.updateHeliRockets(dt, playerPos, onDamagePlayer, onExplosionNearPlayer);
  }

  private updateCombatAI(
    dt: number,
    playerPos: THREE.Vector3,
    playerEyePos: THREE.Vector3,
    world: DockyardWorld,
    onDamagePlayer: (dmg: number, sourcePos: THREE.Vector3) => void,
    onAlert: (msg: string | null) => void
  ): void {
    this.attackTimer -= dt;

    if (this.attackState === 'COOLDOWN') {
      this.laserBeamMesh.visible = false;
      if (this.attackTimer <= 0) {
        const hasLOS = world.hasLineOfSight(this.position, playerEyePos);
        if (hasLOS && Math.random() < 0.65) {
          this.attackState = 'MINIGUN_WINDUP';
          this.attackTimer = 0.95;
          this.audio.playHeliMinigunSpinup();
          onAlert('MINIGUN LOCK — TAKE COVER!');
        } else {
          this.attackState = 'ROCKET_BARRAGE';
          this.attackTimer = 2.0;
          this.rocketBurstLeft = 3;
          this.rocketBurstCooldown = 0.25;
          onAlert('INCOMING ROCKET BARRAGE!');
        }
      }
    } else if (this.attackState === 'MINIGUN_WINDUP') {
      for (const b of this.minigunBarrels) b.rotation.z += dt * 18;
      const gunWorld = this.position.clone().add(new THREE.Vector3(0, -1.2, 0));
      const targetPt = new THREE.Vector3(playerEyePos.x, playerEyePos.y - 0.3, playerEyePos.z);
      this.laserTmpDir.subVectors(targetPt, gunWorld);
      const beamLen = this.laserTmpDir.length();
      if (beamLen > 0.2) {
        const windupProgress = 1 - Math.max(0, Math.min(1, this.attackTimer / 0.95));
        const radius = THREE.MathUtils.lerp(0.16, 0.045, windupProgress);
        this.laserBeamMesh.position.addVectors(gunWorld, targetPt).multiplyScalar(0.5);
        this.laserBeamMesh.scale.set(radius, beamLen, radius);
        this.laserTmpQuat.setFromUnitVectors(this.laserUpAxis, this.laserTmpDir.normalize());
        this.laserBeamMesh.quaternion.copy(this.laserTmpQuat);
        this.laserBeamMesh.visible = true;
        this.laserMat.color.setHex(windupProgress > 0.65 ? 0xff1e18 : 0xff7028);
        this.laserMat.opacity = 0.48 + 0.45 * Math.sin(this.attackTimer * 40);
      }

      if (this.attackTimer <= 0) {
        this.attackState = 'MINIGUN_FIRE';
        this.attackTimer = 2.1;
        this.minigunShotTimer = 0;
        this.laserBeamMesh.visible = false;
      }
    } else if (this.attackState === 'MINIGUN_FIRE') {
      for (const b of this.minigunBarrels) b.rotation.z += dt * 36;
      this.minigunShotTimer -= dt;
      if (this.minigunShotTimer <= 0) {
        this.minigunShotTimer = 0.12;
        this.fireMinigunRound(playerEyePos, world, onDamagePlayer);
      }
      if (this.attackTimer <= 0) {
        this.attackState = 'COOLDOWN';
        this.attackTimer = 3.2;
        onAlert(null);
      }
    } else if (this.attackState === 'ROCKET_BARRAGE') {
      this.rocketBurstCooldown -= dt;
      if (this.rocketBurstLeft > 0 && this.rocketBurstCooldown <= 0) {
        this.rocketBurstLeft--;
        this.rocketBurstCooldown = 0.42;
        this.launchHeliRocket(playerPos);
      }
      if (this.attackTimer <= 0) {
        this.attackState = 'COOLDOWN';
        this.attackTimer = 3.6;
        onAlert(null);
      }
    }
  }

  private fireMinigunRound(
    playerEyePos: THREE.Vector3,
    world: DockyardWorld,
    onDamagePlayer: (dmg: number, sourcePos: THREE.Vector3) => void
  ): void {
    const gunOrigin = this.position.clone().add(new THREE.Vector3((Math.random() - 0.5) * 3.5, -1.1, 0));
    const aimPoint = playerEyePos.clone().add(
      new THREE.Vector3(
        (Math.random() - 0.5) * 2.7,
        (Math.random() - 0.5) * 1.4,
        (Math.random() - 0.5) * 2.7
      )
    );

    const dir = aimPoint.clone().sub(gunOrigin).normalize();
    const distToPlayer = gunOrigin.distanceTo(aimPoint);

    const ray = new THREE.Raycaster(gunOrigin, dir, 0.5, distToPlayer + 14);
    const coverHits = ray.intersectObjects(world.raycastMeshes, false);

    let endPoint = gunOrigin.clone().addScaledVector(dir, distToPlayer + 8);
    let blockedByCover = false;

    if (coverHits.length > 0) {
      endPoint = coverHits[0].point.clone();
      if (coverHits[0].distance < distToPlayer - 0.4) {
        blockedByCover = true;
      }
      this.effects.spawnSparks(endPoint, 6, 0xffd066, 11);
    }

    this.effects.spawnMuzzleFlare(gunOrigin, 0.85, 0xffba42, 0.06);
    this.effects.spawnTracer(gunOrigin, endPoint, 0xffcf5a, 0.09, 0.065);
    this.audio.playHeliMinigunShot();

    if (!blockedByCover) {
      const toPlayer = playerEyePos.clone().sub(gunOrigin);
      const proj = toPlayer.dot(dir);
      if (proj > 0) {
        const closest = gunOrigin.clone().addScaledVector(dir, proj);
        if (closest.distanceTo(playerEyePos) < 1.1) {
          onDamagePlayer(8, this.position);
        }
      }
    }
  }

  private launchHeliRocket(playerPos: THREE.Vector3): void {
    const startPos = this.position.clone().add(new THREE.Vector3((Math.random() - 0.5) * 4, -1.2, 0));
    const targetPos = new THREE.Vector3(
      THREE.MathUtils.clamp(playerPos.x + (Math.random() - 0.5) * 7.5, -56, 56),
      0.12,
      THREE.MathUtils.clamp(playerPos.z + (Math.random() - 0.5) * 7.5, -56, 56)
    );

    const rocketGroup = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.16, 1.35, 8),
      this.darkMetalMat
    );
    body.rotation.x = Math.PI / 2;
    rocketGroup.add(body);
    const glowSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.textures.sprites.flare,
        color: 0xff9a38,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    glowSprite.position.z = 0.78;
    glowSprite.scale.setScalar(1.35);
    rocketGroup.add(glowSprite);
    rocketGroup.position.copy(startPos);
    this.scene.add(rocketGroup);

    // Dual-ring pulsing ground warning target marker with closing inner ring
    const markerGroup = new THREE.Group();
    markerGroup.position.set(targetPos.x, 0.14, targetPos.z);

    const outerMat = new THREE.MeshBasicMaterial({
      color: 0xff3426,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const outerRing = new THREE.Mesh(new THREE.RingGeometry(2.9, 3.6, 28), outerMat);
    outerRing.rotation.x = -Math.PI / 2;
    markerGroup.add(outerRing);

    const innerMat = new THREE.MeshBasicMaterial({
      color: 0xffaa38,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.8,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerRing = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.9, 24), innerMat);
    innerRing.rotation.x = -Math.PI / 2;
    markerGroup.add(innerRing);
    this.scene.add(markerGroup);

    this.heliRockets.push({
      mesh: rocketGroup,
      markerMesh: markerGroup,
      innerRing,
      startPos,
      targetPos,
      progress: 0,
      duration: 1.65,
    });
    this.audio.playRocketLaunch();
  }

  private updateHeliRockets(
    dt: number,
    playerPos: THREE.Vector3,
    onDamagePlayer: (dmg: number, sourcePos: THREE.Vector3) => void,
    onExplosionNearPlayer?: (pos: THREE.Vector3, dist: number) => void
  ): void {
    for (let i = this.heliRockets.length - 1; i >= 0; i--) {
      const r = this.heliRockets[i];
      r.progress += dt / r.duration;
      const t = Math.min(1, r.progress);

      const pos = new THREE.Vector3().lerpVectors(r.startPos, r.targetPos, t);
      pos.y += Math.sin(t * Math.PI) * 3.5;
      r.mesh.lookAt(r.targetPos);
      r.mesh.position.copy(pos);

      // Animate closing countdown inner ring
      const closeScale = Math.max(0.25, 3.8 * (1 - t));
      r.innerRing.scale.setScalar(closeScale);

      if (Math.random() < 0.65) {
        this.effects.spawnSmoke(pos, 0x555a66, 0.85, 0.6, 0.55, false);
      }

      if (r.progress >= 1) {
        this.effects.spawnExplosion(r.targetPos, 1.15);
        this.effects.spawnScorchDecal(r.targetPos, 1.6);
        this.scene.remove(r.mesh);
        this.scene.remove(r.markerMesh);
        this.heliRockets.splice(i, 1);

        const dist = Math.hypot(playerPos.x - r.targetPos.x, playerPos.z - r.targetPos.z);
        if (dist < 18 && onExplosionNearPlayer) {
          onExplosionNearPlayer(r.targetPos, dist);
        }
        if (dist < 4.5 && playerPos.y < 3.5) {
          const dmg = Math.round(28 * (1 - dist / 5.2));
          onDamagePlayer(Math.max(10, dmg), r.targetPos);
        }
      }
    }
  }
}
