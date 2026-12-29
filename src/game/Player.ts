import * as THREE from 'three';
import type { AudioEngine } from './AudioEngine';
import type { DockyardWorld } from './World';

export interface PlayerShotResult {
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  muzzleWorldPos: THREE.Vector3;
}

export class PlayerController {
  public readonly position = new THREE.Vector3(0, 0, 48);
  public readonly velocity = new THREE.Vector3();
  public yaw = 0;
  public pitch = 0.05;

  public health = 100;
  public readonly maxHealth = 100;
  public shield = 50;
  public readonly maxShield = 50;

  public ammo = 30;
  public readonly magSize = 30;
  public isReloading = false;
  public reloadTimer = 0;
  public isADS = false;
  public isCrouching = false;
  public spreadVisual = 0;

  public readonly camera: THREE.PerspectiveCamera;
  public readonly weaponGroup = new THREE.Group();

  private readonly keys = new Set<string>();
  private fireHeld = false;
  private fireCooldown = 0;
  private grounded = true;
  private timeSinceDamaged = 10;
  private walkBobTime = 0;
  private recoilKick = 0;
  private muzzleFlashTimer = 0;
  private muzzleMesh: THREE.Mesh;
  private muzzleLight: THREE.PointLight;
  private muzzleTip = new THREE.Object3D();

  public lastDamageYawOffset = 0;
  public damageIndicatorTimer = 0;

  private readonly audio: AudioEngine;

  constructor(camera: THREE.PerspectiveCamera, audio: AudioEngine) {
    this.camera = camera;
    this.audio = audio;

    const { muzzleMesh, muzzleLight } = this.buildCarbineViewmodel();
    this.muzzleMesh = muzzleMesh;
    this.muzzleLight = muzzleLight;
    this.camera.add(this.weaponGroup);
  }

  private buildCarbineViewmodel(): { muzzleMesh: THREE.Mesh; muzzleLight: THREE.PointLight } {
    const gunmetal = new THREE.MeshStandardMaterial({
      color: 0x475263,
      metalness: 0.62,
      roughness: 0.36,
    });
    const polymer = new THREE.MeshStandardMaterial({
      color: 0x2c323e,
      metalness: 0.22,
      roughness: 0.68,
    });
    const accent = new THREE.MeshStandardMaterial({
      color: 0xd97d22,
      metalness: 0.4,
      roughness: 0.45,
    });

    // Upper receiver
    const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.105, 0.42), gunmetal);
    receiver.position.set(0, 0, -0.04);
    this.weaponGroup.add(receiver);

    // Handguard
    const handguard = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.082, 0.28), polymer);
    handguard.position.set(0, -0.004, -0.36);
    this.weaponGroup.add(handguard);

    // Side tactical orange stripe
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.018, 0.14), accent);
    stripe.position.set(0, 0.015, -0.08);
    this.weaponGroup.add(stripe);

    // Barrel + muzzle brake
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.016, 0.22, 8), gunmetal);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.012, -0.58);
    this.weaponGroup.add(barrel);

    // Magazine
    const mag = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.17, 0.085), polymer);
    mag.position.set(0, -0.12, -0.12);
    mag.rotation.x = 0.22;
    this.weaponGroup.add(mag);

    // Holographic sight housing
    const sightBase = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.022, 0.09), gunmetal);
    sightBase.position.set(0, 0.062, -0.02);
    this.weaponGroup.add(sightBase);

    const frameMat = new THREE.MeshStandardMaterial({ color: 0x1b2028, metalness: 0.6, roughness: 0.35 });
    const leftPost = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.048, 0.05), frameMat);
    leftPost.position.set(-0.026, 0.092, -0.02);
    this.weaponGroup.add(leftPost);

    const rightPost = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.048, 0.05), frameMat);
    rightPost.position.set(0.026, 0.092, -0.02);
    this.weaponGroup.add(rightPost);

    const topBar = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.008, 0.05), frameMat);
    topBar.position.set(0, 0.116, -0.02);
    this.weaponGroup.add(topBar);

    const holoDot = new THREE.Mesh(
      new THREE.SphereGeometry(0.0032, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0xff3b2f })
    );
    holoDot.position.set(0, 0.092, -0.02);
    this.weaponGroup.add(holoDot);

    // Muzzle flash
    this.muzzleTip.position.set(0, 0.012, -0.71);
    this.weaponGroup.add(this.muzzleTip);

    const muzzleMesh = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.085, 0),
      new THREE.MeshBasicMaterial({ color: 0xffdd78, transparent: true, opacity: 0.92 })
    );
    muzzleMesh.position.copy(this.muzzleTip.position);
    muzzleMesh.visible = false;
    this.weaponGroup.add(muzzleMesh);

    const muzzleLight = new THREE.PointLight(0xffb44c, 0, 7);
    muzzleLight.position.copy(this.muzzleTip.position);
    this.weaponGroup.add(muzzleLight);

    this.weaponGroup.position.set(0.24, -0.22, -0.42);
    return { muzzleMesh, muzzleLight };
  }

  public reset(): void {
    this.position.set(0, 0, 48);
    this.velocity.set(0, 0, 0);
    this.yaw = 0;
    this.pitch = 0.06;
    this.health = this.maxHealth;
    this.shield = this.maxShield;
    this.ammo = this.magSize;
    this.isReloading = false;
    this.reloadTimer = 0;
    this.isADS = false;
    this.isCrouching = false;
    this.fireHeld = false;
    this.fireCooldown = 0;
    this.timeSinceDamaged = 10;
    this.recoilKick = 0;
    this.damageIndicatorTimer = 0;
    this.keys.clear();
  }

  public setKey(code: string, down: boolean): void {
    if (down) {
      this.keys.add(code);
      if (code === 'KeyR') {
        this.startReload();
      }
    } else {
      this.keys.delete(code);
    }
  }

  public clearInputs(): void {
    this.keys.clear();
    this.fireHeld = false;
    this.isADS = false;
  }

  public setMouseButton(button: number, down: boolean): void {
    if (button === 0) this.fireHeld = down;
    if (button === 2) this.isADS = down;
  }

  public applyLookDelta(dx: number, dy: number): void {
    const sens = this.isADS ? 0.00125 : 0.0021;
    this.yaw -= dx * sens;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * sens, -1.45, 1.48);
  }

  public startReload(): void {
    if (this.isReloading || this.ammo >= this.magSize) return;
    this.isReloading = true;
    this.reloadTimer = 1.25;
    this.audio.playReload();
  }

  public setWeaponVisible(visible: boolean): void {
    this.weaponGroup.visible = visible;
  }

  public takeDamage(amount: number, sourcePos?: THREE.Vector3): boolean {
    if (amount <= 0) return false;
    this.timeSinceDamaged = 0;

    let remaining = amount;
    let shieldBroken = false;
    if (this.shield > 0) {
      const absorbed = Math.min(this.shield, remaining);
      this.shield -= absorbed;
      remaining -= absorbed;
      if (this.shield <= 0 && absorbed > 0) {
        shieldBroken = true;
      }
    }
    if (remaining > 0) {
      this.health = Math.max(0, this.health - remaining);
    }

    this.audio.playPlayerHit(shieldBroken);

    if (sourcePos) {
      const toSrcX = sourcePos.x - this.position.x;
      const toSrcZ = sourcePos.z - this.position.z;
      const worldAngle = Math.atan2(-toSrcX, -toSrcZ);
      this.lastDamageYawOffset = this.yaw - worldAngle;
      this.damageIndicatorTimer = 0.85;
    }

    return this.health <= 0;
  }

  public getEyePosition(out = new THREE.Vector3()): THREE.Vector3 {
    const eyeH = this.isCrouching ? 1.15 : 1.72;
    return out.set(this.position.x, this.position.y + eyeH, this.position.z);
  }

  public updateFootMovement(
    dt: number,
    world: DockyardWorld,
    allowShooting: boolean,
    shakeOffset: THREE.Vector3
  ): PlayerShotResult | null {
    // Shield regen
    this.timeSinceDamaged += dt;
    if (this.timeSinceDamaged > 4.0 && this.shield < this.maxShield) {
      this.shield = Math.min(this.maxShield, this.shield + 18 * dt);
    }
    if (this.damageIndicatorTimer > 0) {
      this.damageIndicatorTimer = Math.max(0, this.damageIndicatorTimer - dt);
    }

    // Crouch toggle/hold
    this.isCrouching = this.keys.has('KeyC') || this.keys.has('ControlLeft');
    const sprinting =
      (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) && !this.isADS && !this.isCrouching;

    // Input direction relative to yaw
    let moveForward = 0;
    let moveRight = 0;
    if (this.keys.has('KeyW')) moveForward += 1;
    if (this.keys.has('KeyS')) moveForward -= 1;
    if (this.keys.has('KeyD')) moveRight += 1;
    if (this.keys.has('KeyA')) moveRight -= 1;

    const fwdX = -Math.sin(this.yaw);
    const fwdZ = -Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);

    let wishX = fwdX * moveForward + rightX * moveRight;
    let wishZ = fwdZ * moveForward + rightZ * moveRight;
    const wishLen = Math.hypot(wishX, wishZ);
    if (wishLen > 0.001) {
      wishX /= wishLen;
      wishZ /= wishLen;
    }

    const targetSpeed = this.isCrouching ? 4.8 : this.isADS ? 5.6 : sprinting ? 12.2 : 8.4;
    const accel = this.grounded ? 14 : 4.5;
    this.velocity.x = THREE.MathUtils.lerp(this.velocity.x, wishX * targetSpeed, Math.min(1, accel * dt));
    this.velocity.z = THREE.MathUtils.lerp(this.velocity.z, wishZ * targetSpeed, Math.min(1, accel * dt));

    // Jump
    if (this.grounded && this.keys.has('Space')) {
      this.velocity.y = 8.4;
      this.grounded = false;
    }

    // Gravity
    this.velocity.y -= 22.5 * dt;

    this.position.addScaledVector(this.velocity, dt);
    this.grounded = world.resolvePlayerMovement(
      this.position,
      this.velocity,
      0.55,
      this.isCrouching ? 1.35 : 1.9
    );

    // Check Medkit Pickups
    if (this.health < this.maxHealth) {
      for (const mk of world.medkits) {
        if (!mk.available) continue;
        if (this.position.distanceTo(mk.position) < 2.2) {
          this.health = Math.min(this.maxHealth, this.health + 45);
          mk.available = false;
          mk.respawnTimer = 28;
          mk.mesh.visible = false;
          this.audio.playMedkit();
          break;
        }
      }
    }

    // Reload timer
    if (this.isReloading) {
      this.reloadTimer -= dt;
      if (this.reloadTimer <= 0) {
        this.isReloading = false;
        this.ammo = this.magSize;
      }
    }

    // Camera placement & ADS FOV
    const targetFov = this.isADS ? 44 : sprinting && wishLen > 0.1 ? 79 : 74;
    this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, Math.min(1, dt * 14));
    this.camera.updateProjectionMatrix();

    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    if (this.grounded && horizSpeed > 0.6) {
      this.walkBobTime += dt * (sprinting ? 13.5 : 9.5);
    }
    const bobY = this.grounded ? Math.sin(this.walkBobTime) * (this.isADS ? 0.008 : 0.045) : 0;

    const eye = this.getEyePosition();
    this.camera.position.set(
      eye.x + shakeOffset.x,
      eye.y + bobY + shakeOffset.y,
      eye.z + shakeOffset.z
    );
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.y = this.yaw;
    this.camera.rotation.x = this.pitch + this.recoilKick * 0.4;
    this.camera.rotation.z = 0;

    // Weapon viewmodel animation
    this.recoilKick = THREE.MathUtils.lerp(this.recoilKick, 0, Math.min(1, dt * 16));
    this.spreadVisual = THREE.MathUtils.lerp(this.spreadVisual, this.isADS ? 0 : horizSpeed * 0.6, Math.min(1, dt * 10));

    const targetGunX = this.isADS ? 0.0 : 0.24;
    const targetGunY = this.isReloading ? -0.38 : this.isADS ? -0.092 : -0.22;
    const targetGunZ = (this.isADS ? -0.28 : -0.42) + this.recoilKick * 0.14;
    const gunBobX = Math.cos(this.walkBobTime * 0.5) * (this.isADS ? 0.002 : 0.012);
    const gunBobY = Math.abs(Math.sin(this.walkBobTime * 0.5)) * (this.isADS ? 0.002 : 0.014);

    this.weaponGroup.position.x = THREE.MathUtils.lerp(this.weaponGroup.position.x, targetGunX + gunBobX, Math.min(1, dt * 16));
    this.weaponGroup.position.y = THREE.MathUtils.lerp(this.weaponGroup.position.y, targetGunY - gunBobY, Math.min(1, dt * 16));
    this.weaponGroup.position.z = THREE.MathUtils.lerp(this.weaponGroup.position.z, targetGunZ, Math.min(1, dt * 18));
    this.weaponGroup.rotation.x = this.isReloading ? -0.55 : this.recoilKick * 0.45;
    this.weaponGroup.rotation.z = this.isReloading ? 0.42 : 0;

    // Muzzle flash decay
    if (this.muzzleFlashTimer > 0) {
      this.muzzleFlashTimer -= dt;
      if (this.muzzleFlashTimer <= 0) {
        this.muzzleMesh.visible = false;
        this.muzzleLight.intensity = 0;
      }
    }

    // Carbine firing
    this.fireCooldown = Math.max(0, this.fireCooldown - dt);
    if (allowShooting && this.fireHeld && !this.isReloading && this.fireCooldown <= 0) {
      if (this.ammo <= 0) {
        this.startReload();
        return null;
      }
      this.ammo--;
      this.fireCooldown = 0.092;
      this.recoilKick = Math.min(0.16, this.recoilKick + (this.isADS ? 0.032 : 0.052));
      this.spreadVisual = Math.min(18, this.spreadVisual + (this.isADS ? 1.5 : 4.5));
      this.muzzleFlashTimer = 0.04;
      this.muzzleMesh.visible = true;
      this.muzzleMesh.rotation.z = Math.random() * Math.PI * 2;
      this.muzzleLight.intensity = 3.2;
      this.audio.playCarbineShot();

      if (this.ammo === 0) {
        this.startReload();
      }

      const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
      const spreadAngle = this.isADS ? 0.004 : 0.016;
      dir.x += (Math.random() - 0.5) * spreadAngle;
      dir.y += (Math.random() - 0.5) * spreadAngle;
      dir.z += (Math.random() - 0.5) * spreadAngle;
      dir.normalize();

      const muzzleWorldPos = new THREE.Vector3();
      this.muzzleTip.getWorldPosition(muzzleWorldPos);

      return {
        origin: this.camera.position.clone(),
        direction: dir,
        muzzleWorldPos,
      };
    }

    return null;
  }
}
