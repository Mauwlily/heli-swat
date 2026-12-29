import * as THREE from 'three';
import type { AudioEngine } from './AudioEngine';
import type { DockyardTextures } from './Textures';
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

  public readonly turntable = new THREE.Group();
  private readonly leftLever: THREE.Mesh;
  private readonly rightLever: THREE.Mesh;
  private readonly hammerGlowMat: THREE.MeshStandardMaterial;
  private readonly cabBeaconLight: THREE.PointLight;
  private readonly cabBeaconRing: THREE.Mesh;

  private readonly audio: AudioEngine;

  constructor(scene: THREE.Scene, textures: DockyardTextures, audio: AudioEngine) {
    this.audio = audio;
    this.turntable.position.copy(this.pivotPos);

    const { leftLever, rightLever, hammerGlowMat, cabBeaconLight, cabBeaconRing } =
      this.buildCraneAssembly(scene, textures);
    this.leftLever = leftLever;
    this.rightLever = rightLever;
    this.hammerGlowMat = hammerGlowMat;
    this.cabBeaconLight = cabBeaconLight;
    this.cabBeaconRing = cabBeaconRing;

    scene.add(this.turntable);
  }

  private buildCraneAssembly(scene: THREE.Scene, textures: DockyardTextures): {
    leftLever: THREE.Mesh;
    rightLever: THREE.Mesh;
    hammerGlowMat: THREE.MeshStandardMaterial;
    cabBeaconLight: THREE.PointLight;
    cabBeaconRing: THREE.Mesh;
  } {
    const yellowMat = new THREE.MeshStandardMaterial({
      color: 0xf0ae1a,
      roughness: 0.42,
      metalness: 0.48,
    });
    const darkSteel = new THREE.MeshStandardMaterial({
      color: 0x262c36,
      roughness: 0.55,
      metalness: 0.65,
    });
    const hazardMat = new THREE.MeshStandardMaterial({
      map: textures.hazard,
      roughness: 0.48,
      metalness: 0.32,
    });
    const concreteMat = new THREE.MeshStandardMaterial({
      map: textures.concrete,
      roughness: 0.9,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x8cc0e8,
      transparent: true,
      opacity: 0.16,
      roughness: 0.1,
      metalness: 0.7,
    });

    // Slewing ring gear base
    const slewRing = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 2.5, 0.8, 16), darkSteel);
    slewRing.position.y = -0.35;
    this.turntable.add(slewRing);

    // Apex A-frame tower above cab
    const apexLeft = new THREE.Mesh(new THREE.BoxGeometry(0.35, 6.2, 0.35), yellowMat);
    apexLeft.position.set(-1.0, 3.2, 0.5);
    apexLeft.rotation.z = -0.18;
    this.turntable.add(apexLeft);
    const apexRight = apexLeft.clone();
    apexRight.position.x = 1.0;
    apexRight.rotation.z = 0.18;
    this.turntable.add(apexRight);

    // Rear Counterweight Boom (+Z direction)
    const counterBoom = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1.4, 11.5), yellowMat);
    counterBoom.position.set(0, 0.6, 6.5);
    counterBoom.castShadow = true;
    this.turntable.add(counterBoom);

    const counterWeight = new THREE.Mesh(new THREE.BoxGeometry(3.4, 2.2, 3.2), concreteMat);
    counterWeight.position.set(0, 0.8, 10.8);
    counterWeight.castShadow = true;
    this.turntable.add(counterWeight);

    // =========================================================================
    // MASSIVE 26.5m FORWARD SWINGING STEEL LATTICE BOOM (-Z direction)
    // =========================================================================
    const boomLen = 26.2;
    // Lower & upper main steel chords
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

    // Diagonal truss struts along the boom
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

    // Suspension steel cables from apex to boom tip & counterweight
    const cableMat = new THREE.MeshBasicMaterial({ color: 0x20242c });
    const cableLen = Math.hypot(23, 4.8);
    const frontCable = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, cableLen, 6), cableMat);
    frontCable.position.set(0, 3.8, -11.8);
    frontCable.rotation.x = Math.PI / 2 - Math.atan2(4.8, 23);
    this.turntable.add(frontCable);

    // HEAVY STEEL WRECKING-BEAM SWATTING HEAD at boom tip (z = -22 to -26.8)
    const hammerCore = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.7, 4.6), hazardMat);
    hammerCore.position.set(0, 0.35, -24.8);
    hammerCore.castShadow = true;
    this.turntable.add(hammerCore);

    // Side steel battering-ram I-beam flanges on the hammerhead
    const ramFlange = new THREE.Mesh(new THREE.BoxGeometry(3.4, 2.1, 3.6), darkSteel);
    ramFlange.position.set(0, 0.35, -24.8);
    ramFlange.castShadow = true;
    this.turntable.add(ramFlange);

    // Glowing hydraulic overdrive vents on the hammerhead (glow bright orange when charging!)
    const hammerGlowMat = new THREE.MeshStandardMaterial({
      color: 0xff8c1a,
      emissive: 0xff5a12,
      emissiveIntensity: 0.35,
      roughness: 0.3,
    });
    const ventBar = new THREE.Mesh(new THREE.BoxGeometry(3.55, 0.45, 2.4), hammerGlowMat);
    ventBar.position.set(0, 0.35, -24.8);
    this.turntable.add(ventBar);

    // =========================================================================
    // PANORAMIC OPERATOR CAB (offset slightly right/front for awesome boom sightline)
    // =========================================================================
    const cabGroup = new THREE.Group();
    cabGroup.position.set(2.15, 0.25, -1.6);
    this.turntable.add(cabGroup);

    const cabFloor = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.24, 3.0), darkSteel);
    cabFloor.position.y = -1.1;
    cabGroup.add(cabFloor);

    const cabRoof = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.24, 3.1), yellowMat);
    cabRoof.position.y = 1.45;
    cabRoof.castShadow = true;
    cabGroup.add(cabRoof);

    // Cab corner window mullions (keep front view wide open!)
    for (const sx of [-1.15, 1.15]) {
      for (const sz of [-1.42, 1.42]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.55, 0.14), darkSteel);
        post.position.set(sx, 0.18, sz);
        cabGroup.add(post);
      }
    }

    // Side glass panels
    const sideGlass = new THREE.Mesh(new THREE.BoxGeometry(0.06, 2.1, 2.6), glassMat);
    sideGlass.position.set(1.15, 0.2, 0);
    cabGroup.add(sideGlass);

    // Operator dashboard console + dual hydraulic levers
    const dash = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.55, 0.72), darkSteel);
    dash.position.set(0, -0.72, -1.05);
    cabGroup.add(dash);

    const dashStrip = new THREE.Mesh(
      new THREE.BoxGeometry(1.4, 0.1, 0.08),
      new THREE.MeshBasicMaterial({ color: 0xffb830 })
    );
    dashStrip.position.set(0, -0.44, -0.72);
    cabGroup.add(dashStrip);

    const leverGeo = new THREE.CylinderGeometry(0.04, 0.04, 0.52, 8);
    const leftLever = new THREE.Mesh(leverGeo, yellowMat);
    leftLever.position.set(-0.55, -0.35, -0.82);
    cabGroup.add(leftLever);

    const rightLever = new THREE.Mesh(leverGeo, yellowMat);
    rightLever.position.set(0.55, -0.35, -0.82);
    cabGroup.add(rightLever);

    // Golden highlight beacon around crane top when unlocked
    const cabBeaconLight = new THREE.PointLight(0xffb82e, 0, 22);
    cabBeaconLight.position.set(0, 2.2, 0);
    cabGroup.add(cabBeaconLight);

    const cabBeaconRing = new THREE.Mesh(
      new THREE.RingGeometry(2.6, 3.2, 24),
      new THREE.MeshBasicMaterial({
        color: 0xffc83b,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.75,
        depthWrite: false,
      })
    );
    cabBeaconRing.rotation.x = -Math.PI / 2;
    cabBeaconRing.position.set(-4.2, -1.1, 5.2);
    cabBeaconRing.visible = false;
    // Add ring in world space via turntable? Better: attach cabBeaconRing directly to scene so it stays on deck!
    scene.add(cabBeaconRing);
    cabBeaconRing.position.set(-4.2, 17.85, 5.2);

    return { leftLever, rightLever, hammerGlowMat, cabBeaconLight, cabBeaconRing };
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
    this.turntable.rotation.y = 0;
    this.cabBeaconLight.intensity = 0;
    this.cabBeaconRing.visible = false;
  }

  public enterCab(heliPos: THREE.Vector3): void {
    this.isOccupied = true;
    this.charge = 0;
    this.isCharging = false;
    this.angularVelocity = 0;

    // Orient boom slightly behind the helicopter so the player immediately sees the wonky heli & can wind up!
    const heliAngle = Math.atan2(-heliPos.x, -heliPos.z);
    this.yaw = heliAngle - 0.65;
    this.prevYaw = this.yaw;
    this.turntable.rotation.y = this.yaw;
  }

  public exitCab(): void {
    this.isOccupied = false;
    this.isCharging = false;
    this.charge = 0;
    this.audio.updateCraneAudio(false, 0, 0);
  }

  public setSlewKeyInput(dir: number): void {
    this.slewInput = dir;
    if (dir !== 0) {
      this.preferredWhipDir = dir;
    }
  }

  public applyMouseSlew(dx: number): void {
    if (!this.isOccupied) return;
    // Negative dx turns left (+yaw), positive dx turns right (-yaw)
    const impulse = -dx * 0.0042;
    this.angularVelocity = THREE.MathUtils.clamp(this.angularVelocity + impulse, -1.6, 1.6);
    if (Math.abs(dx) > 1.5) {
      this.preferredWhipDir = dx > 0 ? -1 : 1;
    }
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

  /**
   * Explicit reverse whip on Right Click for players who want manual direction control.
   */
  public triggerReverseWhip(heliPos: THREE.Vector3): void {
    if (!this.isOccupied || this.whipCooldown > 0) return;
    this.isCharging = false;
    this.releasePowerSwat(heliPos, -1);
  }

  private releasePowerSwat(heliPos: THREE.Vector3, dirOverride: number): void {
    // Determine smart whip direction toward the helicopter (unless overridden)
    const heliYaw = Math.atan2(-heliPos.x, -heliPos.z);
    let diff = heliYaw - this.yaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;

    let whipSign: number;
    if (dirOverride !== 0) {
      whipSign = diff >= 0 ? -1 : 1;
    } else if (Math.abs(diff) > 0.08) {
      whipSign = diff >= 0 ? 1 : -1;
    } else {
      whipSign = this.preferredWhipDir || 1;
    }

    const powerFactor = Math.max(0.42, this.charge);
    // Massive peak angular velocity: up to 4.5 rad/s -> ~110 m/s (~396 km/h) at boom head!
    const peakAngVel = (2.1 + powerFactor * 2.45) * whipSign;
    this.angularVelocity = peakAngVel;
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
    // Beacon highlight when 4th fuse popped and player needs to climb crane
    this.cabBeaconRing.visible = highlightCrane && !this.isOccupied;
    if (highlightCrane && !this.isOccupied) {
      this.cabBeaconLight.intensity = 3.5 + Math.sin(timeSec * 6.5) * 2.0;
      this.cabBeaconRing.scale.setScalar(1.0 + Math.sin(timeSec * 5.0) * 0.14);
    } else {
      this.cabBeaconLight.intensity = 0;
    }

    if (this.whipCooldown > 0) {
      this.whipCooldown = Math.max(0, this.whipCooldown - dt);
    }

    this.prevYaw = this.yaw;

    if (this.isOccupied) {
      if (this.isCharging) {
        this.charge = Math.min(1, this.charge + dt * 1.28);
        // Subtle wind-up coil drag while charging
        this.angularVelocity *= Math.max(0, 1 - dt * 5.5);
      } else {
        // Manual slew via A/D keys
        if (this.slewInput !== 0) {
          this.angularVelocity += this.slewInput * 4.2 * dt;
          if (Math.abs(this.angularVelocity) < 1.8) {
            this.angularVelocity = THREE.MathUtils.clamp(this.angularVelocity, -1.7, 1.7);
          }
        }
        // Heavy industrial angular friction
        const damping = Math.abs(this.angularVelocity) > 2.0 ? 1.85 : 3.2;
        this.angularVelocity *= Math.max(0, 1 - damping * dt);
      }

      this.yaw += this.angularVelocity * dt;
      this.turntable.rotation.y = this.yaw;

      // Animate interior levers & overdrive hammer glow
      const leverTilt = THREE.MathUtils.clamp(-this.angularVelocity * 0.25, -0.55, 0.55);
      this.leftLever.rotation.x = -this.charge * 0.65 + leverTilt * 0.3;
      this.rightLever.rotation.x = -this.charge * 0.65 - leverTilt * 0.3;
      this.hammerGlowMat.emissiveIntensity = 0.35 + this.charge * 3.8 + Math.min(2.5, Math.abs(this.angularVelocity) * 0.8);

      // Update crane hydraulic audio
      this.audio.updateCraneAudio(true, this.angularVelocity, this.charge);

      // Place First-Person Camera inside the panoramic Operator Cab looking down the massive boom!
      const chargeRumble = this.charge * 0.055;
      const rumbleVec = new THREE.Vector3(
        (Math.random() - 0.5) * chargeRumble,
        (Math.random() - 0.5) * chargeRumble,
        (Math.random() - 0.5) * chargeRumble
      );

      // Slight FOV pull-back during charge for awesome wind-up anticipation!
      const targetFov = 84 + this.charge * 9 + Math.min(7, Math.abs(this.angularVelocity) * 1.6);
      camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, Math.min(1, dt * 10));
      camera.updateProjectionMatrix();

      // Local cab eye offset inside the glass cab, slightly offset to see the full 26m steel boom sweeping ahead
      const localEye = new THREE.Vector3(2.15, 0.65, -1.25);
      const worldEye = localEye.applyMatrix4(this.turntable.matrixWorld);
      camera.position.copy(worldEye).add(shakeOffset).add(rumbleVec);
      camera.rotation.order = 'YXZ';
      camera.rotation.y = this.yaw + 0.04;
      camera.rotation.x = -0.05;
      camera.rotation.z = THREE.MathUtils.clamp(-this.angularVelocity * 0.032, -0.14, 0.14);

      if (checkCollision && Math.abs(this.angularVelocity) > 0.35) {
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
      // Gentle idle wind drift when unoccupied
      this.yaw = Math.sin(timeSec * 0.12) * 0.18;
      this.turntable.rotation.y = this.yaw;
      this.hammerGlowMat.emissiveIntensity = highlightCrane ? 1.2 + Math.sin(timeSec * 7) * 0.8 : 0.3;
      this.audio.updateCraneAudio(false, 0, 0);
    }

    return null;
  }
}
