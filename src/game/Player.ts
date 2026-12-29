import * as THREE from 'three';
import type { AudioEngine } from './AudioEngine';
import type { EffectsManager } from './Effects';
import type { DockyardTextures } from './Textures';
import type { DockyardWorld } from './World';
import { Spring1D, type TraumaSample, expDecayFactor, stepGroundVelocity } from './feelMath';

export interface PlayerShotResult {
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  muzzleWorldPos: THREE.Vector3;
}

export interface PlayerDamageResult {
  dead: boolean;
  shieldBroken: boolean;
}

const RELOAD_DURATION = 1.25;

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
  public isSliding = false;
  public spreadVisual = 0;

  public readonly camera: THREE.PerspectiveCamera;
  public readonly weaponGroup = new THREE.Group();

  private readonly keys = new Set<string>();
  private fireHeld = false;
  private fireCooldown = 0;
  private grounded = true;
  private currentSurface: 'asphalt' | 'metal' = 'asphalt';
  private coyoteTimer = 0;
  private jumpBufferTimer = 0;

  // Tactical crouch-slide state
  private slideTimer = 0;
  private slideCooldown = 0;
  private slideDirX = 0;
  private slideDirZ = -1;
  private slideTiltSign = 1;
  private slideParticleTimer = 0;

  private currentEyeHeight = 1.72;
  private currentCameraRoll = 0;
  private timeSinceDamaged = 10;
  private walkBobTime = 0;
  private footstepAccum = 0.65;
  private reloadAudioStage = 0;

  // Crisp spring-damper feel channels
  private readonly landingSpring = new Spring1D(260, 22);
  private readonly recoilPitchSpring = new Spring1D(340, 24);
  private readonly recoilKickSpring = new Spring1D(380, 25);
  private readonly recoilRollSpring = new Spring1D(310, 22);
  private readonly fovPunchSpring = new Spring1D(260, 22);
  private lookSwayX = 0;
  private lookSwayY = 0;
  private shotParity = 1;

  private muzzleFlashTimer = 0;
  private muzzleSprite!: THREE.Sprite;
  private muzzleLight!: THREE.PointLight;
  private muzzleTip = new THREE.Object3D();
  private ejectionPort = new THREE.Object3D();
  private boltMesh!: THREE.Mesh;

  public lastDamageYawOffset = 0;
  public damageIndicatorTimer = 0;

  private readonly audio: AudioEngine;
  private readonly effects: EffectsManager;
  private readonly brassMat = new THREE.MeshStandardMaterial({
    color: 0xe8b848,
    metalness: 0.9,
    roughness: 0.24,
  });
  private readonly casingGeo = new THREE.CylinderGeometry(0.012, 0.012, 0.048, 6);

  constructor(
    camera: THREE.PerspectiveCamera,
    audio: AudioEngine,
    textures: DockyardTextures,
    effects: EffectsManager
  ) {
    this.camera = camera;
    this.audio = audio;
    this.effects = effects;

    const { muzzleSprite, muzzleLight, boltMesh } = this.buildCarbineViewmodel(textures);
    this.muzzleSprite = muzzleSprite;
    this.muzzleLight = muzzleLight;
    this.boltMesh = boltMesh;
    this.camera.add(this.weaponGroup);
  }

  private buildCarbineViewmodel(textures: DockyardTextures): {
    muzzleSprite: THREE.Sprite;
    muzzleLight: THREE.PointLight;
    boltMesh: THREE.Mesh;
  } {
    const gunmetal = new THREE.MeshStandardMaterial({
      color: 0x485466,
      metalness: 0.72,
      roughness: 0.3,
      envMapIntensity: 1.25,
    });
    const polymer = new THREE.MeshStandardMaterial({
      color: 0x262c36,
      metalness: 0.25,
      roughness: 0.65,
    });
    const accent = new THREE.MeshStandardMaterial({
      color: 0xe08222,
      metalness: 0.45,
      roughness: 0.38,
    });
    const chrome = new THREE.MeshStandardMaterial({
      color: 0xc2ccd8,
      metalness: 0.88,
      roughness: 0.22,
    });

    // Upper receiver & buffer tube stock
    const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.105, 0.42), gunmetal);
    receiver.position.set(0, 0, -0.04);
    this.weaponGroup.add(receiver);

    // Reciprocating metallic bolt carrier visible on right side
    const boltMesh = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.026, 0.11), chrome);
    boltMesh.position.set(0.042, 0.02, -0.02);
    this.weaponGroup.add(boltMesh);

    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.09, 0.22), polymer);
    stock.position.set(0, -0.018, 0.26);
    this.weaponGroup.add(stock);

    // Top Picatinny rail
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.014, 0.56), gunmetal);
    rail.position.set(0, 0.058, -0.18);
    this.weaponGroup.add(rail);

    // Handguard + angled foregrip
    const handguard = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.082, 0.3), polymer);
    handguard.position.set(0, -0.004, -0.37);
    this.weaponGroup.add(handguard);

    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.078, 0.055), polymer);
    grip.position.set(0, -0.068, -0.34);
    grip.rotation.x = 0.35;
    this.weaponGroup.add(grip);

    // Side tactical orange stripe
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.018, 0.15), accent);
    stripe.position.set(0, 0.015, -0.08);
    this.weaponGroup.add(stripe);

    // Barrel + muzzle brake
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.016, 0.24, 8), gunmetal);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.012, -0.59);
    this.weaponGroup.add(barrel);

    const brake = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.02, 0.065, 8), gunmetal);
    brake.rotation.x = Math.PI / 2;
    brake.position.set(0, 0.012, -0.69);
    this.weaponGroup.add(brake);

    // Magazine
    const mag = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.17, 0.085), polymer);
    mag.position.set(0, -0.12, -0.12);
    mag.rotation.x = 0.22;
    this.weaponGroup.add(mag);

    // Holographic sight housing + reflective tinted lens glass
    const sightBase = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.02, 0.09), gunmetal);
    sightBase.position.set(0, 0.066, -0.02);
    this.weaponGroup.add(sightBase);

    const frameMat = new THREE.MeshStandardMaterial({ color: 0x1b2028, metalness: 0.7, roughness: 0.32 });
    const leftPost = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.048, 0.05), frameMat);
    leftPost.position.set(-0.026, 0.094, -0.02);
    this.weaponGroup.add(leftPost);

    const rightPost = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.048, 0.05), frameMat);
    rightPost.position.set(0.026, 0.094, -0.02);
    this.weaponGroup.add(rightPost);

    const topBar = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.008, 0.05), frameMat);
    topBar.position.set(0, 0.118, -0.02);
    this.weaponGroup.add(topBar);

    const lensGlass = new THREE.Mesh(
      new THREE.PlaneGeometry(0.046, 0.04),
      new THREE.MeshBasicMaterial({
        color: 0x6ec0ff,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    lensGlass.position.set(0, 0.094, -0.02);
    this.weaponGroup.add(lensGlass);

    const holoDot = new THREE.Mesh(
      new THREE.SphereGeometry(0.0034, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0xff3b2f })
    );
    holoDot.position.set(0, 0.094, -0.02);
    this.weaponGroup.add(holoDot);

    this.muzzleTip.position.set(0, 0.012, -0.74);
    this.weaponGroup.add(this.muzzleTip);

    this.ejectionPort.position.set(0.06, 0.025, -0.02);
    this.weaponGroup.add(this.ejectionPort);

    const muzzleSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: textures.sprites.flare,
        color: 0xffd278,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    muzzleSprite.position.copy(this.muzzleTip.position);
    muzzleSprite.scale.setScalar(0.34);
    muzzleSprite.visible = false;
    this.weaponGroup.add(muzzleSprite);

    const muzzleLight = new THREE.PointLight(0xffb44c, 0, 10);
    muzzleLight.position.copy(this.muzzleTip.position);
    this.weaponGroup.add(muzzleLight);

    this.weaponGroup.position.set(0.24, -0.22, -0.42);
    return { muzzleSprite, muzzleLight, boltMesh };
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
    this.reloadAudioStage = 0;
    this.isADS = false;
    this.isCrouching = false;
    this.isSliding = false;
    this.slideTimer = 0;
    this.slideCooldown = 0;
    this.currentEyeHeight = 1.72;
    this.currentCameraRoll = 0;
    this.grounded = true;
    this.currentSurface = 'asphalt';
    this.coyoteTimer = 0.11;
    this.jumpBufferTimer = 0;
    this.fireHeld = false;
    this.fireCooldown = 0;
    this.timeSinceDamaged = 10;
    this.footstepAccum = 0.65;
    this.damageIndicatorTimer = 0;
    this.lookSwayX = 0;
    this.lookSwayY = 0;
    this.landingSpring.reset();
    this.recoilPitchSpring.reset();
    this.recoilKickSpring.reset();
    this.recoilRollSpring.reset();
    this.fovPunchSpring.reset();
    this.keys.clear();
  }

  public setKey(code: string, down: boolean): void {
    const wasDown = this.keys.has(code);
    if (down) {
      this.keys.add(code);
      if (!wasDown) {
        if (code === 'KeyR') {
          this.startReload();
        } else if (code === 'Space') {
          this.jumpBufferTimer = 0.12;
        } else if (code === 'KeyC' || code === 'ControlLeft') {
          this.tryStartSlide();
        }
      }
    } else {
      this.keys.delete(code);
    }
  }

  private tryStartSlide(): void {
    if (!this.grounded || this.isSliding || this.slideCooldown > 0) return;
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    if (horizSpeed < 9.2) return;

    this.isSliding = true;
    this.slideTimer = 0.58;
    this.slideCooldown = 0.68;
    this.slideDirX = this.velocity.x / horizSpeed;
    this.slideDirZ = this.velocity.z / horizSpeed;

    // Roll slightly toward strafe direction or right by default
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);
    const lateral = this.slideDirX * rightX + this.slideDirZ * rightZ;
    this.slideTiltSign = lateral < -0.15 ? -1 : 1;

    this.velocity.x = this.slideDirX * 15.8;
    this.velocity.z = this.slideDirZ * 15.8;
    this.landingSpring.impulse(-1.4);
    this.fovPunchSpring.impulse(38);
    this.audio.playSlideStart();
  }

  public clearInputs(): void {
    this.keys.clear();
    this.fireHeld = false;
    this.isADS = false;
    this.isSliding = false;
    this.slideTimer = 0;
    this.jumpBufferTimer = 0;
  }

  public setMouseButton(button: number, down: boolean): void {
    if (button === 0) this.fireHeld = down;
    if (button === 2) {
      if (down !== this.isADS) {
        this.isADS = down;
        this.audio.playAdsToggle(down);
      }
    }
  }

  public applyLookDelta(dx: number, dy: number): void {
    const sens = this.isADS ? 0.00125 : 0.0021;
    this.yaw -= dx * sens;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * sens, -1.45, 1.48);

    // Subtle procedural weapon sway on mouse turn
    const swayMult = this.isADS ? 0.00018 : 0.00075;
    this.lookSwayX = THREE.MathUtils.clamp(this.lookSwayX - dx * swayMult, -0.055, 0.055);
    this.lookSwayY = THREE.MathUtils.clamp(this.lookSwayY + dy * swayMult, -0.04, 0.04);
  }

  public startReload(): void {
    if (this.isReloading || this.ammo >= this.magSize) return;
    this.isReloading = true;
    this.reloadTimer = RELOAD_DURATION;
    this.reloadAudioStage = 1;
    this.audio.playReloadStage('magOut');
    this.recoilRollSpring.impulse(2.8);
  }

  public setWeaponVisible(visible: boolean): void {
    this.weaponGroup.visible = visible;
  }

  public takeDamage(amount: number, sourcePos?: THREE.Vector3): PlayerDamageResult {
    if (amount <= 0) return { dead: false, shieldBroken: false };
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

    return { dead: this.health <= 0, shieldBroken };
  }

  public getEyePosition(out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(this.position.x, this.position.y + this.currentEyeHeight, this.position.z);
  }

  public updateFootMovement(
    dt: number,
    world: DockyardWorld,
    allowShooting: boolean,
    trauma: TraumaSample,
    onTrauma?: (amount: number) => void
  ): PlayerShotResult | null {
    // Shield regen
    this.timeSinceDamaged += dt;
    if (this.timeSinceDamaged > 4.0 && this.shield < this.maxShield) {
      this.shield = Math.min(this.maxShield, this.shield + 18 * dt);
    }
    if (this.damageIndicatorTimer > 0) {
      this.damageIndicatorTimer = Math.max(0, this.damageIndicatorTimer - dt);
    }
    if (this.slideCooldown > 0) {
      this.slideCooldown = Math.max(0, this.slideCooldown - dt);
    }
    if (this.jumpBufferTimer > 0) {
      this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
    }

    const crouchHeld = this.keys.has('KeyC') || this.keys.has('ControlLeft');
    if (this.isSliding) {
      this.slideTimer -= dt;
      if (this.slideTimer <= 0 || !crouchHeld) {
        this.isSliding = false;
        this.slideTimer = 0;
      }
    }

    this.isCrouching = crouchHeld || this.isSliding;
    const sprinting =
      (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) &&
      !this.isADS &&
      !this.isCrouching;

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

    if (this.isSliding && this.grounded) {
      // Tactical slide decays smoothly from burst speed toward crouch speed with light steering
      const slideFrac = Math.max(0, this.slideTimer / 0.58);
      const slideSpeed = 5.4 + slideFrac * 10.4;
      const steerX = this.slideDirX + wishX * 0.22;
      const steerZ = this.slideDirZ + wishZ * 0.22;
      const steerLen = Math.hypot(steerX, steerZ) || 1;
      this.velocity.x = (steerX / steerLen) * slideSpeed;
      this.velocity.z = (steerZ / steerLen) * slideSpeed;

      // Ground scrape sparks/dust while sliding
      this.slideParticleTimer -= dt;
      if (this.slideParticleTimer <= 0) {
        this.slideParticleTimer = 0.055;
        const footPos = new THREE.Vector3(this.position.x, this.position.y + 0.12, this.position.z);
        this.effects.spawnSparks(footPos, 3, this.currentSurface === 'metal' ? 0xffd268 : 0xb8a088, 6);
        this.effects.spawnSmoke(footPos, 0x5c5856, 0.55, 0.65, 0.35, false);
      }
    } else {
      const targetSpeed = this.isCrouching ? 4.9 : this.isADS ? 5.8 : sprinting ? 12.6 : 8.6;
      const nextHoriz = stepGroundVelocity({
        vx: this.velocity.x,
        vz: this.velocity.z,
        wishX,
        wishZ,
        targetSpeed,
        grounded: this.grounded,
        dt,
      });
      this.velocity.x = nextHoriz.vx;
      this.velocity.z = nextHoriz.vz;
    }

    // Coyote time & jump buffer (including clean slide-hop!)
    if (this.grounded) {
      this.coyoteTimer = 0.11;
    } else {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }

    if (this.jumpBufferTimer > 0 && this.coyoteTimer > 0) {
      this.velocity.y = this.isSliding ? 9.1 : 8.65;
      if (this.isSliding) {
        // Slide-hop momentum pop!
        this.isSliding = false;
        this.slideTimer = 0;
        this.velocity.x *= 1.08;
        this.velocity.z *= 1.08;
      }
      this.grounded = false;
      this.coyoteTimer = 0;
      this.jumpBufferTimer = 0;
      this.landingSpring.impulse(0.95);
      this.audio.playJump();
    }

    // Asymmetric gravity: crisp weighty descent
    const gravity = this.velocity.y > 0 ? 22.5 : 29.5;
    this.velocity.y -= gravity * dt;

    const preLandVy = this.velocity.y;
    const wasGrounded = this.grounded;

    this.position.addScaledVector(this.velocity, dt);
    const res = world.resolvePlayerMovement(
      this.position,
      this.velocity,
      0.55,
      this.isSliding ? 1.08 : this.isCrouching ? 1.35 : 1.9
    );
    this.grounded = res.grounded;
    this.currentSurface = res.surface;

    // Landing impact thud, camera spring dip & trauma
    if (!wasGrounded && this.grounded && preLandVy < -2.4) {
      const impact = Math.abs(preLandVy);
      this.landingSpring.impulse(-Math.min(2.8, impact * 0.24));
      this.audio.playLand(impact, this.currentSurface);
      if (impact > 7.5 && onTrauma) {
        onTrauma(Math.min(0.26, (impact - 7.0) * 0.028));
      }
    }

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

    // 3-Phase Tactile Reload progression
    if (this.isReloading) {
      this.reloadTimer -= dt;
      const p = 1 - Math.max(0, this.reloadTimer) / RELOAD_DURATION;
      if (this.reloadAudioStage < 2 && p >= 0.42) {
        this.reloadAudioStage = 2;
        this.audio.playReloadStage('magIn');
        this.recoilKickSpring.impulse(-1.4);
      } else if (this.reloadAudioStage < 3 && p >= 0.78) {
        this.reloadAudioStage = 3;
        this.audio.playReloadStage('boltRack');
        this.recoilRollSpring.impulse(-3.2);
      }
      if (this.reloadTimer <= 0) {
        this.isReloading = false;
        this.reloadAudioStage = 0;
        this.ammo = this.magSize;
      }
    }

    // Step feel springs
    const landDip = this.landingSpring.step(dt);
    const recoilPitch = this.recoilPitchSpring.step(dt);
    const recoilKick = this.recoilKickSpring.step(dt);
    const recoilRoll = this.recoilRollSpring.step(dt);
    const fovPunch = this.fovPunchSpring.step(dt);

    const swayDecay = expDecayFactor(14, dt);
    this.lookSwayX += (0 - this.lookSwayX) * swayDecay;
    this.lookSwayY += (0 - this.lookSwayY) * swayDecay;

    // Smooth eye height (standing / crouch / low slide)
    const targetEyeH = this.isSliding ? 0.94 : this.isCrouching ? 1.15 : 1.72;
    this.currentEyeHeight += (targetEyeH - this.currentEyeHeight) * expDecayFactor(18, dt);

    // Camera FOV (ADS / Sprint / Slide + crisp shot punch)
    const targetFov = this.isADS
      ? 44
      : this.isSliding
        ? 82
        : sprinting && wishLen > 0.1
          ? 79.5
          : 74;
    this.camera.fov += (targetFov - this.camera.fov) * expDecayFactor(16, dt);
    const effectiveFov = THREE.MathUtils.clamp(this.camera.fov + fovPunch, 38, 92);
    this.camera.fov = effectiveFov;
    this.camera.updateProjectionMatrix();

    // Footstep rhythm & walk bob
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    if (this.grounded && !this.isSliding && horizSpeed > 1.2) {
      const bobRate = sprinting ? 14.2 : this.isCrouching ? 7.6 : 10.2;
      this.walkBobTime += dt * bobRate;
      const stepFreq = sprinting ? 2.65 : this.isCrouching ? 1.45 : 1.95;
      this.footstepAccum += dt * stepFreq;
      if (this.footstepAccum >= 1.0) {
        this.footstepAccum -= 1.0;
        this.audio.playFootstep(this.currentSurface, sprinting);
      }
    } else if (this.grounded) {
      this.footstepAccum = 0.65;
    }

    const bobAmp = this.isSliding ? 0 : this.isADS ? 0.007 : sprinting ? 0.056 : 0.038;
    const bobY = this.grounded && horizSpeed > 0.8 ? Math.sin(this.walkBobTime) * bobAmp : 0;

    // Strafe & slide camera banking
    const targetRoll = this.isSliding
      ? 0.075 * this.slideTiltSign
      : -moveRight * (this.isADS ? 0.005 : 0.028);
    this.currentCameraRoll += (targetRoll - this.currentCameraRoll) * expDecayFactor(14, dt);

    const eye = this.getEyePosition();
    this.camera.position.set(
      eye.x + trauma.posX,
      eye.y + bobY + landDip * 0.14 + trauma.posY,
      eye.z + trauma.posZ
    );
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.y = this.yaw + trauma.rotYaw;
    this.camera.rotation.x = THREE.MathUtils.clamp(
      this.pitch + recoilPitch * 0.48 + trauma.rotPitch,
      -1.5,
      1.5
    );
    this.camera.rotation.z = this.currentCameraRoll + recoilRoll * 0.06 + trauma.rotRoll;

    // Weapon viewmodel animation (ADS, recoil kick, 3-phase reload, sway, landing dip)
    this.spreadVisual +=
      ((this.isADS ? 0 : horizSpeed * 0.58) - this.spreadVisual) * expDecayFactor(12, dt);

    let targetGunX = this.isADS ? 0.0 : 0.24;
    let targetGunY = this.isADS ? -0.092 : -0.22;
    let targetGunZ = (this.isADS ? -0.28 : -0.42) + Math.max(-0.02, recoilKick * 0.095);
    let targetRotX = recoilPitch * 0.55 + landDip * 0.09;
    let targetRotZ = recoilRoll * 0.18 + (this.isSliding ? 0.34 * this.slideTiltSign : -moveRight * 0.045);

    if (this.isReloading) {
      const p = 1 - Math.max(0, this.reloadTimer) / RELOAD_DURATION;
      if (p < 0.38) {
        // Phase 1: Tilt & eject mag
        targetGunY = -0.34;
        targetRotX = -0.48;
        targetRotZ = 0.52;
      } else if (p < 0.76) {
        // Phase 2: Slam fresh mag up into receiver
        const slam = Math.sin(((p - 0.38) / 0.38) * Math.PI);
        targetGunY = -0.28 + slam * 0.09;
        targetRotX = -0.28 + slam * 0.22;
        targetRotZ = 0.38;
      } else {
        // Phase 3: Rack bolt & snap back onto target
        const rack = Math.sin(((p - 0.76) / 0.24) * Math.PI);
        targetGunX = this.isADS ? 0.02 : 0.21;
        targetGunY = this.isADS ? -0.11 : -0.2;
        targetGunZ += rack * 0.045;
        targetRotX = rack * 0.18;
        targetRotZ = 0.18 * rack;
      }
    }

    const gunBobX = Math.cos(this.walkBobTime * 0.5) * (this.isADS ? 0.002 : 0.013);
    const gunBobY = Math.abs(Math.sin(this.walkBobTime * 0.5)) * (this.isADS ? 0.002 : 0.015);
    const gunLerp = expDecayFactor(20, dt);

    this.weaponGroup.position.x +=
      (targetGunX + gunBobX + this.lookSwayX - this.weaponGroup.position.x) * gunLerp;
    this.weaponGroup.position.y +=
      (targetGunY - gunBobY + landDip * 0.045 + this.lookSwayY - this.weaponGroup.position.y) * gunLerp;
    this.weaponGroup.position.z += (targetGunZ - this.weaponGroup.position.z) * expDecayFactor(26, dt);
    this.weaponGroup.rotation.x += (targetRotX - this.weaponGroup.rotation.x) * gunLerp;
    this.weaponGroup.rotation.z += (targetRotZ - this.weaponGroup.rotation.z) * gunLerp;

    // Reciprocating bolt carrier animation
    const boltCycle = Math.max(0, recoilKick) * 0.12;
    this.boltMesh.position.z = -0.02 + Math.min(0.08, boltCycle);

    // Muzzle flash decay
    if (this.muzzleFlashTimer > 0) {
      this.muzzleFlashTimer -= dt;
      if (this.muzzleFlashTimer <= 0) {
        this.muzzleSprite.visible = false;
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
      this.shotParity *= -1;

      // Crisp spring recoil kick + alternating micro-roll + FOV punch
      this.recoilPitchSpring.impulse(this.isADS ? 0.72 : 1.18);
      this.recoilKickSpring.impulse(this.isADS ? 4.4 : 6.2);
      this.recoilRollSpring.impulse(this.shotParity * (this.isADS ? 0.85 : 1.65));
      this.fovPunchSpring.impulse(this.isADS ? -9 : -15);
      this.spreadVisual = Math.min(18, this.spreadVisual + (this.isADS ? 1.4 : 4.2));
      if (onTrauma) onTrauma(this.isADS ? 0.045 : 0.075);

      this.muzzleFlashTimer = 0.042;
      this.muzzleSprite.visible = true;
      this.muzzleSprite.scale.setScalar(0.26 + Math.random() * 0.18);
      this.muzzleSprite.material.rotation = Math.random() * Math.PI * 2;
      this.muzzleLight.intensity = 4.8;
      this.audio.playCarbineShot(this.ammo);

      // Eject spinning brass shell casing
      const ejectWorld = new THREE.Vector3();
      this.ejectionPort.getWorldPosition(ejectWorld);
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
      const casing = new THREE.Mesh(this.casingGeo, this.brassMat);
      casing.position.copy(ejectWorld);
      this.effects.addFallingDebris(
        casing,
        right
          .multiplyScalar(2.9 + Math.random() * 1.4)
          .add(new THREE.Vector3(0, 1.9 + Math.random() * 0.8, 0)),
        new THREE.Vector3(14, 18, 9),
        1.1,
        { restitution: 0.45 }
      );

      if (this.ammo === 0) {
        this.startReload();
      }

      const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
      const spreadAngle = this.isADS ? 0.0035 : 0.015;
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
