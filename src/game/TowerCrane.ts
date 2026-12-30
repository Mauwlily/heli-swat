import * as THREE from 'three';
import type { AudioEngine } from './AudioEngine';
import type { EffectsManager } from './Effects';
import { CraneDashDisplay, type DockyardTextures } from './Textures';
import { Spring1D, type TraumaSample, expDecayFactor } from './feelMath';
import {
  CRANE_CRUSHING_SPEED_MS,
  CRANE_LETHAL_SPEED_MS,
  CRANE_MAX_THROTTLE_SPEED,
  checkSweptBoomHit,
  createInitialCraneSlewState,
  resolveBoomSolidCollision,
  stepCraneSlew,
  type BoomSweepHit,
  type CraneSlewState,
  type ImpactMomentumTransfer,
  type SolidBoomResolution,
} from './swatMath';

export interface CraneTelemetry {
  angularVelocity: number;
  tipSpeedKmh: number;
  /** 0..1 normalized against crushing tip speed (lethal line sits near 0.64) */
  momentumFrac: number;
  isLethalMomentum: boolean;
  isCrushingMomentum: boolean;
  isBraking: boolean;
  isFullThrottle: boolean;
  dieselLoad: number;
  brakeHeat: number;
  slewDir: number;
}

export class TowerCrane {
  public readonly pivotPos = new THREE.Vector3(0, 19.0, 0);
  public readonly boomBackR = -12.6; // rear counterweight boom extent
  public readonly boomMinR = 8.5;
  public readonly boomMaxR = 26.8;
  public readonly boomHalfThickness = 1.65;
  public readonly mastRadius = 2.6;
  public readonly mastMaxY = 25.8;

  public isOccupied = false;
  public isCoastingCinematic = false;

  private slewState: CraneSlewState = createInitialCraneSlewState(0);
  private prevEffectiveYaw = 0;
  private slewInput = 0;
  private fullThrottle = false;
  private braking = false;
  private wasBraking = false;
  private prevSlewInput = 0;
  private wasLethalSpeed = false;

  // Cab free-look offsets (radians relative to cab forward)
  private cabLookYaw = 0;
  private cabLookPitch = -0.05;

  // Inertial cab & hook physical cues
  private cabSwayRoll = 0;
  private cabSwayPitch = 0;
  private hookRoll = 0;
  private hookRollVel = 0;
  private hookPitch = 0;
  private hookPitchVel = 0;

  private recoilAmp = 0;
  private recoilPhase = 0;
  private scrapeFxCooldown = 0;
  private exhaustTimer = 0;
  private brakeSparkTimer = 0;
  private readonly fovKickSpring = new Spring1D(135, 16);

  public readonly turntable = new THREE.Group();
  private readonly boomGroup = new THREE.Group();
  private readonly hookPendulumGroup = new THREE.Group();
  private readonly leftLever: THREE.Mesh;
  private readonly rightLever: THREE.Mesh;
  private readonly brakeLever: THREE.Mesh;
  private readonly exhaustAnchor = new THREE.Object3D();
  private readonly slewRingAnchor = new THREE.Object3D();
  private readonly cabBeaconLight: THREE.PointLight;
  private readonly cabInteriorLight: THREE.PointLight;
  private readonly cabBeaconRing: THREE.Mesh;
  private readonly cabStrobeRotor: THREE.Group;
  private readonly cabStrobeMat: THREE.MeshBasicMaterial;
  private readonly jibWorkLight: THREE.SpotLight;
  private readonly apexBeaconMat: THREE.MeshBasicMaterial;
  private readonly dashDisplay = new CraneDashDisplay();

  private readonly audio: AudioEngine;
  private readonly effects: EffectsManager;

  constructor(
    scene: THREE.Scene,
    textures: DockyardTextures,
    audio: AudioEngine,
    effects: EffectsManager
  ) {
    this.audio = audio;
    this.effects = effects;
    this.turntable.position.copy(this.pivotPos);
    this.turntable.add(this.boomGroup);

    const parts = this.buildCraneAssembly(scene, textures);
    this.leftLever = parts.leftLever;
    this.rightLever = parts.rightLever;
    this.brakeLever = parts.brakeLever;
    this.cabBeaconLight = parts.cabBeaconLight;
    this.cabInteriorLight = parts.cabInteriorLight;
    this.cabBeaconRing = parts.cabBeaconRing;
    this.cabStrobeRotor = parts.cabStrobeRotor;
    this.cabStrobeMat = parts.cabStrobeMat;
    this.jibWorkLight = parts.jibWorkLight;
    this.apexBeaconMat = parts.apexBeaconMat;

    scene.add(this.turntable);
  }

  public get yaw(): number {
    return this.slewState.yaw;
  }

  public get effectiveBoomYaw(): number {
    return this.slewState.yaw + this.slewState.boomFlex;
  }

  public get angularVelocity(): number {
    return this.slewState.angularVelocity;
  }

  public getTelemetry(): CraneTelemetry {
    // Tip speed evaluated at representative strike head radius (24m)
    const tipSpeedMs = Math.abs(this.slewState.angularVelocity) * 24.0;
    const tipSpeedKmh = tipSpeedMs * 3.6;
    const maxRefSpeedMs = CRANE_MAX_THROTTLE_SPEED * 24.0;
    const momentumFrac = Math.max(0, Math.min(1, tipSpeedMs / maxRefSpeedMs));
    return {
      angularVelocity: this.slewState.angularVelocity,
      tipSpeedKmh,
      momentumFrac,
      isLethalMomentum: tipSpeedMs >= CRANE_LETHAL_SPEED_MS,
      isCrushingMomentum: tipSpeedMs >= CRANE_CRUSHING_SPEED_MS,
      isBraking: this.braking,
      isFullThrottle: this.fullThrottle,
      dieselLoad: this.slewState.dieselLoad,
      brakeHeat: this.slewState.brakeHeat,
      slewDir: this.slewInput,
    };
  }

  private buildCraneAssembly(scene: THREE.Scene, textures: DockyardTextures) {
    const yellowMat = new THREE.MeshStandardMaterial({
      color: 0xd99c18,
      roughness: 0.48,
      metalness: 0.48,
      envMapIntensity: 0.95,
    });
    const darkSteel = new THREE.MeshStandardMaterial({
      color: 0x20252d,
      roughness: 0.56,
      metalness: 0.72,
      envMapIntensity: 0.95,
    });
    const weatheredSteel = new THREE.MeshStandardMaterial({
      map: textures.gunmetal.map,
      bumpMap: textures.gunmetal.bumpMap,
      bumpScale: 0.08,
      roughnessMap: textures.gunmetal.roughnessMap,
      color: 0x383f49,
      roughness: 0.92,
      metalness: 0.68,
      envMapIntensity: 0.9,
    });
    const rustIron = new THREE.MeshStandardMaterial({
      color: 0x4a3326,
      roughness: 0.82,
      metalness: 0.45,
    });
    const hazardMat = new THREE.MeshStandardMaterial({
      map: textures.hazard.map,
      bumpMap: textures.hazard.bumpMap,
      bumpScale: 0.05,
      roughnessMap: textures.hazard.roughnessMap,
      roughness: 1.0,
      metalness: 0.28,
    });
    const concreteMat = new THREE.MeshStandardMaterial({
      map: textures.concrete.map,
      bumpMap: textures.concrete.bumpMap,
      bumpScale: 0.07,
      roughnessMap: textures.concrete.roughnessMap,
      roughness: 1.0,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x7ba8c7,
      transparent: true,
      opacity: 0.14,
      roughness: 0.14,
      metalness: 0.72,
      envMapIntensity: 1.15,
    });

    // Slewing ring gear base + heavy tooth collar
    const slewRing = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.62, 0.86, 24), darkSteel);
    slewRing.position.y = -0.36;
    this.turntable.add(slewRing);

    const gearCollar = new THREE.Mesh(new THREE.CylinderGeometry(2.68, 2.68, 0.26, 24), rustIron);
    gearCollar.position.y = -0.18;
    this.turntable.add(gearCollar);

    this.slewRingAnchor.position.set(0, -0.25, -2.5);
    this.turntable.add(this.slewRingAnchor);

    // Apex A-frame tower above cab
    const apexLeft = new THREE.Mesh(new THREE.BoxGeometry(0.38, 6.5, 0.38), yellowMat);
    apexLeft.position.set(-1.02, 3.28, 0.5);
    apexLeft.rotation.z = -0.18;
    this.turntable.add(apexLeft);
    const apexRight = apexLeft.clone();
    apexRight.position.x = 1.02;
    apexRight.rotation.z = 0.18;
    this.turntable.add(apexRight);

    const apexCap = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.48, 1.0), darkSteel);
    apexCap.position.set(0, 6.5, 0.5);
    this.turntable.add(apexCap);

    // Blinking red aviation obstruction beacon at apex + boom tip
    const apexBeaconMat = new THREE.MeshBasicMaterial({ color: 0xff3b28 });
    const apexBulb = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 10), apexBeaconMat);
    apexBulb.position.set(0, 6.98, 0.5);
    this.turntable.add(apexBulb);

    // Rear Counterweight Boom (+Z direction) + Diesel Generator & Exhaust Stack
    const counterBoom = new THREE.Mesh(new THREE.BoxGeometry(1.85, 1.48, 11.8), yellowMat);
    counterBoom.position.set(0, 0.62, 6.5);
    counterBoom.castShadow = true;
    this.turntable.add(counterBoom);

    // Multi-slab precast concrete ballast blocks
    for (let bi = 0; bi < 3; bi++) {
      const slab = new THREE.Mesh(new THREE.BoxGeometry(3.65, 2.4, 1.08), concreteMat);
      slab.position.set(0, 0.85, 9.5 + bi * 1.22);
      slab.castShadow = true;
      this.turntable.add(slab);
    }

    // Diesel machinery house behind cab (+Z)
    const engineHouse = new THREE.Mesh(new THREE.BoxGeometry(2.35, 1.85, 3.4), weatheredSteel);
    engineHouse.position.set(0, 1.82, 4.1);
    engineHouse.castShadow = true;
    this.turntable.add(engineHouse);

    // Vertical rusted diesel exhaust stack
    const exhaustPipe = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.17, 2.35, 10), rustIron);
    exhaustPipe.position.set(-0.95, 3.65, 3.85);
    this.turntable.add(exhaustPipe);

    const exhaustCap = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.14, 0.24, 10), darkSteel);
    exhaustCap.position.set(-0.95, 4.86, 3.85);
    this.turntable.add(exhaustCap);

    this.exhaustAnchor.position.set(-0.95, 5.05, 3.85);
    this.turntable.add(this.exhaustAnchor);

    // Rear stay cable
    const cableMat = new THREE.MeshBasicMaterial({ color: 0x1a1e24 });
    const backCableLen = Math.hypot(10.5, 4.8);
    const backCable = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, backCableLen, 6), cableMat);
    backCable.position.set(0, 3.9, 5.6);
    backCable.rotation.x = -(Math.PI / 2 - Math.atan2(4.8, 10.5));
    this.turntable.add(backCable);

    // =========================================================================
    // MASSIVE 26.5m FORWARD STEEL LATTICE BOOM (child of boomGroup for flex!)
    // =========================================================================
    const boomLen = 26.2;
    for (const sx of [-0.95, 0.95]) {
      const lowerChord = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, boomLen), yellowMat);
      lowerChord.position.set(sx, -0.35, -boomLen * 0.5 - 0.8);
      lowerChord.castShadow = true;
      this.boomGroup.add(lowerChord);
    }
    const topChord = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.34, boomLen), yellowMat);
    topChord.position.set(0, 1.55, -boomLen * 0.5 - 0.8);
    topChord.castShadow = true;
    this.boomGroup.add(topChord);

    const segments = 11;
    const segLen = boomLen / segments;
    for (let i = 0; i < segments; i++) {
      const zPos = -1.6 - i * segLen;
      const floorStrut = new THREE.Mesh(new THREE.BoxGeometry(1.92, 0.17, 0.17), darkSteel);
      floorStrut.position.set(0, -0.35, zPos);
      this.boomGroup.add(floorStrut);

      for (const sx of [-1, 1]) {
        const rib = new THREE.Mesh(new THREE.BoxGeometry(0.17, 2.15, 0.17), yellowMat);
        rib.position.set(sx * 0.48, 0.6, zPos);
        rib.rotation.z = sx * 0.44;
        this.boomGroup.add(rib);
      }
    }

    // Twin heavy suspension steel cables connected to jib
    const cableLen = Math.hypot(23, 4.8);
    for (const sx of [-0.22, 0.22]) {
      const frontCable = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, cableLen, 6), cableMat);
      frontCable.position.set(sx, 3.8, -11.8);
      frontCable.rotation.x = Math.PI / 2 - Math.atan2(4.8, 23);
      this.boomGroup.add(frontCable);
    }

    // Aviation tip marker light
    const tipBulb = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 10), apexBeaconMat);
    tipBulb.position.set(0, 2.08, -25.4);
    this.boomGroup.add(tipBulb);

    // =========================================================================
    // RAW INDUSTRIAL RIVETED STEEL WRECKING-BEAM BUMPER (z = -22.4 to -26.8)
    // =========================================================================
    const beamCore = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.75, 4.6), weatheredSteel);
    beamCore.position.set(0, 0.35, -24.7);
    beamCore.castShadow = true;
    this.boomGroup.add(beamCore);

    // Heavy horizontal I-beam steel rubbing flanges
    for (const sy of [-0.95, 0.35, 1.55]) {
      const flange = new THREE.Mesh(new THREE.BoxGeometry(3.45, 0.34, 4.2), darkSteel);
      flange.position.set(0, sy, -24.7);
      flange.castShadow = true;
      this.boomGroup.add(flange);
    }

    // Scuffed yellow/black steel bumper cheek plates on both strike faces
    for (const sx of [-1.45, 1.45]) {
      const cheekPlate = new THREE.Mesh(new THREE.BoxGeometry(0.32, 2.25, 3.5), hazardMat);
      cheekPlate.position.set(sx, 0.35, -24.7);
      cheekPlate.castShadow = true;
      this.boomGroup.add(cheekPlate);
    }

    // Diagonal steel gusset braces anchoring bumper to lattice chords
    for (const sx of [-1.05, 1.05]) {
      const brace = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, 3.8), rustIron);
      brace.position.set(sx, 0.45, -21.4);
      brace.rotation.y = sx > 0 ? 0.16 : -0.16;
      this.boomGroup.add(brace);
    }

    // =========================================================================
    // SLUNG MULTI-TON STEEL HOOK BLOCK & HANGING CHAINS (Centrifugal Sway!)
    // =========================================================================
    const trolley = new THREE.Mesh(new THREE.BoxGeometry(2.15, 0.45, 1.85), darkSteel);
    trolley.position.set(0, -0.68, -23.4);
    this.boomGroup.add(trolley);

    this.hookPendulumGroup.position.set(0, -0.9, -23.4);
    this.boomGroup.add(this.hookPendulumGroup);

    // Twin wire-rope cables down to sheave block
    for (const sx of [-0.42, 0.42]) {
      const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 3.4, 6), cableMat);
      rope.position.set(sx, -1.7, 0);
      this.hookPendulumGroup.add(rope);
    }

    // Massive hazard-striped iron sheave block
    const sheaveBlock = new THREE.Mesh(new THREE.BoxGeometry(1.25, 1.45, 0.92), hazardMat);
    sheaveBlock.position.set(0, -3.55, 0);
    sheaveBlock.castShadow = true;
    this.hookPendulumGroup.add(sheaveBlock);

    const sheaveBand = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.35, 1.02), darkSteel);
    sheaveBand.position.set(0, -3.55, 0);
    this.hookPendulumGroup.add(sheaveBand);

    // Forged steel crane hook + dangling ballast chain loop
    const hookShank = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.72, 8), rustIron);
    hookShank.position.set(0, -4.55, 0);
    this.hookPendulumGroup.add(hookShank);

    const hookCurve = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.13, 8, 14, Math.PI * 1.35), rustIron);
    hookCurve.position.set(0.15, -5.05, 0);
    hookCurve.rotation.z = Math.PI * 0.85;
    this.hookPendulumGroup.add(hookCurve);

    // Twin warm halogen work lamps mounted on forward boom underside
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xffe4b0 });
    for (const sx of [-0.85, 0.85]) {
      const housing = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.24, 0.34), darkSteel);
      housing.position.set(sx, -0.58, -5.4);
      this.boomGroup.add(housing);
      const lens = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.18), lampMat);
      lens.position.set(sx, -0.58, -5.58);
      lens.rotation.y = Math.PI;
      this.boomGroup.add(lens);
    }

    const jibWorkLight = new THREE.SpotLight(0xffdca0, 0, 44, Math.PI / 4, 0.45, 1.2);
    jibWorkLight.position.set(0, -0.5, -5.6);
    jibWorkLight.target.position.set(0, 0.2, -25.0);
    this.boomGroup.add(jibWorkLight);
    this.boomGroup.add(jibWorkLight.target);

    // =========================================================================
    // PANORAMIC OPERATOR CAB
    // =========================================================================
    const cabGroup = new THREE.Group();
    cabGroup.position.set(2.15, 0.25, -1.6);
    this.turntable.add(cabGroup);

    const cabFloor = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.24, 3.0), darkSteel);
    cabFloor.position.y = -1.1;
    cabGroup.add(cabFloor);

    const cabRoof = new THREE.Mesh(new THREE.BoxGeometry(2.55, 0.24, 3.15), yellowMat);
    cabRoof.position.y = 1.45;
    cabRoof.castShadow = true;
    cabGroup.add(cabRoof);

    // Cab roof rotating industrial amber safety strobe
    const strobeBase = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.16, 10), darkSteel);
    strobeBase.position.set(0, 1.65, -0.75);
    cabGroup.add(strobeBase);

    const cabStrobeMat = new THREE.MeshBasicMaterial({ color: 0xff9b1e });
    const strobeDome = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 0.24, 10), cabStrobeMat);
    strobeDome.position.set(0, 1.84, -0.75);
    cabGroup.add(strobeDome);

    const cabStrobeRotor = new THREE.Group();
    cabStrobeRotor.position.set(0, 1.84, -0.75);
    cabGroup.add(cabStrobeRotor);

    for (const sx of [-1.15, 1.15]) {
      for (const sz of [-1.42, 1.42]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.55, 0.14), darkSteel);
        post.position.set(sx, 0.18, sz);
        cabGroup.add(post);
      }
    }

    const sideGlass = new THREE.Mesh(new THREE.BoxGeometry(0.06, 2.1, 2.6), glassMat);
    sideGlass.position.set(1.15, 0.2, 0);
    cabGroup.add(sideGlass);

    // Operator dashboard console + LIVE rugged industrial CRT monitor
    const dash = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.56, 0.72), darkSteel);
    dash.position.set(0, -0.72, -1.05);
    cabGroup.add(dash);

    const screenMat = new THREE.MeshBasicMaterial({
      map: this.dashDisplay.texture,
    });
    const dashScreen = new THREE.Mesh(new THREE.PlaneGeometry(1.42, 0.52), screenMat);
    dashScreen.position.set(0, -0.28, -0.74);
    dashScreen.rotation.x = -0.62;
    cabGroup.add(dashScreen);

    const leverGeo = new THREE.CylinderGeometry(0.04, 0.04, 0.54, 8);
    const knobGeo = new THREE.SphereGeometry(0.065, 8, 8);

    const leftLever = new THREE.Mesh(leverGeo, yellowMat);
    leftLever.position.set(-0.72, -0.35, -0.82);
    const leftKnob = new THREE.Mesh(knobGeo, darkSteel);
    leftKnob.position.y = 0.28;
    leftLever.add(leftKnob);
    cabGroup.add(leftLever);

    const rightLever = new THREE.Mesh(leverGeo, yellowMat);
    rightLever.position.set(0.72, -0.35, -0.82);
    const rightKnob = new THREE.Mesh(knobGeo, darkSteel);
    rightKnob.position.y = 0.28;
    rightLever.add(rightKnob);
    cabGroup.add(rightLever);

    // Mechanical slew brake hand-lever (red handle)
    const brakeMat = new THREE.MeshStandardMaterial({ color: 0xb82e20, roughness: 0.45, metalness: 0.35 });
    const brakeLever = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.48, 8), brakeMat);
    brakeLever.position.set(-0.92, -0.4, -0.58);
    cabGroup.add(brakeLever);

    const cabInteriorLight = new THREE.PointLight(0xffa43c, 0.55, 6);
    cabInteriorLight.position.set(0, 0.9, -0.4);
    cabGroup.add(cabInteriorLight);

    const cabBeaconLight = new THREE.PointLight(0xffb82e, 0, 24);
    cabBeaconLight.position.set(0, 2.2, 0);
    cabGroup.add(cabBeaconLight);

    const cabBeaconRing = new THREE.Mesh(
      new THREE.RingGeometry(2.6, 3.25, 28),
      new THREE.MeshBasicMaterial({
        color: 0xffc83b,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    cabBeaconRing.rotation.x = -Math.PI / 2;
    cabBeaconRing.position.set(-4.2, 17.85, 5.2);
    cabBeaconRing.visible = false;
    scene.add(cabBeaconRing);

    return {
      leftLever,
      rightLever,
      brakeLever,
      cabBeaconLight,
      cabInteriorLight,
      cabBeaconRing,
      cabStrobeRotor,
      cabStrobeMat,
      jibWorkLight,
      apexBeaconMat,
    };
  }

  public reset(): void {
    this.slewState = createInitialCraneSlewState(0);
    this.prevEffectiveYaw = 0;
    this.isOccupied = false;
    this.isCoastingCinematic = false;
    this.slewInput = 0;
    this.prevSlewInput = 0;
    this.fullThrottle = false;
    this.braking = false;
    this.wasBraking = false;
    this.wasLethalSpeed = false;
    this.cabLookYaw = 0;
    this.cabLookPitch = -0.05;
    this.cabSwayRoll = 0;
    this.cabSwayPitch = 0;
    this.hookRoll = 0;
    this.hookRollVel = 0;
    this.hookPitch = 0;
    this.hookPitchVel = 0;
    this.recoilAmp = 0;
    this.scrapeFxCooldown = 0;
    this.exhaustTimer = 0;
    this.brakeSparkTimer = 0;
    this.fovKickSpring.reset();
    this.turntable.rotation.set(0, 0, 0);
    this.boomGroup.rotation.set(0, 0, 0);
    this.hookPendulumGroup.rotation.set(0, 0, 0);
    this.cabBeaconLight.intensity = 0;
    this.cabBeaconRing.visible = false;
    this.jibWorkLight.intensity = 0;
    this.audio.updateCraneAudio(false, 0, 0, false, false);
  }

  public enterCab(heliPos: THREE.Vector3): void {
    this.isOccupied = true;
    this.isCoastingCinematic = false;
    this.slewInput = 0;
    this.prevSlewInput = 0;
    this.fullThrottle = false;
    this.braking = false;
    this.wasBraking = false;
    this.wasLethalSpeed = false;
    this.scrapeFxCooldown = 0;
    this.cabLookYaw = 0.25;
    this.cabLookPitch = -0.04;
    this.fovKickSpring.reset();

    // Start the boom cleanly offset behind/beside the helicopter so it never spawns overlapping it
    const heliAngle = Math.atan2(-heliPos.x, -heliPos.z);
    const startYaw = heliAngle - 0.95;
    this.slewState = createInitialCraneSlewState(startYaw);
    this.prevEffectiveYaw = startYaw;
    this.turntable.rotation.y = startYaw;
    this.boomGroup.rotation.y = 0;
    this.jibWorkLight.intensity = 22;
  }

  public exitCab(): void {
    this.isOccupied = false;
    this.isCoastingCinematic = false;
    this.slewInput = 0;
    this.prevSlewInput = 0;
    this.fullThrottle = false;
    this.braking = false;
    this.wasBraking = false;
    this.jibWorkLight.intensity = 0;
    this.audio.updateCraneAudio(false, 0, 0, false, false);
  }

  /**
   * Transitions the crane into passive heavy coasting during CRASH_CINEMATIC so the
   * 40-ton boom visibly decelerates, flexes, and shudders to a stop after impact.
   */
  public startCoastAfterKnockout(): void {
    this.isOccupied = false;
    this.isCoastingCinematic = true;
    this.slewInput = 0;
    this.fullThrottle = false;
    this.braking = false;
  }

  public setSlewKeyInput(dir: number): void {
    const clamped = Math.max(-1, Math.min(1, dir));
    if (this.isOccupied && clamped !== 0 && clamped !== this.prevSlewInput) {
      const isReversal =
        Math.abs(this.slewState.angularVelocity) > 0.2 &&
        Math.sign(this.slewState.angularVelocity) !== Math.sign(clamped);
      this.audio.playCraneClutchEngage(isReversal);
    }
    this.prevSlewInput = clamped;
    this.slewInput = clamped;
  }

  public setThrottleHeld(held: boolean): void {
    this.fullThrottle = this.isOccupied && held;
  }

  public setBrakeHeld(held: boolean): void {
    const next = this.isOccupied && held;
    if (next && !this.wasBraking && Math.abs(this.slewState.angularVelocity) > 0.14) {
      this.audio.playCraneBrakeClamp();
    }
    this.wasBraking = next;
    this.braking = next;
  }

  public applyCabLookDelta(dx: number, dy: number): void {
    if (!this.isOccupied) return;
    this.cabLookYaw = THREE.MathUtils.clamp(this.cabLookYaw - dx * 0.0021, -0.98, 0.98);
    this.cabLookPitch = THREE.MathUtils.clamp(this.cabLookPitch - dy * 0.0018, -0.42, 0.48);
  }

  /**
   * Applies conservation-of-momentum deceleration + torsional steel truss recoil on contact.
   */
  public applyImpactRecoil(transfer: ImpactMomentumTransfer, isKnockout: boolean): void {
    this.slewState = {
      ...this.slewState,
      angularVelocity: transfer.nextCraneAngularVelocity,
      boomFlexVelocity: this.slewState.boomFlexVelocity + transfer.boomFlexVelocityKick,
    };
    this.recoilAmp = isKnockout ? 0.085 : 0.036;
    this.recoilPhase = 0;
    this.fovKickSpring.impulse(isKnockout ? 28 : 10);
    if (!isKnockout) {
      this.scrapeFxCooldown = 0.42;
    }
  }

  public canPlayScrapeFx(): boolean {
    return this.scrapeFxCooldown <= 0;
  }

  public consumeScrapeFxCooldown(): void {
    this.scrapeFxCooldown = 0.42;
  }

  public isHeliInStrikeRange(heliPos: THREE.Vector3): boolean {
    const horizDist = Math.hypot(heliPos.x - this.pivotPos.x, heliPos.z - this.pivotPos.z);
    const dy = Math.abs(heliPos.y - this.pivotPos.y);
    return horizDist >= this.boomMinR - 3 && horizDist <= this.boomMaxR + 3.5 && dy <= 5.8;
  }

  /**
   * Unconditional hard solid collision check against the full crane boom (forward jib +
   * rear counterweight) and central mast. Call every frame when helicopter is not crashing.
   */
  public resolveSolidCollision(
    prevHeliPos: THREE.Vector3,
    heliPos: THREE.Vector3,
    heliRadius = 4.6
  ): SolidBoomResolution {
    return resolveBoomSolidCollision({
      pivot: { x: this.pivotPos.x, y: this.pivotPos.y + 0.35, z: this.pivotPos.z },
      boomYaw: this.effectiveBoomYaw,
      rBack: this.boomBackR,
      rFront: this.boomMaxR,
      boomRadius: this.boomHalfThickness,
      mastRadius: this.mastRadius,
      mastMaxY: this.mastMaxY,
      prevTargetCenter: { x: prevHeliPos.x, y: prevHeliPos.y, z: prevHeliPos.z },
      targetCenter: { x: heliPos.x, y: heliPos.y, z: heliPos.z },
      targetRadius: heliRadius,
    });
  }

  public update(
    dt: number,
    timeSec: number,
    camera: THREE.PerspectiveCamera,
    prevHeliPos: THREE.Vector3,
    heliPos: THREE.Vector3,
    heliVel: THREE.Vector3,
    highlightCrane: boolean,
    checkCollision: boolean,
    trauma: TraumaSample
  ): BoomSweepHit | null {
    // Blinking aviation obstruction lights
    const blink = Math.sin(timeSec * 3.6) > 0.58;
    this.apexBeaconMat.color.setHex(blink ? 0xff4030 : 0x38100d);

    // Cab roof amber safety strobe when active or unlocked
    const strobeOn = this.isOccupied || highlightCrane;
    const strobePulse = strobeOn && Math.sin(timeSec * 13.5) > 0.15;
    this.cabStrobeMat.color.setHex(strobePulse ? 0xffb830 : 0x4c2d0c);
    this.cabStrobeRotor.rotation.y += dt * 9.0;

    // Damped structural recoil vibration after impact
    if (this.recoilAmp > 0.001) {
      this.recoilPhase += dt * 28;
      this.recoilAmp *= Math.max(0, 1 - dt * 3.2);
    } else {
      this.recoilAmp = 0;
    }

    // Highlight beacon when unlocked
    this.cabBeaconRing.visible = highlightCrane && !this.isOccupied && !this.isCoastingCinematic;
    if (this.cabBeaconRing.visible) {
      this.cabBeaconLight.intensity = 4.0 + Math.sin(timeSec * 6.0) * 2.0;
      this.cabBeaconRing.scale.setScalar(1.0 + Math.sin(timeSec * 4.8) * 0.14);
    } else {
      this.cabBeaconLight.intensity = 0;
    }

    if (this.scrapeFxCooldown > 0) {
      this.scrapeFxCooldown = Math.max(0, this.scrapeFxCooldown - dt);
    }

    this.prevEffectiveYaw = this.effectiveBoomYaw;
    const fovKick = this.fovKickSpring.step(dt);

    // Step crane rotational dynamics
    if (this.isOccupied || this.isCoastingCinematic) {
      this.slewState = stepCraneSlew(this.slewState, {
        slewDir: this.isOccupied ? this.slewInput : 0,
        fullThrottle: this.isOccupied && this.fullThrottle,
        braking: this.isOccupied && this.braking,
        dt,
      });

      const omega = this.slewState.angularVelocity;
      const accel = this.slewState.angularAcceleration;

      // Inertial cab tilt/sway reacting to torque & braking
      const targetSwayRoll = THREE.MathUtils.clamp(-accel * 0.022 - omega * 0.014, -0.065, 0.065);
      const targetSwayPitch = THREE.MathUtils.clamp(Math.abs(accel) * 0.008, -0.025, 0.025);
      const swayEase = expDecayFactor(7.5, dt);
      this.cabSwayRoll += (targetSwayRoll - this.cabSwayRoll) * swayEase;
      this.cabSwayPitch += (targetSwayPitch - this.cabSwayPitch) * swayEase;

      // Multi-ton hanging hook block pendulum sway (tangential lag + outward centrifugal flare!)
      const rHook = 23.4;
      const targetHookRoll = THREE.MathUtils.clamp(accel * 0.24 + omega * 0.18, -0.58, 0.58);
      const centrifugal = (omega * omega * rHook) / 9.81; // g-force outward
      const targetHookPitch = THREE.MathUtils.clamp(Math.atan(centrifugal * 0.28), 0, 0.62);

      const hookStiff = 12.5;
      const hookDamp = 2.6;
      this.hookRollVel += ((targetHookRoll - this.hookRoll) * hookStiff - this.hookRollVel * hookDamp) * dt;
      this.hookRoll = THREE.MathUtils.clamp(this.hookRoll + this.hookRollVel * dt, -0.72, 0.72);
      this.hookPitchVel += ((targetHookPitch - this.hookPitch) * hookStiff - this.hookPitchVel * hookDamp) * dt;
      this.hookPitch = THREE.MathUtils.clamp(this.hookPitch + this.hookPitchVel * dt, -0.35, 0.72);

      this.turntable.rotation.set(
        Math.sin(this.recoilPhase) * this.recoilAmp * 0.45 + this.cabSwayPitch,
        this.slewState.yaw,
        Math.cos(this.recoilPhase * 1.15) * this.recoilAmp + this.cabSwayRoll
      );
      this.boomGroup.rotation.y = this.slewState.boomFlex;
      this.hookPendulumGroup.rotation.set(this.hookPitch, 0, this.hookRoll);

      // Diesel exhaust smoke puffs from rear stack scaled by dieselLoad
      this.exhaustTimer -= dt;
      if (this.exhaustTimer <= 0) {
        const load = this.slewState.dieselLoad;
        this.exhaustTimer = THREE.MathUtils.lerp(0.32, 0.055, load);
        const ep = new THREE.Vector3();
        this.exhaustAnchor.getWorldPosition(ep);
        const exhaustColor = load > 0.65 ? 0x17191f : 0x3b3f48;
        this.effects.spawnSmoke(ep, exhaustColor, 0.55 + load * 0.85, 2.2 + load * 2.8, 1.0 + load * 0.8, false);
      }

      // Brake sparks at slewing ring when clamping heavy momentum
      if (this.isOccupied && this.braking && Math.abs(omega) > 0.35) {
        this.brakeSparkTimer -= dt;
        if (this.brakeSparkTimer <= 0) {
          this.brakeSparkTimer = 0.065;
          const sp = new THREE.Vector3();
          this.slewRingAnchor.getWorldPosition(sp);
          this.effects.spawnSparks(sp, 5, 0xffaa38, 7);
        }
      }

      // Subtle tachometer relay click when crossing lethal tip speed
      const telemetry = this.getTelemetry();
      if (this.isOccupied) {
        if (telemetry.isLethalMomentum && !this.wasLethalSpeed) {
          this.audio.playCraneLethalMomentum();
        }
        this.wasLethalSpeed = telemetry.isLethalMomentum;
      }

      // Diegetic cab levers
      const targetLeft = this.slewInput * 0.42 + (this.fullThrottle ? -0.22 : 0);
      const targetRight = -this.slewInput * 0.42 + (this.fullThrottle ? -0.22 : 0);
      const targetBrake = this.braking ? 0.58 : -0.1;
      const leverEase = expDecayFactor(14, dt);
      this.leftLever.rotation.x += (targetLeft - this.leftLever.rotation.x) * leverEase;
      this.rightLever.rotation.x += (targetRight - this.rightLever.rotation.x) * leverEase;
      this.brakeLever.rotation.x += (targetBrake - this.brakeLever.rotation.x) * leverEase;

      this.cabInteriorLight.intensity = 0.55 + (this.braking ? 0.45 : this.slewState.dieselLoad * 0.35);

      // Industrial diesel + slewing ring + brake audio
      this.audio.updateCraneAudio(
        this.isOccupied || (this.isCoastingCinematic && Math.abs(omega) > 0.08),
        omega,
        this.slewState.dieselLoad,
        this.isOccupied && this.braking,
        this.isOccupied && this.fullThrottle
      );

      // Live rugged industrial CRT cab monitor
      const heliYaw = Math.atan2(-heliPos.x, -heliPos.z);
      let relYaw = heliYaw - this.effectiveBoomYaw;
      while (relYaw > Math.PI) relYaw -= Math.PI * 2;
      while (relYaw < -Math.PI) relYaw += Math.PI * 2;
      this.dashDisplay.update(
        telemetry.momentumFrac,
        telemetry.tipSpeedKmh,
        omega,
        relYaw,
        this.isHeliInStrikeRange(heliPos),
        this.isOccupied,
        this.braking,
        this.fullThrottle,
        timeSec
      );

      this.turntable.updateMatrixWorld(true);

      // First-person cab camera with mouse free-look + mechanical diesel/brake vibration
      if (this.isOccupied) {
        const vibMag =
          0.008 +
          this.slewState.dieselLoad * (this.fullThrottle ? 0.026 : 0.015) +
          (this.braking && Math.abs(omega) > 0.15 ? 0.032 : 0);
        const vibX = Math.sin(timeSec * 52) * vibMag;
        const vibY = Math.cos(timeSec * 67) * vibMag;

        const baseFov = 82 + Math.min(4.5, Math.abs(omega) * 2.5);
        camera.fov += (baseFov - camera.fov) * expDecayFactor(8, dt);
        camera.fov = THREE.MathUtils.clamp(camera.fov + fovKick * 0.25, 75, 94);
        camera.updateProjectionMatrix();

        const localEye = new THREE.Vector3(2.15, 0.65, -1.22);
        const worldEye = localEye.applyMatrix4(this.turntable.matrixWorld);
        camera.position.set(
          worldEye.x + trauma.posX + vibX,
          worldEye.y + trauma.posY + vibY,
          worldEye.z + trauma.posZ
        );
        camera.rotation.order = 'YXZ';
        camera.rotation.y = this.slewState.yaw + this.cabLookYaw + trauma.rotYaw;
        camera.rotation.x = this.cabLookPitch + this.cabSwayPitch + trauma.rotPitch;
        camera.rotation.z = this.cabSwayRoll + trauma.rotRoll;
      }

      // Swept boom collision check — ALWAYS active during CRANE_SWAT regardless of speed (even 0!)
      if (checkCollision) {
        return checkSweptBoomHit({
          pivot: { x: this.pivotPos.x, y: this.pivotPos.y + 0.35, z: this.pivotPos.z },
          rMin: this.boomBackR,
          rMax: this.boomMaxR,
          boomRadius: this.boomHalfThickness,
          prevYaw: this.prevEffectiveYaw,
          currYaw: this.effectiveBoomYaw,
          angularVelocity: omega,
          prevTargetCenter: { x: prevHeliPos.x, y: prevHeliPos.y, z: prevHeliPos.z },
          targetCenter: { x: heliPos.x, y: heliPos.y, z: heliPos.z },
          targetVelocity: { x: heliVel.x, y: heliVel.y, z: heliVel.z },
          targetRadius: 4.6,
          lethalSpeedMs: CRANE_LETHAL_SPEED_MS,
          crushingSpeedMs: CRANE_CRUSHING_SPEED_MS,
        });
      }
    } else {
      // Unoccupied idle: crane sits still (grounded stationary mass — no goofy sway)
      this.turntable.rotation.set(0, this.slewState.yaw, 0);
      this.boomGroup.rotation.y = 0;
      this.hookPendulumGroup.rotation.set(0, 0, Math.sin(timeSec * 0.9) * 0.025);
      this.audio.updateCraneAudio(false, 0, 0, false, false);

      const heliYaw = Math.atan2(-heliPos.x, -heliPos.z);
      let relYaw = heliYaw - this.effectiveBoomYaw;
      while (relYaw > Math.PI) relYaw -= Math.PI * 2;
      while (relYaw < -Math.PI) relYaw += Math.PI * 2;
      this.dashDisplay.update(0, 0, 0, relYaw, false, false, false, false, timeSec);
    }

    return null;
  }
}
