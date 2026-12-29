import * as THREE from 'three';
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
}

interface IncomingHeliRocket {
  mesh: THREE.Group;
  markerMesh: THREE.Mesh;
  startPos: THREE.Vector3;
  targetPos: THREE.Vector3;
  progress: number;
  duration: number;
}

type AttackState = 'COOLDOWN' | 'MINIGUN_WINDUP' | 'MINIGUN_FIRE' | 'ROCKET_BARRAGE';

export class HelicopterBoss {
  public readonly root = new THREE.Group();
  public readonly hullMeshes: THREE.Object3D[] = [];
  public readonly fuseHitboxes: THREE.Mesh[] = [];

  public readonly position = new THREE.Vector3(0, 26, -38);
  public readonly velocity = new THREE.Vector3();
  public isWonky = false;
  public isCrashing = false;
  public hasCrashed = false;

  private readonly mainRotor = new THREE.Group();
  private readonly tailRotor = new THREE.Group();
  private readonly minigunBarrels: THREE.Mesh[] = [];
  private readonly bellySlots: BellySlot[] = [];
  private readonly laserLine: THREE.Line;
  private readonly laserMat: THREE.LineBasicMaterial;
  private readonly spotlightCone: THREE.Mesh;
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
  private grazeBounceVel = new THREE.Vector3();
  private crashAngVel = new THREE.Vector3();
  private currentYaw = 0;
  private currentPitch = 0;
  private currentRoll = 0;

  private readonly scene: THREE.Scene;
  private readonly effects: EffectsManager;
  private readonly audio: AudioEngine;
  private readonly gunmetalMat: THREE.MeshStandardMaterial;
  private readonly hazardMat: THREE.MeshStandardMaterial;

  constructor(
    scene: THREE.Scene,
    textures: DockyardTextures,
    effects: EffectsManager,
    audio: AudioEngine
  ) {
    this.scene = scene;
    this.effects = effects;
    this.audio = audio;

    this.gunmetalMat = new THREE.MeshStandardMaterial({
      map: textures.gunmetal,
      color: 0x3b4350,
      metalness: 0.65,
      roughness: 0.38,
    });
    this.hazardMat = new THREE.MeshStandardMaterial({
      map: textures.hazard,
      roughness: 0.5,
      metalness: 0.3,
    });

    const { laserLine, laserMat, spotlightCone } = this.buildModel();
    this.laserLine = laserLine;
    this.laserMat = laserMat;
    this.spotlightCone = spotlightCone;

    this.root.position.copy(this.position);
    scene.add(this.root);
    scene.add(this.laserLine);
  }

  private addHullMesh(mesh: THREE.Mesh): THREE.Mesh {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.root.add(mesh);
    this.hullMeshes.push(mesh);
    return mesh;
  }

  private buildModel(): {
    laserLine: THREE.Line;
    laserMat: THREE.LineBasicMaterial;
    spotlightCone: THREE.Mesh;
  } {
    const darkMetal = new THREE.MeshStandardMaterial({
      color: 0x1d222a,
      metalness: 0.72,
      roughness: 0.35,
    });
    const canopyMat = new THREE.MeshStandardMaterial({
      color: 0x1c2f44,
      emissive: 0xff6a1a,
      emissiveIntensity: 0.32,
      metalness: 0.85,
      roughness: 0.14,
    });
    const armorTrim = new THREE.MeshStandardMaterial({
      color: 0x525d6d,
      metalness: 0.6,
      roughness: 0.42,
    });

    // Main armored fuselage body
    const fuselage = new THREE.Mesh(new THREE.BoxGeometry(3.8, 2.7, 8.6), this.gunmetalMat);
    fuselage.position.set(0, 0.2, 0);
    this.addHullMesh(fuselage);

    // Armored nose cone
    const nose = new THREE.Mesh(new THREE.BoxGeometry(3.0, 2.0, 3.0), this.gunmetalMat);
    nose.position.set(0, -0.1, -5.2);
    nose.rotation.x = 0.16;
    this.addHullMesh(nose);

    // Tinted cockpit canopy
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(2.7, 1.35, 3.2), canopyMat);
    canopy.position.set(0, 1.15, -3.5);
    canopy.rotation.x = 0.26;
    this.addHullMesh(canopy);

    // Twin turbine nacelles on top
    for (const sx of [-1.45, 1.45]) {
      const turbine = new THREE.Mesh(new THREE.CylinderGeometry(0.68, 0.78, 4.4, 10), darkMetal);
      turbine.rotation.x = Math.PI / 2;
      turbine.position.set(sx, 1.85, 0.3);
      this.addHullMesh(turbine);
    }

    // Stub weapon wings
    const wings = new THREE.Mesh(new THREE.BoxGeometry(10.2, 0.55, 2.3), armorTrim);
    wings.position.set(0, 0.15, -0.6);
    this.addHullMesh(wings);

    // Twin Rotary Miniguns & Rocket Pods under wings
    for (const sx of [-3.6, 3.6]) {
      const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 2.4, 10), darkMetal);
      pod.rotation.x = Math.PI / 2;
      pod.position.set(sx, -0.55, -0.7);
      this.addHullMesh(pod);

      const gun = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 2.8, 8), darkMetal);
      gun.rotation.x = Math.PI / 2;
      gun.position.set(sx * 0.68, -0.85, -3.2);
      this.addHullMesh(gun);
      this.minigunBarrels.push(gun);
    }

    // Tail Boom
    const tailBoom = new THREE.Mesh(new THREE.BoxGeometry(1.15, 1.25, 7.6), this.gunmetalMat);
    tailBoom.position.set(0, 0.7, 7.6);
    this.addHullMesh(tailBoom);

    // Tail vertical fin + hazard stripe
    const tailFin = new THREE.Mesh(new THREE.BoxGeometry(0.38, 3.1, 1.9), this.hazardMat);
    tailFin.position.set(0, 2.1, 10.9);
    tailFin.rotation.x = -0.22;
    this.addHullMesh(tailFin);

    // Tail horizontal stabilizers
    const stab = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.24, 1.15), armorTrim);
    stab.position.set(0, 0.85, 9.8);
    this.addHullMesh(stab);

    // Main Rotor Mast & 4 Long Blades
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.48, 1.5, 10), darkMetal);
    mast.position.set(0, 2.35, -0.2);
    this.root.add(mast);

    this.mainRotor.position.set(0, 3.05, -0.2);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 0.65, 0.35, 10), darkMetal);
    this.mainRotor.add(hub);
    for (let i = 0; i < 4; i++) {
      const bladePivot = new THREE.Group();
      bladePivot.rotation.y = (i * Math.PI) / 2;
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.08, 7.4), darkMetal);
      blade.position.z = 3.8;
      bladePivot.add(blade);
      const tip = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.09, 0.7), this.hazardMat);
      tip.position.z = 7.15;
      bladePivot.add(tip);
      this.mainRotor.add(bladePivot);
    }
    this.root.add(this.mainRotor);

    // Tail Rotor
    this.tailRotor.position.set(0.48, 2.3, 11.2);
    for (let i = 0; i < 2; i++) {
      const tb = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.4, 0.24), darkMetal);
      tb.rotation.x = (i * Math.PI) / 2;
      this.tailRotor.add(tb);
    }
    this.root.add(this.tailRotor);

    // Searchlight cone under nose
    const coneGeo = new THREE.ConeGeometry(4.2, 22, 16, 1, true);
    coneGeo.translate(0, -11, 0);
    coneGeo.rotateX(Math.PI / 2 - 0.55);
    const coneMat = new THREE.MeshBasicMaterial({
      color: 0xffd79b,
      transparent: true,
      opacity: 0.09,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const spotlightCone = new THREE.Mesh(coneGeo, coneMat);
    spotlightCone.position.set(0, -0.8, -5.8);
    this.root.add(spotlightCone);

    // 4 Belly Armor Plates + Recessed Glowing Red Fuses
    const slotOffsets = [
      new THREE.Vector3(-1.05, -1.25, -1.85),
      new THREE.Vector3(1.05, -1.25, -1.85),
      new THREE.Vector3(-1.05, -1.25, 1.85),
      new THREE.Vector3(1.05, -1.25, 1.85),
    ];

    slotOffsets.forEach((offset, idx) => {
      const fuseGroup = new THREE.Group();
      fuseGroup.position.copy(offset);

      // Recessed socket frame
      const socket = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.35, 2.05), darkMetal);
      socket.position.y = 0.15;
      fuseGroup.add(socket);

      // Glowing RED FUSE cylinder core
      const fuseCoreMat = new THREE.MeshStandardMaterial({
        color: 0xff2218,
        emissive: 0xff1e14,
        emissiveIntensity: 0.2,
        roughness: 0.25,
        metalness: 0.2,
      });
      const fuseCore = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.65, 12), fuseCoreMat);
      fuseCore.rotation.x = Math.PI / 2;
      fuseCore.position.y = -0.18;
      fuseGroup.add(fuseCore);

      // Metallic end caps on fuse
      const capGeo = new THREE.CylinderGeometry(0.47, 0.47, 0.24, 12);
      const capF = new THREE.Mesh(capGeo, armorTrim);
      capF.rotation.x = Math.PI / 2;
      capF.position.set(0, -0.18, -0.82);
      fuseGroup.add(capF);
      const capB = capF.clone();
      capB.position.z = 0.82;
      fuseGroup.add(capB);

      // Pulsing outer red glow halo (visible when exposed!)
      const fuseHaloMat = new THREE.MeshBasicMaterial({
        color: 0xff3b28,
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
      });
      const fuseHalo = new THREE.Mesh(new THREE.SphereGeometry(0.95, 12, 10), fuseHaloMat);
      fuseHalo.position.y = -0.25;
      fuseGroup.add(fuseHalo);

      // Generous invisible raycast hitbox for crisp shooting of the exposed red fuse
      const hitbox = new THREE.Mesh(
        new THREE.BoxGeometry(1.8, 1.15, 2.2),
        new THREE.MeshBasicMaterial({ visible: false })
      );
      hitbox.position.y = -0.25;
      hitbox.userData = { fuseIndex: idx };
      fuseGroup.add(hitbox);
      this.fuseHitboxes.push(hitbox);

      // Point light illuminating underside red when exposed
      const fuseLight = new THREE.PointLight(0xff2818, 0, 12);
      fuseLight.position.set(0, -0.8, 0);
      fuseGroup.add(fuseLight);

      this.root.add(fuseGroup);

      // Detachable Belly Armor Plate covering the fuse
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
      });
    });

    // Minigun warning laser line
    const laserMat = new THREE.LineBasicMaterial({
      color: 0xff2820,
      transparent: true,
      opacity: 0.85,
    });
    const laserGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(),
    ]);
    const laserLine = new THREE.Line(laserGeo, laserMat);
    laserLine.visible = false;

    return { laserLine, laserMat, spotlightCone };
  }

  private createBellyPlateMesh(): THREE.Mesh {
    const plate = new THREE.Mesh(new THREE.BoxGeometry(1.82, 0.34, 2.5), this.gunmetalMat);
    const trim = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.12, 0.36), this.hazardMat);
    trim.position.set(0, -0.14, 0);
    plate.add(trim);
    plate.castShadow = true;
    return plate;
  }

  public reset(): void {
    this.position.set(0, 26, -38);
    this.velocity.set(0, 0, 0);
    this.grazeBounceVel.set(0, 0, 0);
    this.crashAngVel.set(0, 0, 0);
    this.isWonky = false;
    this.isCrashing = false;
    this.hasCrashed = false;
    this.orbitAngle = -Math.PI / 2;
    this.orbitDir = 1;
    this.attackState = 'COOLDOWN';
    this.attackTimer = 2.8;
    this.flinchTimer = 0;
    this.currentYaw = 0;
    this.currentPitch = 0;
    this.currentRoll = 0;
    this.mainRotor.visible = true;
    this.spotlightCone.visible = true;
    this.laserLine.visible = false;

    // Clear active heli rockets
    for (const r of this.heliRockets) {
      this.scene.remove(r.mesh);
      this.scene.remove(r.markerMesh);
    }
    this.heliRockets.length = 0;

    // Re-attach any detached belly armor plates & reset fuses
    for (const slot of this.bellySlots) {
      if (!slot.plateAttached) {
        const freshPlate = this.createBellyPlateMesh();
        freshPlate.position.set(slot.localOffset.x, slot.localOffset.y - 0.36, slot.localOffset.z);
        this.root.add(freshPlate);
        this.hullMeshes.push(freshPlate);
        slot.plateMesh = freshPlate;
        slot.plateAttached = true;
      }
      slot.fuseCoreMat.color.setHex(0xff2218);
      slot.fuseCoreMat.emissive.setHex(0xff1e14);
      slot.fuseCoreMat.emissiveIntensity = 0.2;
      slot.fuseHaloMat.opacity = 0;
      slot.fuseLight.intensity = 0;
    }

    this.root.position.copy(this.position);
    this.root.rotation.set(0, 0, 0);
  }

  /**
   * Detaches the specified belly armor plate so it physically tumbles off the helicopter,
   * exposing the glowing red fuse underneath.
   */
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
        (Math.random() - 0.5) * 9,
        -4 - Math.random() * 4,
        (Math.random() - 0.5) * 9
      );
      const rotVel = new THREE.Vector3(
        (Math.random() - 0.5) * 10,
        (Math.random() - 0.5) * 10,
        (Math.random() - 0.5) * 10
      );
      this.effects.addFallingDebris(slot.plateMesh, fallVel, rotVel, 22);
    }

    this.flinchTimer = 1.1;
    this.attackState = 'COOLDOWN';
    this.attackTimer = 2.6;
    this.laserLine.visible = false;
    this.effects.spawnExplosion(worldPos, 1.15);
    this.audio.playPlateDetach();

    return worldPos;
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
    this.effects.spawnExplosion(worldPos, isFinalFourth ? 1.7 : 1.25);
    this.effects.spawnSparks(worldPos, isFinalFourth ? 50 : 28, 0xff5a28, 16);
    this.audio.playFusePop(isFinalFourth);

    if (isFinalFourth) {
      this.isWonky = true;
      this.attackState = 'COOLDOWN';
      this.laserLine.visible = false;
      this.spotlightCone.visible = false;
    }

    return worldPos;
  }

  public getFuseWorldPosition(fuseIndex: number, out = new THREE.Vector3()): THREE.Vector3 {
    const slot = this.bellySlots[fuseIndex];
    if (!slot) return out.copy(this.position);
    return slot.fuseGroup.getWorldPosition(out);
  }

  /**
   * Grazing tap from crane boom (not enough speed for knockout).
   */
  public applyGrazeBounce(dir: THREE.Vector3, speed: number): void {
    this.grazeBounceVel.copy(dir).multiplyScalar(Math.max(12, speed * 0.7));
    this.flinchTimer = 0.65;
  }

  /**
   * Home-run knockout swat from the Tower Crane!
   */
  public launchFromSwat(impulseDir: THREE.Vector3, impactSpeedMs: number): void {
    this.isCrashing = true;
    this.hasCrashed = false;
    this.laserLine.visible = false;
    this.mainRotor.visible = false; // Main rotor blades violently sheared off!

    const launchSpeed = Math.max(38, Math.min(68, impactSpeedMs * 1.15));
    this.velocity.copy(impulseDir).multiplyScalar(launchSpeed);
    this.velocity.y = Math.max(10, this.velocity.y + 8);
    this.crashAngVel.set(4.5 + Math.random() * 2, 7.5 * (Math.random() > 0.5 ? 1 : -1), 5.2);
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
    onCrashImpact: (pos: THREE.Vector3) => void
  ): void {
    // 1. Update fuse visual glow & damaged socket smoke
    this.smokeTimer -= dt;
    const emitSmokeNow = this.smokeTimer <= 0;
    if (emitSmokeNow) {
      this.smokeTimer = this.isCrashing ? 0.035 : this.isWonky ? 0.065 : 0.14;
    }

    for (let i = 0; i < this.bellySlots.length; i++) {
      const slot = this.bellySlots[i];
      const state = fuseStates[i];
      if (state === 'EXPOSED') {
        const pulse = 0.5 + 0.5 * Math.sin(timeSec * 12);
        slot.fuseCoreMat.emissiveIntensity = 1.6 + pulse * 1.8;
        slot.fuseHaloMat.opacity = 0.28 + pulse * 0.28;
        slot.fuseLight.intensity = 4.5 + pulse * 4.0;
        if (emitSmokeNow && Math.random() < 0.35) {
          const wp = new THREE.Vector3();
          slot.fuseGroup.getWorldPosition(wp);
          this.effects.spawnSparks(wp, 2, 0xff4530, 5);
        }
      } else if (state === 'POPPED') {
        if (emitSmokeNow) {
          const wp = new THREE.Vector3();
          slot.fuseGroup.getWorldPosition(wp);
          this.effects.spawnSmoke(wp, 0x202229, 0.75, 2.2, 1.3);
          if (this.isWonky && Math.random() < 0.55) {
            this.effects.spawnSmoke(wp, 0xff621a, 0.55, 1.4, 0.45);
          }
        }
      }
    }

    // 2. Crash Physics Sequence (after Crane Swat!)
    if (this.isCrashing) {
      if (!this.hasCrashed) {
        this.velocity.y -= 17.5 * dt;
        this.position.addScaledVector(this.velocity, dt);
        this.root.position.copy(this.position);
        this.root.rotation.x += this.crashAngVel.x * dt;
        this.root.rotation.y += this.crashAngVel.y * dt;
        this.root.rotation.z += this.crashAngVel.z * dt;

        if (emitSmokeNow) {
          this.effects.spawnSmoke(this.position, 0x1b1d24, 1.45, 2.5, 1.6);
          this.effects.spawnSmoke(this.position, 0xff5a18, 1.0, 1.2, 0.5);
        }

        // Check ground or perimeter impact
        if (this.position.y <= 2.2 || Math.abs(this.position.x) > 60 || Math.abs(this.position.z) > 60) {
          this.position.y = Math.max(2.0, this.position.y);
          this.root.position.copy(this.position);
          this.hasCrashed = true;
          this.effects.spawnExplosion(this.position, 3.2);
          this.effects.spawnShockwave(this.position, 30, 0xff8c24, 0.85);
          this.audio.playCrashExplosion();
          onCrashImpact(this.position.clone());
        }
      }
      this.updateHeliRockets(dt, playerPos, onDamagePlayer);
      return;
    }

    // 3. Spin Rotors (stuttering when wonky!)
    if (this.isWonky) {
      const stutter = 12 + Math.sin(timeSec * 8.5) * 6.5 + Math.cos(timeSec * 17) * 3.5;
      this.mainRotor.rotation.y += Math.max(3, stutter) * dt;
      this.tailRotor.rotation.x += 16 * dt;
    } else {
      this.mainRotor.rotation.y += 28 * dt;
      this.tailRotor.rotation.x += 38 * dt;
    }

    // 4. Flight Trajectory
    if (this.flinchTimer > 0) {
      this.flinchTimer = Math.max(0, this.flinchTimer - dt);
    }

    let desiredPos: THREE.Vector3;

    if (this.isWonky) {
      // Crippled & unable to flee: circles right through the central Tower Crane boom strike ring!
      this.orbitAngle += dt * 0.56;
      const wobbleR = 19.5 + Math.sin(timeSec * 1.45) * 3.4;
      const wobbleY = 18.9 + Math.sin(timeSec * 3.1) * 1.25 + Math.cos(timeSec * 5.7) * 0.55;
      desiredPos = new THREE.Vector3(
        Math.cos(this.orbitAngle) * wobbleR,
        wobbleY,
        Math.sin(this.orbitAngle) * wobbleR
      );

      // Add extra smoke & fire from tail/turbines
      if (emitSmokeNow) {
        this.effects.spawnSmoke(
          this.position.clone().add(new THREE.Vector3(0, 1.5, 0)),
          0x1c1e26,
          1.15,
          3.1,
          1.5
        );
        if (Math.random() < 0.4) {
          this.effects.spawnSparks(this.position, 5, 0xffaa33, 10);
        }
      }
    } else if (hasExposedFuse) {
      // Slightly closer, lower orbit so the exposed glowing red belly fuse is clean to ADS & shoot!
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
      // Standard armored patrol orbit around the dockyard
      this.orbitAngle += dt * 0.28 * this.orbitDir;
      const r = 37 + Math.sin(timeSec * 0.45) * 6;
      desiredPos = new THREE.Vector3(
        Math.cos(this.orbitAngle) * r,
        24.5 + Math.sin(timeSec * 0.9) * 2.4,
        Math.sin(this.orbitAngle) * r
      );
    }

    // Smooth steering + graze bounce decay
    const prevPos = this.position.clone();
    const followRate = this.isWonky ? 2.6 : 1.9;
    this.position.lerp(desiredPos, Math.min(1, dt * followRate));
    if (this.grazeBounceVel.lengthSq() > 0.01) {
      this.position.addScaledVector(this.grazeBounceVel, dt);
      this.grazeBounceVel.multiplyScalar(Math.max(0, 1 - dt * 3.8));
    }
    this.velocity.copy(this.position).sub(prevPos).divideScalar(Math.max(dt, 0.001));

    // Orientation
    let targetYaw: number;
    let targetPitch: number;
    let targetRoll: number;

    if (this.isWonky) {
      // Visibly wonky, struggling to stay airborne!
      targetYaw = Math.atan2(-this.velocity.x, -this.velocity.z) + Math.sin(timeSec * 4.2) * 0.45;
      targetPitch = Math.sin(timeSec * 4.8) * 0.32 + Math.cos(timeSec * 8.1) * 0.14;
      targetRoll = 0.28 + Math.sin(timeSec * 5.6) * 0.44 + Math.cos(timeSec * 11.3) * 0.12;
    } else {
      const toPlayerX = playerPos.x - this.position.x;
      const toPlayerZ = playerPos.z - this.position.z;
      targetYaw = Math.atan2(-toPlayerX, -toPlayerZ);
      // When fuse is exposed, gently pitch nose slightly up so belly fuse tilts cleanly toward player!
      targetPitch = hasExposedFuse ? 0.22 : -0.1;
      targetRoll =
        Math.sin(timeSec * 1.4) * 0.14 +
        (hasExposedFuse ? 0.16 * this.orbitDir : 0) +
        (this.flinchTimer > 0 ? Math.sin(timeSec * 28) * 0.38 * this.flinchTimer : 0);
    }

    // Shortest-angle yaw lerp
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

    // 5. Combat Attacks (disabled once wonky or during title)
    if (allowAttacks && !this.isWonky) {
      this.updateCombatAI(dt, playerPos, playerEyePos, world, onDamagePlayer, onAlert);
    } else {
      this.laserLine.visible = false;
    }

    this.updateHeliRockets(dt, playerPos, onDamagePlayer);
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
      this.laserLine.visible = false;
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
      // Spin barrels + show warning laser
      for (const b of this.minigunBarrels) b.rotation.z += dt * 18;
      const gunWorld = this.position.clone().add(new THREE.Vector3(0, -1.2, 0));
      const posAttr = this.laserLine.geometry.getAttribute('position') as THREE.BufferAttribute;
      posAttr.setXYZ(0, gunWorld.x, gunWorld.y, gunWorld.z);
      posAttr.setXYZ(1, playerEyePos.x, playerEyePos.y - 0.3, playerEyePos.z);
      posAttr.needsUpdate = true;
      this.laserLine.visible = true;
      this.laserMat.opacity = 0.45 + 0.5 * Math.sin(this.attackTimer * 35);

      if (this.attackTimer <= 0) {
        this.attackState = 'MINIGUN_FIRE';
        this.attackTimer = 2.1;
        this.minigunShotTimer = 0;
        this.laserLine.visible = false;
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
    // Slight realistic inaccuracy so sprinting & dodging helps even in the open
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
      this.effects.spawnSparks(endPoint, 4, 0xffd066, 9);
    }

    this.effects.spawnTracer(gunOrigin, endPoint, 0xffd25a, 0.085);
    this.audio.playHeliMinigunShot();

    if (!blockedByCover) {
      // Check closest distance of shot ray to player's body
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
      0.1,
      THREE.MathUtils.clamp(playerPos.z + (Math.random() - 0.5) * 7.5, -56, 56)
    );

    const rocketGroup = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.16, 1.3, 8),
      new THREE.MeshStandardMaterial({ color: 0x3b404a, metalness: 0.6, roughness: 0.4 })
    );
    body.rotation.x = Math.PI / 2;
    rocketGroup.add(body);
    const glow = new THREE.Mesh(
      new THREE.SphereGeometry(0.24, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0xff7722 })
    );
    glow.position.z = 0.7;
    rocketGroup.add(glow);
    rocketGroup.position.copy(startPos);
    this.scene.add(rocketGroup);

    // Pulsing red warning target ring on the ground
    const markerMat = new THREE.MeshBasicMaterial({
      color: 0xff3426,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });
    const markerMesh = new THREE.Mesh(new THREE.RingGeometry(2.6, 3.6, 24), markerMat);
    markerMesh.rotation.x = -Math.PI / 2;
    markerMesh.position.set(targetPos.x, 0.14, targetPos.z);
    this.scene.add(markerMesh);

    this.heliRockets.push({
      mesh: rocketGroup,
      markerMesh,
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
    onDamagePlayer: (dmg: number, sourcePos: THREE.Vector3) => void
  ): void {
    for (let i = this.heliRockets.length - 1; i >= 0; i--) {
      const r = this.heliRockets[i];
      r.progress += dt / r.duration;
      const t = Math.min(1, r.progress);

      const pos = new THREE.Vector3().lerpVectors(r.startPos, r.targetPos, t);
      pos.y += Math.sin(t * Math.PI) * 3.5;
      r.mesh.lookAt(r.targetPos);
      r.mesh.position.copy(pos);

      const pulse = 0.85 + 0.25 * Math.sin(t * 24);
      r.markerMesh.scale.setScalar(pulse);

      if (Math.random() < 0.45) {
        this.effects.spawnSmoke(pos, 0x555a66, 0.35, 0.6, 0.45);
      }

      if (r.progress >= 1) {
        this.effects.spawnExplosion(r.targetPos, 1.05);
        this.scene.remove(r.mesh);
        this.scene.remove(r.markerMesh);
        this.heliRockets.splice(i, 1);

        const dist = Math.hypot(playerPos.x - r.targetPos.x, playerPos.z - r.targetPos.z);
        if (dist < 4.5 && playerPos.y < 3.5) {
          const dmg = Math.round(28 * (1 - dist / 5.2));
          onDamagePlayer(Math.max(10, dmg), r.targetPos);
        }
      }
    }
  }
}
