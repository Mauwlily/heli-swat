import * as THREE from 'three';
import type { AudioEngine } from './AudioEngine';
import type { EffectsManager } from './Effects';
import { CraneDashDisplay, type DockyardTextures } from './Textures';
import { checkSweptBoomHit, type BoomSweepHit } from './swatMath';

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
  private slewInput = 0;
  private whipCooldown = 0;
  private preferredWhipDir = 1;
  private recoilAmp = 0;
  private recoilPhase = 0;
  private sparkTimer = 0;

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
    this.isOccupied = false;
    this.slewInput = 0;
    this.whipCooldown = 0;
    this.recoilAmp = 0;
    this.turntable.rotation.set(0, 0, 0);
    this.cabBeaconLight.intensity = 0;
    this.cabBeaconRing.visible = false;
    this.swingTrailMat.opacity = 0;
  }

  public enterCab(heliPos: THREE.Vector3): void {
    this.isOccupied = true;
    this.charge = 0;
    this.isCharging = false;
    this.angularVelocity = 0;

    const heliAngle = Math.atan2(-heliPos.x, -heliPos.z);
    this.yaw = heliAngle - 0.65;
    this.prevYaw = this.yaw;
    this.turntable.rotation.y = this.yaw;
  }

  public exitCab(): void {
    this.isOccupied = false;
    this.isCharging = false;
    this.charge = 0;
    this.swingTrailMat.opacity = 0;
    this.audio.updateCraneAudio(false, 0, 0);
  }

  public setSlewKeyInput(dir: number): void {
    this.slewInput = dir;
    if (dir !== 0) this.preferredWhipDir = dir;
  }

  public applyMouseSlew(dx: number): void {
    if (!this.isOccupied) return;
    const impulse = -dx * 0.0042;
    this.angularVelocity = THREE.MathUtils.clamp(this.angularVelocity + impulse, -1.6, 1.6);
    if (Math.abs(dx) > 1.5) this.preferredWhipDir = dx > 0 ? -1 : 1;
  }

  public setChargeHeld(held: boolean, heliPos: THREE.Vector3): void {
    if (!this.isOccupied) return;
    if (held && this.whipCooldown <= 0) {
      this.isCharging = true;
    } else if (!held && this.isCharging) {
      this.isCharging = false;
      this.releasePowerSwat(heliPos, 0);
    }
  }

  public triggerReverseWhip(heliPos: THREE.Vector3): void {
    if (!this.isOccupied || this.whipCooldown > 0) return;
    this.isCharging = false;
    this.releasePowerSwat(heliPos, -1);
  }

  private releasePowerSwat(heliPos: THREE.Vector3, dirOverride: number): void {
    const heliYaw = Math.atan2(-heliPos.x, -heliPos.z);
    let diff = heliYaw - this.yaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;

    let whipSign: number;
    if (dirOverride !== 0) whipSign = diff >= 0 ? -1 : 1;
    else if (Math.abs(diff) > 0.08) whipSign = diff >= 0 ? 1 : -1;
    else whipSign = this.preferredWhipDir || 1;

    const powerFactor = Math.max(0.42, this.charge);
    this.angularVelocity = (2.1 + powerFactor * 2.45) * whipSign;
    this.charge = 0;
    this.whipCooldown = 0.42;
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
    shakeOffset: THREE.Vector3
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
    this.prevYaw = this.yaw;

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
      timeSec
    );

    if (this.isOccupied) {
      if (this.isCharging) {
        this.charge = Math.min(1, this.charge + dt * 1.28);
        this.angularVelocity *= Math.max(0, 1 - dt * 5.5);

        // Emit electric/hydraulic overdrive sparks off hammerhead while charging!
        this.sparkTimer -= dt;
        if (this.charge > 0.3 && this.sparkTimer <= 0) {
          this.sparkTimer = 0.09 - this.charge * 0.05;
          const hp = new THREE.Vector3();
          this.hammerAnchor.getWorldPosition(hp);
          this.effects.spawnSparks(hp, Math.round(2 + this.charge * 5), 0xffc652, 8 + this.charge * 8);
        }
      } else {
        if (this.slewInput !== 0) {
          this.angularVelocity += this.slewInput * 4.2 * dt;
          if (Math.abs(this.angularVelocity) < 1.8) {
            this.angularVelocity = THREE.MathUtils.clamp(this.angularVelocity, -1.7, 1.7);
          }
        }
        const damping = Math.abs(this.angularVelocity) > 2.0 ? 1.85 : 3.2;
        this.angularVelocity *= Math.max(0, 1 - damping * dt);
      }

      this.yaw += this.angularVelocity * dt;
      this.turntable.rotation.y = this.yaw;

      // Dynamic boom swing motion-blur ribbon
      const absVel = Math.abs(this.angularVelocity);
      if (absVel > 1.35) {
        this.swingTrailMat.opacity = Math.min(0.42, (absVel - 1.35) * 0.16);
        this.swingTrailMesh.scale.x = this.angularVelocity >= 0 ? -1 : 1;
        this.swingTrailMesh.rotation.y = this.angularVelocity >= 0 ? 0.08 : -0.08;
      } else {
        this.swingTrailMat.opacity = Math.max(0, this.swingTrailMat.opacity - dt * 2.5);
      }

      // Animate interior levers, cab warning light & hammer glow
      const leverTilt = THREE.MathUtils.clamp(-this.angularVelocity * 0.25, -0.55, 0.55);
      this.leftLever.rotation.x = -this.charge * 0.65 + leverTilt * 0.3;
      this.rightLever.rotation.x = -this.charge * 0.65 - leverTilt * 0.3;
      this.hammerGlowMat.emissiveIntensity =
        0.55 + this.charge * 4.4 + Math.min(3.0, absVel * 0.85);
      this.cabInteriorLight.intensity =
        0.6 + this.charge * (1.8 + Math.sin(timeSec * 18) * 0.8);

      this.audio.updateCraneAudio(true, this.angularVelocity, this.charge);

      const chargeRumble = this.charge * 0.055;
      const rumbleVec = new THREE.Vector3(
        (Math.random() - 0.5) * chargeRumble,
        (Math.random() - 0.5) * chargeRumble,
        (Math.random() - 0.5) * chargeRumble
      );

      const targetFov = 84 + this.charge * 9 + Math.min(7, absVel * 1.6);
      camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, Math.min(1, dt * 10));
      camera.updateProjectionMatrix();

      const localEye = new THREE.Vector3(2.15, 0.65, -1.25);
      const worldEye = localEye.applyMatrix4(this.turntable.matrixWorld);
      camera.position.copy(worldEye).add(shakeOffset).add(rumbleVec);
      camera.rotation.order = 'YXZ';
      camera.rotation.y = this.yaw + 0.04;
      camera.rotation.x = -0.05;
      camera.rotation.z = THREE.MathUtils.clamp(-this.angularVelocity * 0.032, -0.14, 0.14);

      if (checkCollision && absVel > 0.35) {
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
          knockoutSpeedMs: 22,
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
