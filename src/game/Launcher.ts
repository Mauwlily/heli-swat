import * as THREE from 'three';
import type { AudioEngine } from './AudioEngine';
import type { EffectsManager } from './Effects';
import type { DockyardTextures } from './Textures';
import type { LauncherSite } from './World';
import { Spring1D, type TraumaSample, expDecayFactor } from './feelMath';

export interface MountedLauncherUnit {
  id: string;
  name: string;
  position: THREE.Vector3;
  used: boolean;
  root: THREE.Group;
  turretYawGroup: THREE.Group;
  turretPitchGroup: THREE.Group;
  beaconBeam: THREE.Mesh;
  beaconRing: THREE.Mesh;
  beaconLight: THREE.PointLight;
  muzzlePoint: THREE.Object3D;
  backblastPoint: THREE.Object3D;
}

interface PlayerGuidedRocket {
  mesh: THREE.Group;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  homing: boolean;
  life: number;
  boostTimer: number;
  boosted: boolean;
  sourceLauncher: MountedLauncherUnit;
}

export class LauncherManager {
  public readonly units: MountedLauncherUnit[] = [];
  public mountedUnit: MountedLauncherUnit | null = null;
  public lockProgress = 0; // 0..1
  public reloadCooldown = 0;

  private yaw = 0;
  private pitch = 0.35;
  private lockBeepTimer = 0;
  private activeRocket: PlayerGuidedRocket | null = null;
  private readonly recoilSpring = new Spring1D(240, 18);
  private readonly fovKickSpring = new Spring1D(180, 16);

  private readonly scene: THREE.Scene;
  private readonly textures: DockyardTextures;
  private readonly effects: EffectsManager;
  private readonly audio: AudioEngine;

  constructor(
    scene: THREE.Scene,
    sites: LauncherSite[],
    textures: DockyardTextures,
    effects: EffectsManager,
    audio: AudioEngine
  ) {
    this.scene = scene;
    this.textures = textures;
    this.effects = effects;
    this.audio = audio;

    for (const site of sites) {
      this.units.push(this.buildLauncherUnit(site, textures));
    }
  }

  private buildLauncherUnit(site: LauncherSite, textures: DockyardTextures): MountedLauncherUnit {
    const root = new THREE.Group();
    root.position.copy(site.position);

    const metalDark = new THREE.MeshStandardMaterial({
      color: 0x262d38,
      metalness: 0.78,
      roughness: 0.32,
      envMapIntensity: 1.2,
    });
    const oliveMat = new THREE.MeshStandardMaterial({
      color: 0x4c5d43,
      metalness: 0.42,
      roughness: 0.5,
      envMapIntensity: 0.9,
    });
    const hazardMat = new THREE.MeshStandardMaterial({
      map: textures.hazard.map,
      bumpMap: textures.hazard.bumpMap,
      bumpScale: 0.04,
      roughnessMap: textures.hazard.roughnessMap,
      roughness: 1.0,
    });

    // Hydraulic outrigger tripod legs
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 + Math.PI / 4;
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, 1.55), metalDark);
      leg.position.set(Math.sin(a) * 1.15, 0.24, Math.cos(a) * 1.15);
      leg.rotation.y = a;
      leg.rotation.x = 0.26;
      leg.castShadow = true;
      root.add(leg);

      const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.3, 0.14, 8), hazardMat);
      foot.position.set(Math.sin(a) * 1.72, 0.07, Math.cos(a) * 1.72);
      root.add(foot);
    }

    // Pedestal base
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.86, 1.18, 0.95, 12), metalDark);
    base.position.y = 0.48;
    base.castShadow = true;
    root.add(base);

    const trimRing = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 0.95, 0.16, 12), hazardMat);
    trimRing.position.y = 0.95;
    root.add(trimRing);

    const turretYawGroup = new THREE.Group();
    turretYawGroup.position.y = 1.38;
    root.add(turretYawGroup);

    const yoke = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.56, 0.58), metalDark);
    turretYawGroup.add(yoke);

    // Side ammo canister box
    const ammoBox = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.42, 0.72), oliveMat);
    ammoBox.position.set(-0.68, -0.05, 0.18);
    turretYawGroup.add(ammoBox);

    const turretPitchGroup = new THREE.Group();
    turretPitchGroup.position.y = 0.26;
    turretYawGroup.add(turretPitchGroup);

    // Twin heavy anti-air rocket tubes with rear blast collars
    for (const sx of [-0.38, 0.38]) {
      const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.22, 2.38, 12), oliveMat);
      tube.rotation.x = Math.PI / 2;
      tube.position.set(sx, 0, -0.35);
      tube.castShadow = true;
      turretPitchGroup.add(tube);

      const frontRim = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.14, 12), hazardMat);
      frontRim.rotation.x = Math.PI / 2;
      frontRim.position.set(sx, 0, -1.52);
      turretPitchGroup.add(frontRim);

      const rearBell = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.29, 0.28, 12), metalDark);
      rearBell.rotation.x = Math.PI / 2;
      rearBell.position.set(sx, 0, 0.88);
      turretPitchGroup.add(rearBell);
    }

    // Center optical lock sight with glowing green lens
    const optic = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.34, 0.7), metalDark);
    optic.position.set(0, 0.38, -0.2);
    turretPitchGroup.add(optic);

    const opticLens = new THREE.Mesh(
      new THREE.CircleGeometry(0.11, 12),
      new THREE.MeshBasicMaterial({ color: 0x52ffaa })
    );
    opticLens.rotation.y = Math.PI;
    opticLens.position.set(0, 0.38, -0.56);
    turretPitchGroup.add(opticLens);

    const muzzlePoint = new THREE.Object3D();
    muzzlePoint.position.set(0, 0, -1.72);
    turretPitchGroup.add(muzzlePoint);

    const backblastPoint = new THREE.Object3D();
    backblastPoint.position.set(0, 0, 1.1);
    turretPitchGroup.add(backblastPoint);

    // Tall translucent additive beacon beam & pulsing ground ring
    const beamGeo = new THREE.CylinderGeometry(0.24, 0.75, 24, 14, 1, true);
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0x45f29b,
      transparent: true,
      opacity: 0.2,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const beaconBeam = new THREE.Mesh(beamGeo, beamMat);
    beaconBeam.position.y = 12.2;
    root.add(beaconBeam);

    const beaconRing = new THREE.Mesh(
      new THREE.RingGeometry(2.1, 2.55, 28),
      new THREE.MeshBasicMaterial({
        color: 0x45f29b,
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    beaconRing.rotation.x = -Math.PI / 2;
    beaconRing.position.y = 0.08;
    root.add(beaconRing);

    const beaconLight = new THREE.PointLight(0x45f29b, 4.2, 16);
    beaconLight.position.y = 2.6;
    root.add(beaconLight);

    this.scene.add(root);

    return {
      id: site.id,
      name: site.name,
      position: site.position.clone(),
      used: false,
      root,
      turretYawGroup,
      turretPitchGroup,
      beaconBeam,
      beaconRing,
      beaconLight,
      muzzlePoint,
      backblastPoint,
    };
  }

  public reset(): void {
    this.mountedUnit = null;
    this.lockProgress = 0;
    this.reloadCooldown = 0;
    this.recoilSpring.reset();
    this.fovKickSpring.reset();
    if (this.activeRocket) {
      this.scene.remove(this.activeRocket.mesh);
      this.activeRocket = null;
    }
    for (const u of this.units) {
      u.used = false;
      u.beaconBeam.visible = true;
      u.beaconRing.visible = true;
      u.beaconLight.intensity = 4.2;
      u.turretYawGroup.rotation.y = 0;
      u.turretPitchGroup.rotation.x = 0.25;
      u.turretPitchGroup.position.z = 0;
    }
  }

  public findInteractable(playerPos: THREE.Vector3): MountedLauncherUnit | null {
    let best: MountedLauncherUnit | null = null;
    let bestDist = 4.2;
    for (const u of this.units) {
      if (u.used) continue;
      const dist = playerPos.distanceTo(u.position);
      if (dist < bestDist) {
        bestDist = dist;
        best = u;
      }
    }
    return best;
  }

  public mount(unit: MountedLauncherUnit, heliPos: THREE.Vector3): void {
    this.mountedUnit = unit;
    this.lockProgress = 0;
    this.reloadCooldown = 0;
    this.recoilSpring.reset();
    this.fovKickSpring.reset();
    this.audio.playMechanicalLatch('mount');

    const toHeli = heliPos.clone().sub(unit.position);
    this.yaw = Math.atan2(-toHeli.x, -toHeli.z);
    const horiz = Math.hypot(toHeli.x, toHeli.z);
    this.pitch = THREE.MathUtils.clamp(Math.atan2(toHeli.y - 1.6, horiz), -0.1, 1.15);
  }

  public dismount(silent = false): void {
    if (this.mountedUnit) {
      this.mountedUnit.turretPitchGroup.position.z = 0;
      if (!silent) this.audio.playMechanicalLatch('dismount');
    }
    this.mountedUnit = null;
    this.lockProgress = 0;
  }

  public applyLookDelta(dx: number, dy: number): void {
    this.yaw -= dx * 0.0018;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * 0.0018, -0.12, 1.28);
  }

  public tryFire(camera: THREE.PerspectiveCamera): boolean {
    if (!this.mountedUnit || this.mountedUnit.used || this.reloadCooldown > 0 || this.activeRocket) {
      return false;
    }

    const startPos = new THREE.Vector3();
    this.mountedUnit.muzzlePoint.getWorldPosition(startPos);

    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
    const homing = this.lockProgress >= 0.85;

    const mesh = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16, 0.18, 1.65, 10),
      new THREE.MeshStandardMaterial({ color: 0xe6edf5, metalness: 0.55, roughness: 0.3 })
    );
    body.rotation.x = Math.PI / 2;
    mesh.add(body);

    const nose = new THREE.Mesh(
      new THREE.ConeGeometry(0.16, 0.48, 10),
      new THREE.MeshStandardMaterial({ color: 0xff3b28, emissive: 0xff2818, emissiveIntensity: 1.2 })
    );
    nose.rotation.x = -Math.PI / 2;
    nose.position.z = -1.04;
    mesh.add(nose);

    const exhaustSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.textures.sprites.flare,
        color: 0xffbb52,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    exhaustSprite.position.z = 0.96;
    exhaustSprite.scale.setScalar(2.4);
    mesh.add(exhaustSprite);

    const light = new THREE.PointLight(0xff9a2e, 10, 22);
    light.position.z = 1.1;
    mesh.add(light);

    mesh.position.copy(startPos);
    this.scene.add(mesh);

    this.activeRocket = {
      mesh,
      position: startPos.clone(),
      velocity: dir.clone().multiplyScalar(32),
      homing,
      life: 4.0,
      boostTimer: 0.12,
      boosted: false,
      sourceLauncher: this.mountedUnit,
    };

    // Physical turret tube kickback + FOV surge + rear backblast plume!
    this.recoilSpring.impulse(6.8);
    this.fovKickSpring.impulse(36);
    this.reloadCooldown = 2.0;
    this.audio.playRocketLaunch();
    this.effects.spawnFlashLight(startPos, 0xffaa38, 16, 0.28, 24);
    this.effects.spawnMuzzleFlare(startPos, 2.5, 0xffb84a, 0.14);
    this.effects.spawnSparks(startPos, 24, 0xffc85c, 15);
    this.effects.spawnSmoke(startPos, 0xd8dce4, 1.8, 2.2, 1.35, false);

    const backPos = new THREE.Vector3();
    this.mountedUnit.backblastPoint.getWorldPosition(backPos);
    const backDir = dir.clone().negate();
    this.effects.spawnDirectedSparks(backPos, backDir, 0.75, 18, 0xffb84c, 18);
    this.effects.spawnSmoke(backPos, 0xd8dce4, 2.2, 1.8, 1.1, false);
    return true;
  }

  public update(
    dt: number,
    timeSec: number,
    camera: THREE.PerspectiveCamera,
    heliPos: THREE.Vector3,
    showBeacons: boolean,
    trauma: TraumaSample,
    onRocketHitHeli: (launcher: MountedLauncherUnit) => void
  ): void {
    for (const u of this.units) {
      const active = !u.used && showBeacons;
      u.beaconBeam.visible = active;
      u.beaconRing.visible = active;
      if (active) {
        u.beaconRing.scale.setScalar(1.0 + Math.sin(timeSec * 4.5) * 0.12);
      }
      u.beaconLight.intensity = active ? 3.8 + Math.sin(timeSec * 4.5) * 1.2 : 0;

      if (u.used && Math.random() < dt * 4.5) {
        const sp = u.position.clone().add(new THREE.Vector3(0, 1.8, 0));
        this.effects.spawnSmoke(sp, 0x2c3038, 0.95, 1.6, 1.3, false);
      }
    }

    if (this.reloadCooldown > 0) {
      this.reloadCooldown = Math.max(0, this.reloadCooldown - dt);
    }

    const recoilZ = this.recoilSpring.step(dt);
    const fovKick = this.fovKickSpring.step(dt);

    if (this.mountedUnit) {
      this.mountedUnit.turretYawGroup.rotation.y = this.yaw;
      this.mountedUnit.turretPitchGroup.rotation.x = this.pitch + recoilZ * 0.14;
      this.mountedUnit.turretPitchGroup.position.z = Math.max(-0.08, recoilZ * 0.16);

      const pivotPos = this.mountedUnit.position.clone().add(new THREE.Vector3(0, 2.25, 0));
      const camBack = new THREE.Vector3(0, 0.25, 1.55 + Math.max(0, recoilZ * 0.08)).applyEuler(
        new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ')
      );

      camera.fov += (54 - camera.fov) * expDecayFactor(12, dt);
      camera.fov = THREE.MathUtils.clamp(camera.fov + fovKick * 0.35, 46, 68);
      camera.updateProjectionMatrix();
      camera.position.set(
        pivotPos.x + camBack.x + trauma.posX,
        pivotPos.y + camBack.y + trauma.posY,
        pivotPos.z + camBack.z + trauma.posZ
      );
      camera.rotation.order = 'YXZ';
      camera.rotation.y = this.yaw + trauma.rotYaw;
      camera.rotation.x = this.pitch + recoilZ * 0.09 + trauma.rotPitch;
      camera.rotation.z = trauma.rotRoll;

      const aimDir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
      const toHeli = heliPos.clone().sub(camera.position).normalize();
      const dot = aimDir.dot(toHeli);

      if (dot > 0.945 && !this.activeRocket) {
        const prevLocked = this.lockProgress >= 0.85;
        this.lockProgress = Math.min(1, this.lockProgress + dt * 1.55);
        const nowLocked = this.lockProgress >= 0.85;

        this.lockBeepTimer -= dt;
        if (!prevLocked && nowLocked) {
          this.audio.playLockBeep(true, 1);
          this.lockBeepTimer = 0.24;
        } else if (this.lockBeepTimer <= 0) {
          this.audio.playLockBeep(nowLocked, this.lockProgress);
          this.lockBeepTimer = nowLocked ? 0.26 : 0.14;
        }
      } else {
        this.lockProgress = Math.max(0, this.lockProgress - dt * 1.2);
      }
    }

    if (this.activeRocket) {
      const r = this.activeRocket;
      r.life -= dt;

      // Two-stage booster ignition pop -> high-speed homing surge!
      if (!r.boosted) {
        r.boostTimer -= dt;
        if (r.boostTimer <= 0) {
          r.boosted = true;
          r.velocity.normalize().multiplyScalar(78);
          this.effects.spawnMuzzleFlare(r.position, 2.6, 0xfff0b8, 0.12);
          this.effects.spawnSparks(r.position, 14, 0xffd268, 12);
        }
      }

      if (r.homing) {
        const desiredDir = heliPos.clone().add(new THREE.Vector3(0, -0.8, 0)).sub(r.position).normalize();
        const targetSpeed = r.boosted ? 78 : 36;
        r.velocity.lerp(desiredDir.multiplyScalar(targetSpeed), expDecayFactor(r.boosted ? 13 : 6, dt));
      }

      r.position.addScaledVector(r.velocity, dt);
      r.mesh.position.copy(r.position);
      r.mesh.lookAt(r.position.clone().add(r.velocity));

      this.effects.spawnSmoke(r.position, 0xe8edf5, 1.35, 0.5, 0.95, false);
      if (Math.random() < 0.78) {
        this.effects.spawnSmoke(r.position, 0xff8c28, 0.92, 0.3, 0.22, true);
      }

      const distToHeli = r.position.distanceTo(heliPos);
      if (distToHeli < 5.2) {
        const hitLauncher = r.sourceLauncher;
        hitLauncher.used = true;
        hitLauncher.beaconBeam.visible = false;
        hitLauncher.beaconRing.visible = false;
        hitLauncher.beaconLight.intensity = 0;

        this.scene.remove(r.mesh);
        this.activeRocket = null;
        this.dismount(true);
        onRocketHitHeli(hitLauncher);
      } else if (r.life <= 0 || r.position.y <= 0.2) {
        this.effects.spawnExplosion(r.position, 1.1);
        this.scene.remove(r.mesh);
        this.activeRocket = null;
      }
    }
  }
}
