import * as THREE from 'three';
import type { AudioEngine } from './AudioEngine';
import type { EffectsManager } from './Effects';
import { CraneDashDisplay, type DockyardTextures } from './Textures';
import { Spring1D, type TraumaSample, expDecayFactor } from './feelMath';
import {
  CRANE_KNOCKOUT_CHARGE,
  CRANE_KNOCKOUT_SPEED_MS,
  CRANE_OVERDRIVE_CHARGE,
  CRANE_OVERDRIVE_SPEED_MS,
  checkSweptBoomHit,
  computeCraneSwatRelease,
  type BoomSweepHit,
} from './swatMath';

export class TowerCrane {
  public readonly pivotPos = new THREE.Vector3(0, 19.0, 0);
  public readonly boomMinR = 8.5;
  public readonly boomMaxR = 26.8;
  public readonly boomHalfThickness = 1.65;

  public yaw = 0;
  public angularVelocity = 0;
  public charge = 0; // 0..1
  public isOccupied = false;

  private prevYaw = 0;
  private isCharging = false;
  private reachedKnockout = false;
  private reachedOverdrive = false;
  private lockedWhipSign: 1 | -1 | null = null;
  private slewInput = 0;
  private whipCooldown = 0;
  private grazeCooldown = 0;
  private preferredWhipDir: 1 | -1 = 1;
  private recoilAmp = 0;
  private recoilPhase = 0;
  private sparkTimer = 0;
  private readonly fovKickSpring = new Spring1D(165, 16);

  public readonly turntable = new THREE.Group();
  private readonly leftLever: THREE.Mesh;
  private readonly rightLever: THREE.Mesh;
  private readonly hammerGlowMat: THREE.MeshStandardMaterial;
  private readonly hammerAnchor = new THREE.Object3D();
  private readonly cabBeaconLight: THREE.PointLight;
  private readonly cabInteriorLight: THREE.PointLight;
  private readonly cabBeaconRing: THREE.Mesh;
  private readonly swingTrailMesh: THREE.Mesh;
  private readonly swingTrailMat: THREE.MeshBasicMaterial;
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

    const parts = this.buildCraneAssembly(scene, textures);
    this.leftLever = parts.leftLever;
    this.rightLever = parts.rightLever;
    this.hammerGlowMat = parts.hammerGlowMat;
    this.cabBeaconLight = parts.cabBeaconLight;
    this.cabInteriorLight = parts.cabInteriorLight;
    this.cabBeaconRing = parts.cabBeaconRing;
    this.swingTrailMesh = parts.swingTrailMesh;
    this.swingTrailMat = parts.swingTrailMat;
    this.apexBeaconMat = parts.apexBeaconMat;

    scene.add(this.turntable);
  }

  private buildCraneAssembly(scene: THREE.Scene, textures: DockyardTextures) {
    const yellowMat = new THREE.MeshStandardMaterial({
      color: 0xf2b01a,
      roughness: 0.38,
      metalness: 0.56,
      envMapIntensity: 1.15,
    });
    const darkSteel = new THREE.MeshStandardMaterial({
      color: 0x222832,
      roughness: 0.48,
      metalness: 0.72,
      envMapIntensity: 1.1,
    });
    const chromeMat = new THREE.MeshStandardMaterial({
      color: 0xc8d2de,
      roughness: 0.22,
      metalness: 0.92,
      envMapIntensity: 1.4,
    });
    const hazardMat = new THREE.MeshStandardMaterial({
      map: textures.hazard.map,
      bumpMap: textures.hazard.bumpMap,
      bumpScale: 0.04,
      roughnessMap: textures.hazard.roughnessMap,
      roughness: 1.0,
      metalness: 0.32,
    });
    const concreteMat = new THREE.MeshStandardMaterial({
      map: textures.concrete.map,
      bumpMap: textures.concrete.bumpMap,
      bumpScale: 0.06,
      roughnessMap: textures.concrete.roughnessMap,
      roughness: 1.0,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x8cc6f0,
      transparent: true,
      opacity: 0.14,
      roughness: 0.08,
      metalness: 0.85,
      envMapIntensity: 1.4,
    });

    // Slewing ring gear base
    const slewRing = new THREE.Mesh(new THREE.CylinderGeometry(2.35, 2.55, 0.82, 20), darkSteel);
    slewRing.position.y = -0.35;
    this.turntable.add(slewRing);

    // Apex A-frame tower above cab
    const apexLeft = new THREE.Mesh(new THREE.BoxGeometry(0.36, 6.4, 0.36), yellowMat);
    apexLeft.position.set(-1.0, 3.25, 0.5);
    apexLeft.rotation.z = -0.18;
    this.turntable.add(apexLeft);
    const apexRight = apexLeft.clone();
    apexRight.position.x = 1.0;
    apexRight.rotation.z = 0.18;
    this.turntable.add(apexRight);

    const apexCap = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.45, 0.95), darkSteel);
    apexCap.position.set(0, 6.45, 0.5);
    this.turntable.add(apexCap);

    // Blinking red aviation obstruction beacon at apex + boom tip
    const apexBeaconMat = new THREE.MeshBasicMaterial({ color: 0xff3b28 });
    const apexBulb = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 10), apexBeaconMat);
    apexBulb.position.set(0, 6.95, 0.5);
    this.turntable.add(apexBulb);

    const tipBulb = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 10), apexBeaconMat);
    tipBulb.position.set(0, 2.05, -25.2);
    this.turntable.add(tipBulb);

    // Rear Counterweight Boom (+Z direction)
    const counterBoom = new THREE.Mesh(new THREE.BoxGeometry(1.75, 1.4, 11.6), yellowMat);
    counterBoom.position.set(0, 0.6, 6.5);
    counterBoom.castShadow = true;
    this.turntable.add(counterBoom);

    const counterWeight = new THREE.Mesh(new THREE.BoxGeometry(3.5, 2.3, 3.3), concreteMat);
    counterWeight.position.set(0, 0.8, 10.8);
    counterWeight.castShadow = true;
    this.turntable.add(counterWeight);

    // =========================================================================
    // MASSIVE 26.5m FORWARD SWINGING STEEL LATTICE BOOM (-Z direction)
    // =========================================================================
    const boomLen = 26.2;
    for (const sx of [-0.95, 0.95]) {
      const lowerChord = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.28, boomLen), yellowMat);
      lowerChord.position.set(sx, -0.35, -boomLen * 0.5 - 0.8);
      lowerChord.castShadow = true;
      this.turntable.add(lowerChord);
    }
    const topChord = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.32, boomLen), yellowMat);
    topChord.position.set(0, 1.55, -boomLen * 0.5 - 0.8);
    topChord.castShadow = true;
    this.turntable.add(topChord);

    const segments = 11;
    const segLen = boomLen / segments;
    for (let i = 0; i < segments; i++) {
      const zPos = -1.6 - i * segLen;
      const floorStrut = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.16, 0.16), darkSteel);
      floorStrut.position.set(0, -0.35, zPos);
      this.turntable.add(floorStrut);

      for (const sx of [-1, 1]) {
        const rib = new THREE.Mesh(new THREE.BoxGeometry(0.16, 2.15, 0.16), yellowMat);
        rib.position.set(sx * 0.48, 0.6, zPos);
        rib.rotation.z = sx * 0.44;
        this.turntable.add(rib);
      }
    }

    // Suspension steel cables
    const cableMat = new THREE.MeshBasicMaterial({ color: 0x1b1f26 });
    const cableLen = Math.hypot(23, 4.8);
    const frontCable = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, cableLen, 6), cableMat);
    frontCable.position.set(0, 3.8, -11.8);
    frontCable.rotation.x = Math.PI / 2 - Math.atan2(4.8, 23);
    this.turntable.add(frontCable);

    const backCableLen = Math.hypot(10.5, 4.8);
    const backCable = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, backCableLen, 6), cableMat);
    backCable.position.set(0, 3.9, 5.6);
    backCable.rotation.x = -(Math.PI / 2 - Math.atan2(4.8, 10.5));
    this.turntable.add(backCable);

    // HEAVY STEEL WRECKING-BEAM SWATTING HEAD (z = -22 to -26.8)
    const hammerCore = new THREE.Mesh(new THREE.BoxGeometry(2.7, 2.8, 4.8), hazardMat);
    hammerCore.position.set(0, 0.35, -24.8);
    hammerCore.castShadow = true;
    this.turntable.add(hammerCore);

    const ramFlange = new THREE.Mesh(new THREE.BoxGeometry(3.6, 2.15, 3.6), darkSteel);
    ramFlange.position.set(0, 0.35, -24.8);
    ramFlange.castShadow = true;
    this.turntable.add(ramFlange);

    // Chrome hydraulic piston rods bracing the hammerhead
    for (const sx of [-1.25, 1.25]) {
      const piston = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 3.4, 8), chromeMat);
      piston.rotation.x = Math.PI / 2;
      piston.position.set(sx, 0.95, -22.2);
      this.turntable.add(piston);
    }

    // Glowing plasma-orange hydraulic overdrive coils
    const hammerGlowMat = new THREE.MeshStandardMaterial({
      color: 0xff9b28,
      emissive: 0xff5a12,
      emissiveIntensity: 0.45,
      roughness: 0.25,
    });
    const ventBar = new THREE.Mesh(new THREE.BoxGeometry(3.78, 0.46, 2.6), hammerGlowMat);
    ventBar.position.set(0, 0.35, -24.8);
    this.turntable.add(ventBar);

    const upperCoil = new THREE.Mesh(new THREE.BoxGeometry(3.1, 0.24, 3.1), hammerGlowMat);
    upperCoil.position.set(0, 1.62, -24.8);
    this.turntable.add(upperCoil);

    this.hammerAnchor.position.set(0, 0.35, -24.8);
    this.turntable.add(this.hammerAnchor);

    // Dynamic curved boom swing motion-blur ribbon!
    const trailGeo = new THREE.RingGeometry(19.5, 26.8, 28, 1, -Math.PI * 0.5, 0.58);
    trailGeo.rotateX(-Math.PI / 2);
    const swingTrailMat = new THREE.MeshBasicMaterial({
      color: 0xffaa38,
      transparent: true,
      opacity: 0.0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const swingTrailMesh = new THREE.Mesh(trailGeo, swingTrailMat);
    swingTrailMesh.position.y = 0.35;
    this.turntable.add(swingTrailMesh);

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

    // Operator dashboard console + LIVE animated canvas screen!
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
    const leftLever = new THREE.Mesh(leverGeo, yellowMat);
    leftLever.position.set(-0.68, -0.35, -0.82);
    cabGroup.add(leftLever);

    const rightLever = new THREE.Mesh(leverGeo, yellowMat);
    rightLever.position.set(0.68, -0.35, -0.82);
    cabGroup.add(rightLever);

    const cabInteriorLight = new THREE.PointLight(0xffa628, 0.6, 6);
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
      hammerGlowMat,
      cabBeaconLight,
      cabInteriorLight,
      cabBeaconRing,
      swingTrailMesh,
      swingTrailMat,
      apexBeaconMat,
    };
  }

  public triggerImpactRecoil(): void {
    this.recoilAmp = 0.095;
    this.recoilPhase = 0;
  }

  public reset(): void {
    this.yaw = 0;
    this.prevYaw = 0;
    this.angularVelocity = 0;
    this.charge = 0;
    this.isCharging = false;
    this.reachedKnockout = false;
    this.reachedOverdrive = false;
    this.lockedWhipSign = null;
    this.isOccupied = false;
    this.slewInput = 0;
    this.whipCooldown = 0;
    this.grazeCooldown = 0;
    this.recoilAmp = 0;
    this.fovKickSpring.reset();
    this.turntable.rotation.set(0, 0, 0);
    this.cabBeaconLight.intensity = 0;
    this.cabBeaconRing.visible = false;
    this.swingTrailMat.opacity = 0;
  }

  public enterCab(heliPos: THREE.Vector3): void {
    this.isOccupied = true;
    this.charge = 0;
    this.isCharging = false;
    this.reachedKnockout = false;
    this.reachedOverdrive = false;
    this.lockedWhipSign = null;
    this.grazeCooldown = 0;
    this.angularVelocity = 0;
    this.fovKickSpring.reset();

    const heliAngle = Math.atan2(-heliPos.x, -heliPos.z);
    this.yaw = heliAngle - 0.65;
    this.prevYaw = this.yaw;
    this.turntable.rotation.y = this.yaw;
  }

  public exitCab(): void {
    this.isOccupied = false;
    this.isCharging = false;
    this.reachedKnockout = false;
    this.reachedOverdrive = false;
    this.lockedWhipSign = null;
    this.charge = 0;
    this.swingTrailMat.opacity = 0;
    this.audio.updateCraneAudio(false, 0, 0);
  }

  public setSlewKeyInput(dir: number): void {
    this.slewInput = dir;
    if (dir !== 0) {
      this.preferredWhipDir = dir > 0 ? 1 : -1;
      if (this.isCharging) {
        this.lockedWhipSign = this.preferredWhipDir;
      }
    }
  }

  public applyMouseSlew(dx: number): void {
    if (!this.isOccupied) return;
    const impulse = -dx * 0.0044;
    this.angularVelocity = THREE.MathUtils.clamp(this.angularVelocity + impulse, -1.65, 1.65);
    if (Math.abs(dx) > 1.5) this.preferredWhipDir = dx > 0 ? -1 : 1;
  }

  public getPlannedWhipSign(heliPos: THREE.Vector3, dirOverride = 0): 1 | -1 {
    if (dirOverride === 0 && this.lockedWhipSign !== null) {
      return this.lockedWhipSign;
    }
    if (dirOverride === 0 && this.slewInput !== 0) {
      return this.slewInput > 0 ? 1 : -1;
    }

    const heliYaw = Math.atan2(-heliPos.x, -heliPos.z);
    let diff = heliYaw - this.yaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;

    if (dirOverride !== 0) return diff >= 0 ? -1 : 1;
    if (Math.abs(diff) > 0.08) return diff >= 0 ? 1 : -1;
    return this.preferredWhipDir;
  }

  public setChargeHeld(held: boolean, heliPos: THREE.Vector3): void {
    if (!this.isOccupied) return;
    if (held && this.whipCooldown <= 0) {
      if (!this.isCharging) {
        this.reachedKnockout = this.charge >= CRANE_KNOCKOUT_CHARGE;
        this.reachedOverdrive = this.charge >= CRANE_OVERDRIVE_CHARGE;
        // Lock strike direction on press so it never flips unexpectedly mid-charge
        this.lockedWhipSign = null;
        this.lockedWhipSign = this.getPlannedWhipSign(heliPos, 0);
      }
      this.isCharging = true;
    } else if (!held && this.isCharging) {
      this.isCharging = false;
      this.releasePowerSwat(heliPos, 0);
    }
  }

  public triggerReverseWhip(heliPos: THREE.Vector3): void {
    if (!this.isOccupied || this.whipCooldown > 0) return;
    this.isCharging = false;
    this.lockedWhipSign = null;
    this.releasePowerSwat(heliPos, -1);
  }

  private releasePowerSwat(heliPos: THREE.Vector3, dirOverride: number): void {
    const whipSign = this.getPlannedWhipSign(heliPos, dirOverride);
    const release = computeCraneSwatRelease(this.charge);

    this.angularVelocity = release.angularSpeed * whipSign;
    this.charge = 0;
    this.reachedKnockout = false;
    this.reachedOverdrive = false;
    this.lockedWhipSign = null;
    this.whipCooldown = 0.34;
    this.grazeCooldown = 0;

    this.audio.playCraneWhipRelease(release.tier);
    this.fovKickSpring.impulse(
      release.tier === 'overdrive' ? 52 : release.tier === 'knockout' ? 36 : 16
    );

    if (release.tier !== 'graze') {
      const hp = new THREE.Vector3();
      this.hammerAnchor.getWorldPosition(hp);
      this.effects.spawnSparks(
        hp,
        release.tier === 'overdrive' ? 28 : 14,
        release.tier === 'overdrive' ? 0xfff0b0 : 0xffaa38,
        18
      );
    }
  }

  public notifyGrazeHit(): void {
    this.grazeCooldown = 0.55;
  }

  public isHeliInStrikeRange(heliPos: THREE.Vector3): boolean {
    const horizDist = Math.hypot(heliPos.x - this.pivotPos.x, heliPos.z - this.pivotPos.z);
    const dy = Math.abs(heliPos.y - this.pivotPos.y);
    return horizDist >= this.boomMinR - 3 && horizDist <= this.boomMaxR + 3.5 && dy <= 5.5;
  }

  public update(
    dt: number,
    timeSec: number,
    camera: THREE.PerspectiveCamera,
    heliPos: THREE.Vector3,
    highlightCrane: boolean,
    checkCollision: boolean,
    trauma: TraumaSample
  ): BoomSweepHit | null {
    // Blinking aviation obstruction light
    const blink = Math.sin(timeSec * 3.6) > 0.58;
    this.apexBeaconMat.color.setHex(blink ? 0xff4030 : 0x38100d);

    // Damped structural recoil vibration after swat impact
    if (this.recoilAmp > 0.001) {
      this.recoilPhase += dt * 36;
      this.recoilAmp *= Math.max(0, 1 - dt * 3.8);
      this.turntable.rotation.x = Math.sin(this.recoilPhase) * this.recoilAmp * 0.45;
      this.turntable.rotation.z = Math.cos(this.recoilPhase * 1.15) * this.recoilAmp;
    } else {
      this.turntable.rotation.x = 0;
      this.turntable.rotation.z = 0;
    }

    // Highlight beacon when unlocked
    this.cabBeaconRing.visible = highlightCrane && !this.isOccupied;
    if (highlightCrane && !this.isOccupied) {
      this.cabBeaconLight.intensity = 4.2 + Math.sin(timeSec * 6.5) * 2.2;
      this.cabBeaconRing.scale.setScalar(1.0 + Math.sin(timeSec * 5.0) * 0.14);
    } else {
      this.cabBeaconLight.intensity = 0;
    }

    if (this.whipCooldown > 0) this.whipCooldown = Math.max(0, this.whipCooldown - dt);
    if (this.grazeCooldown > 0) this.grazeCooldown = Math.max(0, this.grazeCooldown - dt);
    this.prevYaw = this.yaw;

    const plannedSign = this.getPlannedWhipSign(heliPos);

    // Live dashboard update
    const heliYaw = Math.atan2(-heliPos.x, -heliPos.z);
    let relYaw = heliYaw - this.yaw;
    while (relYaw > Math.PI) relYaw -= Math.PI * 2;
    while (relYaw < -Math.PI) relYaw += Math.PI * 2;
    this.dashDisplay.update(
      this.charge,
      relYaw,
      this.isHeliInStrikeRange(heliPos),
      this.isOccupied,
      timeSec,
      plannedSign
    );

    const fovKick = this.fovKickSpring.step(dt);

    if (this.isOccupied) {
      // Always allow smooth A/D slewing — even while charging — so aiming never feels locked!
      if (this.slewInput !== 0) {
        this.angularVelocity += this.slewInput * 4.6 * dt;
        if (Math.abs(this.angularVelocity) < 1.85) {
          this.angularVelocity = THREE.MathUtils.clamp(this.angularVelocity, -1.8, 1.8);
        }
      }

      if (this.isCharging) {
        // Snappy charge cadence: ~0.30s to 50% KO line, ~0.60s to 100% Overdrive
        this.charge = Math.min(1, this.charge + dt * 1.65);
        // Gentle damping so manual mouse/key adjustments remain responsive while charging
        this.angularVelocity *= Math.max(0, 1 - dt * 3.2);

        if (!this.reachedKnockout && this.charge >= CRANE_KNOCKOUT_CHARGE) {
          this.reachedKnockout = true;
          this.audio.playCraneChargeReady('knockout');
          this.fovKickSpring.impulse(-8);
          const hp = new THREE.Vector3();
          this.hammerAnchor.getWorldPosition(hp);
          this.effects.spawnSparks(hp, 12, 0xffaa38, 12);
        }
        if (!this.reachedOverdrive && this.charge >= CRANE_OVERDRIVE_CHARGE) {
          this.reachedOverdrive = true;
          this.audio.playCraneChargeReady('overdrive');
          this.fovKickSpring.impulse(-12);
          const hp = new THREE.Vector3();
          this.hammerAnchor.getWorldPosition(hp);
          this.effects.spawnSparks(hp, 24, 0xfff0b2, 16);
        }

        // Emit electric/hydraulic overdrive sparks off hammerhead while charging
        this.sparkTimer -= dt;
        if (this.charge > 0.25 && this.sparkTimer <= 0) {
          this.sparkTimer = this.charge >= CRANE_OVERDRIVE_CHARGE ? 0.035 : 0.085 - this.charge * 0.045;
          const hp = new THREE.Vector3();
          this.hammerAnchor.getWorldPosition(hp);
          this.effects.spawnSparks(
            hp,
            Math.round(3 + this.charge * 6),
            this.charge >= CRANE_OVERDRIVE_CHARGE ? 0xfff0a8 : 0xffc652,
            9 + this.charge * 9
          );
        }
      } else {
        const damping = Math.abs(this.angularVelocity) > 2.2 ? 1.65 : 3.4;
        this.angularVelocity *= Math.max(0, 1 - damping * dt);
      }

      this.yaw += this.angularVelocity * dt;
      this.turntable.rotation.y = this.yaw;

      // Dynamic boom swing motion-blur ribbon
      const absVel = Math.abs(this.angularVelocity);
      if (absVel > 1.35) {
        this.swingTrailMat.opacity = Math.min(0.55, (absVel - 1.35) * 0.18);
        this.swingTrailMat.color.setHex(absVel > 4.2 ? 0xfff0a6 : 0xffaa38);
        this.swingTrailMesh.scale.x = this.angularVelocity >= 0 ? -1 : 1;
        this.swingTrailMesh.rotation.y = this.angularVelocity >= 0 ? 0.08 : -0.08;
      } else {
        this.swingTrailMat.opacity = Math.max(0, this.swingTrailMat.opacity - dt * 2.5);
      }

      // Animate interior levers, cab warning light & hammer glow
      const leverTilt = THREE.MathUtils.clamp(-this.angularVelocity * 0.25, -0.55, 0.55);
      this.leftLever.rotation.x = -this.charge * 0.72 + leverTilt * 0.3;
      this.rightLever.rotation.x = -this.charge * 0.72 - leverTilt * 0.3;
      this.hammerGlowMat.emissiveIntensity =
        0.55 +
        this.charge * 5.2 +
        (this.charge >= CRANE_OVERDRIVE_CHARGE ? Math.sin(timeSec * 28) * 1.4 : 0) +
        Math.min(3.5, absVel * 0.9);
      this.cabInteriorLight.intensity =
        0.6 + this.charge * (2.2 + Math.sin(timeSec * 22) * 0.9);

      this.audio.updateCraneAudio(true, this.angularVelocity, this.charge);

      const chargeRumble = this.charge * (this.charge >= CRANE_OVERDRIVE_CHARGE ? 0.07 : 0.04);
      const rumbleX = (Math.random() - 0.5) * chargeRumble;
      const rumbleY = (Math.random() - 0.5) * chargeRumble;
      const rumbleZ = (Math.random() - 0.5) * chargeRumble;

      // Subtle FOV pull while charging -> crisp expansion on whip release
      const baseFov = this.isCharging ? 84 - this.charge * 5.0 : 84 + Math.min(8, absVel * 1.9);
      camera.fov += (baseFov - camera.fov) * expDecayFactor(12, dt);
      camera.fov = THREE.MathUtils.clamp(camera.fov + fovKick * 0.32, 74, 102);
      camera.updateProjectionMatrix();

      const localEye = new THREE.Vector3(2.15, 0.65, -1.25);
      const worldEye = localEye.applyMatrix4(this.turntable.matrixWorld);
      camera.position.set(
        worldEye.x + trauma.posX + rumbleX,
        worldEye.y + trauma.posY + rumbleY,
        worldEye.z + trauma.posZ + rumbleZ
      );
      camera.rotation.order = 'YXZ';
      camera.rotation.y = this.yaw + 0.04 + trauma.rotYaw;
      camera.rotation.x = -0.05 + trauma.rotPitch;
      camera.rotation.z =
        THREE.MathUtils.clamp(-this.angularVelocity * 0.032, -0.14, 0.14) + trauma.rotRoll;

      // Only register boom hits when swinging purposefully (never while gently aiming or on graze cooldown)
      if (checkCollision && absVel > 1.2 && this.grazeCooldown <= 0) {
        return checkSweptBoomHit({
          pivot: { x: this.pivotPos.x, y: this.pivotPos.y + 0.35, z: this.pivotPos.z },
          rMin: this.boomMinR,
          rMax: this.boomMaxR,
          boomRadius: this.boomHalfThickness,
          prevYaw: this.prevYaw,
          currYaw: this.yaw,
          angularVelocity: this.angularVelocity,
          targetCenter: { x: heliPos.x, y: heliPos.y, z: heliPos.z },
          targetRadius: 4.7,
          knockoutSpeedMs: CRANE_KNOCKOUT_SPEED_MS,
          overdriveSpeedMs: CRANE_OVERDRIVE_SPEED_MS,
        });
      }
    } else {
      this.yaw = Math.sin(timeSec * 0.12) * 0.18;
      this.turntable.rotation.y = this.yaw;
      this.hammerGlowMat.emissiveIntensity = highlightCrane ? 1.5 + Math.sin(timeSec * 7) * 0.9 : 0.4;
      this.swingTrailMat.opacity = 0;
      this.audio.updateCraneAudio(false, 0, 0);
    }

    return null;
  }
}
