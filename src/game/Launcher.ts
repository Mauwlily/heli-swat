import * as THREE from 'three';
import type { AudioEngine } from './AudioEngine';
import type { EffectsManager } from './Effects';
import type { DockyardTextures } from './Textures';
import type { LauncherSite } from './World';

export interface MountedLauncherUnit {
  id: string;
  name: string;
  position: THREE.Vector3;
  used: boolean;
  root: THREE.Group;
  turretYawGroup: THREE.Group;
  turretPitchGroup: THREE.Group;
  beaconBeam: THREE.Mesh;
  beaconLight: THREE.PointLight;
  muzzlePoint: THREE.Object3D;
}

interface PlayerGuidedRocket {
  mesh: THREE.Group;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  homing: boolean;
  life: number;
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

  private readonly scene: THREE.Scene;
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
      color: 0x2a313b,
      metalness: 0.7,
      roughness: 0.38,
    });
    const oliveMat = new THREE.MeshStandardMaterial({
      color: 0x4b5b43,
      metalness: 0.38,
      roughness: 0.55,
    });
    const hazardMat = new THREE.MeshStandardMaterial({
      map: textures.hazard,
      roughness: 0.5,
    });

    // Pedestal base
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 1.15, 0.95, 10), metalDark);
    base.position.y = 0.48;
    base.castShadow = true;
    root.add(base);

    const trimRing = new THREE.Mesh(new THREE.CylinderGeometry(0.92, 0.92, 0.16, 10), hazardMat);
    trimRing.position.y = 0.95;
    root.add(trimRing);

    const turretYawGroup = new THREE.Group();
    turretYawGroup.position.y = 1.38;
    root.add(turretYawGroup);

    // Swivel yoke
    const yoke = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.55, 0.55), metalDark);
    turretYawGroup.add(yoke);

    const turretPitchGroup = new THREE.Group();
    turretPitchGroup.position.y = 0.25;
    turretYawGroup.add(turretPitchGroup);

    // Twin heavy anti-air rocket tubes
    for (const sx of [-0.36, 0.36]) {
      const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.22, 2.3, 12), oliveMat);
      tube.rotation.x = Math.PI / 2;
      tube.position.set(sx, 0, -0.35);
      tube.castShadow = true;
      turretPitchGroup.add(tube);

      const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.14, 12), hazardMat);
      rim.rotation.x = Math.PI / 2;
      rim.position.set(sx, 0, -1.48);
      turretPitchGroup.add(rim);
    }

    // Center optical lock sight
    const optic = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.32, 0.65), metalDark);
    optic.position.set(0, 0.36, -0.2);
    turretPitchGroup.add(optic);

    const muzzlePoint = new THREE.Object3D();
    muzzlePoint.position.set(0, 0, -1.65);
    turretPitchGroup.add(muzzlePoint);

    // Tall translucent status beacon beam so player can spot ready launchers across the yard
    const beamGeo = new THREE.CylinderGeometry(0.28, 0.68, 22, 12, 1, true);
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0x45f29b,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const beaconBeam = new THREE.Mesh(beamGeo, beamMat);
    beaconBeam.position.y = 11.2;
    root.add(beaconBeam);

    const beaconLight = new THREE.PointLight(0x45f29b, 2.6, 12);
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
      beaconLight,
      muzzlePoint,
    };
  }

  public reset(): void {
    this.mountedUnit = null;
    this.lockProgress = 0;
    this.reloadCooldown = 0;
    if (this.activeRocket) {
      this.scene.remove(this.activeRocket.mesh);
      this.activeRocket = null;
    }
    for (const u of this.units) {
      u.used = false;
      u.beaconBeam.visible = true;
      u.beaconLight.intensity = 2.6;
      u.turretYawGroup.rotation.y = 0;
      u.turretPitchGroup.rotation.x = 0.25;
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

    // Pre-aim roughly toward the helicopter so mounting feels snappy and intuitive
    const toHeli = heliPos.clone().sub(unit.position);
    this.yaw = Math.atan2(-toHeli.x, -toHeli.z);
    const horiz = Math.hypot(toHeli.x, toHeli.z);
    this.pitch = THREE.MathUtils.clamp(Math.atan2(toHeli.y - 1.6, horiz), -0.1, 1.15);
  }

  public dismount(): void {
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

    // Create heavy glowing rocket projectile
    const mesh = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16, 0.18, 1.6, 10),
      new THREE.MeshStandardMaterial({ color: 0xdfe6ef, metalness: 0.5, roughness: 0.35 })
    );
    body.rotation.x = Math.PI / 2;
    mesh.add(body);

    const nose = new THREE.Mesh(
      new THREE.ConeGeometry(0.16, 0.45, 10),
      new THREE.MeshStandardMaterial({ color: 0xff3b28, emissive: 0xff2818, emissiveIntensity: 0.6 })
    );
    nose.rotation.x = -Math.PI / 2;
    nose.position.z = -1.0;
    mesh.add(nose);

    const exhaust = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0xffbb44 })
    );
    exhaust.position.z = 0.9;
    mesh.add(exhaust);

    const light = new THREE.PointLight(0xff9a2e, 4, 16);
    light.position.z = 1.0;
    mesh.add(light);

    mesh.position.copy(startPos);
    this.scene.add(mesh);

    this.activeRocket = {
      mesh,
      position: startPos.clone(),
      velocity: dir.multiplyScalar(54),
      homing,
      life: 4.0,
      sourceLauncher: this.mountedUnit,
    };

    this.reloadCooldown = 2.0;
    this.audio.playRocketLaunch();
    this.effects.spawnSparks(startPos, 14, 0xffc65c, 10);
    this.effects.spawnSmoke(startPos, 0xd8dce4, 0.9, 1.8, 1.0);
    return true;
  }

  public update(
    dt: number,
    timeSec: number,
    camera: THREE.PerspectiveCamera,
    heliPos: THREE.Vector3,
    showBeacons: boolean,
    shakeOffset: THREE.Vector3,
    onRocketHitHeli: (launcher: MountedLauncherUnit) => void
  ): void {
    // Animate unused launcher beacons
    for (const u of this.units) {
      const active = !u.used && showBeacons;
      u.beaconBeam.visible = active;
      u.beaconLight.intensity = active ? 2.2 + Math.sin(timeSec * 4.5) * 0.8 : 0;

      if (u.used && Math.random() < dt * 4.5) {
        const sp = u.position.clone().add(new THREE.Vector3(0, 1.8, 0));
        this.effects.spawnSmoke(sp, 0x2c3038, 0.48, 1.5, 1.1);
      }
    }

    if (this.reloadCooldown > 0) {
      this.reloadCooldown = Math.max(0, this.reloadCooldown - dt);
    }

    // Update mounted turret camera & lock-on tracking
    if (this.mountedUnit) {
      this.mountedUnit.turretYawGroup.rotation.y = this.yaw;
      this.mountedUnit.turretPitchGroup.rotation.x = this.pitch;

      const pivotPos = this.mountedUnit.position.clone().add(new THREE.Vector3(0, 2.25, 0));
      const camBack = new THREE.Vector3(0, 0.25, 1.55).applyEuler(
        new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ')
      );

      camera.fov = THREE.MathUtils.lerp(camera.fov, 54, Math.min(1, dt * 10));
      camera.updateProjectionMatrix();
      camera.position.copy(pivotPos).add(camBack).add(shakeOffset);
      camera.rotation.order = 'YXZ';
      camera.rotation.y = this.yaw;
      camera.rotation.x = this.pitch;
      camera.rotation.z = 0;

      // Compute angle between aim forward and helicopter
      const aimDir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
      const toHeli = heliPos.clone().sub(camera.position).normalize();
      const dot = aimDir.dot(toHeli);

      if (dot > 0.945 && !this.activeRocket) {
        const prevLocked = this.lockProgress >= 0.85;
        this.lockProgress = Math.min(1, this.lockProgress + dt * 1.55);
        const nowLocked = this.lockProgress >= 0.85;

        this.lockBeepTimer -= dt;
        if (!prevLocked && nowLocked) {
          this.audio.playLockBeep(true);
          this.lockBeepTimer = 0.22;
        } else if (this.lockBeepTimer <= 0) {
          this.audio.playLockBeep(nowLocked);
          this.lockBeepTimer = nowLocked ? 0.24 : 0.16;
        }
      } else {
        this.lockProgress = Math.max(0, this.lockProgress - dt * 1.2);
      }
    }

    // Update active player rocket in flight
    if (this.activeRocket) {
      const r = this.activeRocket;
      r.life -= dt;

      if (r.homing) {
        const desiredDir = heliPos.clone().add(new THREE.Vector3(0, -0.8, 0)).sub(r.position).normalize();
        const speed = 64;
        r.velocity.lerp(desiredDir.multiplyScalar(speed), Math.min(1, dt * 10.5));
      }

      r.position.addScaledVector(r.velocity, dt);
      r.mesh.position.copy(r.position);
      r.mesh.lookAt(r.position.clone().add(r.velocity));

      // Dense rocket exhaust smoke trail
      this.effects.spawnSmoke(r.position, 0xe8edf5, 0.55, 0.5, 0.75);
      if (Math.random() < 0.6) {
        this.effects.spawnSparks(r.position, 2, 0xff9b32, 6);
      }

      const distToHeli = r.position.distanceTo(heliPos);
      if (distToHeli < 5.0) {
        // DIRECT HIT!
        const hitLauncher = r.sourceLauncher;
        hitLauncher.used = true;
        hitLauncher.beaconBeam.visible = false;
        hitLauncher.beaconLight.intensity = 0;

        this.scene.remove(r.mesh);
        this.activeRocket = null;
        this.dismount();
        onRocketHitHeli(hitLauncher);
      } else if (r.life <= 0 || r.position.y <= 0.2) {
        this.effects.spawnExplosion(r.position, 0.9);
        this.scene.remove(r.mesh);
        this.activeRocket = null;
      }
    }
  }
}
