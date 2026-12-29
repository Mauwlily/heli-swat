import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { AudioEngine } from './AudioEngine';
import { EffectsManager } from './Effects';
import { GameHUD } from './HUD';
import { HelicopterBoss } from './Helicopter';
import { LauncherManager } from './Launcher';
import { PlayerController } from './Player';
import { createDockyardTextures } from './Textures';
import { TowerCrane } from './TowerCrane';
import { DockyardWorld } from './World';
import { BossProgression } from './swatMath';
import type { GamePhase, RunStats, WaypointItem } from './types';

export class IronRotorGame {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly composer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private envRT: THREE.WebGLRenderTarget | null = null;

  private readonly audio = new AudioEngine();
  private readonly effects: EffectsManager;
  private readonly world: DockyardWorld;
  private readonly player: PlayerController;
  private readonly heli: HelicopterBoss;
  private readonly launchers: LauncherManager;
  private readonly crane: TowerCrane;
  private readonly hud = new GameHUD();
  private readonly progression = new BossProgression(4, 100);

  private phase: GamePhase = 'TITLE';
  private isPaused = false;
  private elapsedTime = 0;
  private hitstopTimer = 0;
  private screenShake = 0;
  private crashPostTimer = 0;
  private craneKeys = { left: false, right: false };

  private stats: RunStats = {
    elapsedSeconds: 0,
    shotsFired: 0,
    fuseHits: 0,
    fusesPopped: 0,
    peakSwatKmh: 0,
  };

  private lastFrameMs = 0;
  private rafId = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(74, window.innerWidth / window.innerHeight, 0.1, 520);
    this.scene.add(this.camera);

    const textures = createDockyardTextures();
    this.effects = new EffectsManager(this.scene, textures.sprites);
    this.world = new DockyardWorld(this.scene, textures);
    this.bakeSunsetEnvironment();

    this.player = new PlayerController(this.camera, this.audio, textures, this.effects);
    this.heli = new HelicopterBoss(this.scene, textures, this.effects, this.audio);
    this.launchers = new LauncherManager(
      this.scene,
      this.world.launcherSites,
      textures,
      this.effects,
      this.audio
    );
    this.crane = new TowerCrane(this.scene, textures, this.audio, this.effects);

    // Post-processing pipeline: Render -> Selective UnrealBloom -> ACES Output
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      0.46,
      0.38,
      0.94
    );
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    this.bindEvents();
    this.hud.showScreen('TITLE');
    this.lastFrameMs = performance.now();
    this.loop(this.lastFrameMs);
  }

  private bakeSunsetEnvironment(): void {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();
    const envScene = new THREE.Scene();
    const skyClone = new THREE.Mesh(
      new THREE.SphereGeometry(50, 24, 16),
      this.world.skyMaterial.clone()
    );
    envScene.add(skyClone);
    this.envRT = pmrem.fromScene(envScene, 0.03);
    this.scene.environment = this.envRT.texture;
    skyClone.geometry.dispose();
    (skyClone.material as THREE.Material).dispose();
    pmrem.dispose();
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
      this.composer.setSize(w, h);
      this.bloomPass.resolution.set(w, h);
    });

    window.addEventListener('contextmenu', (e) => e.preventDefault());

    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === this.canvas;
      if (!locked && this.isActiveGameplayPhase() && !this.isPaused) {
        this.isPaused = true;
        this.player.clearInputs();
        this.craneKeys.left = false;
        this.craneKeys.right = false;
        this.crane.setSlewKeyInput(0);
        this.hud.showScreen('PAUSED');
      }
    });

    document.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement !== this.canvas || this.isPaused) return;
      if (this.phase === 'MOUNTED_LAUNCHER') {
        this.launchers.applyLookDelta(e.movementX, e.movementY);
      } else if (this.phase === 'CRANE_SWAT') {
        this.crane.applyMouseSlew(e.movementX);
      } else if (this.isFootPhase()) {
        this.player.applyLookDelta(e.movementX, e.movementY);
      }
    });

    window.addEventListener('mousedown', (e) => {
      if (this.phase === 'CRASH_CINEMATIC' && this.heli.hasCrashed && !this.isPaused) {
        this.finishVictory();
        return;
      }
      if (document.pointerLockElement !== this.canvas || this.isPaused) return;
      if (this.phase === 'MOUNTED_LAUNCHER' && e.button === 0) {
        if (this.launchers.tryFire(this.camera)) {
          this.screenShake = Math.max(this.screenShake, 0.35);
        }
      } else if (this.phase === 'CRANE_SWAT') {
        if (e.button === 0) {
          this.crane.setChargeHeld(true, this.heli.position);
        } else if (e.button === 2) {
          this.crane.triggerReverseWhip(this.heli.position);
        }
      } else if (this.isFootPhase()) {
        this.player.setMouseButton(e.button, true);
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (this.phase === 'CRANE_SWAT' && e.button === 0) {
        this.crane.setChargeHeld(false, this.heli.position);
      }
      this.player.setMouseButton(e.button, false);
    });

    window.addEventListener('keydown', (e) => {
      if (this.isPaused || !this.isActiveGameplayPhase()) return;

      if (this.phase === 'CRASH_CINEMATIC' && this.heli.hasCrashed && e.code === 'Space') {
        this.finishVictory();
        return;
      }

      if (e.code === 'KeyE') {
        this.handleInteract();
        return;
      }

      if (this.phase === 'CRANE_SWAT') {
        if (e.code === 'KeyA' || e.code === 'ArrowLeft') this.craneKeys.left = true;
        if (e.code === 'KeyD' || e.code === 'ArrowRight') this.craneKeys.right = true;
        this.syncCraneSlewKeys();
        return;
      }

      this.player.setKey(e.code, true);
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'KeyA' || e.code === 'ArrowLeft') this.craneKeys.left = false;
      if (e.code === 'KeyD' || e.code === 'ArrowRight') this.craneKeys.right = false;
      this.syncCraneSlewKeys();
      this.player.setKey(e.code, false);
    });

    // UI Buttons
    document.getElementById('btn-start')?.addEventListener('click', () => this.startNewGame());
    document.getElementById('btn-play-again')?.addEventListener('click', () => this.startNewGame());
    document.getElementById('btn-retry')?.addEventListener('click', () => this.startNewGame());
    document.getElementById('btn-restart-pause')?.addEventListener('click', () => this.startNewGame());
    document.getElementById('btn-resume')?.addEventListener('click', () => this.resumeGame());
  }

  private syncCraneSlewKeys(): void {
    const dir = (this.craneKeys.left ? 1 : 0) - (this.craneKeys.right ? 1 : 0);
    this.crane.setSlewKeyInput(dir);
  }

  private isFootPhase(): boolean {
    return this.phase === 'COMBAT_SEEK' || this.phase === 'FUSE_EXPOSED' || this.phase === 'HELI_WONKY';
  }

  private isActiveGameplayPhase(): boolean {
    return (
      this.phase === 'COMBAT_SEEK' ||
      this.phase === 'MOUNTED_LAUNCHER' ||
      this.phase === 'FUSE_EXPOSED' ||
      this.phase === 'HELI_WONKY' ||
      this.phase === 'CRANE_SWAT' ||
      this.phase === 'CRASH_CINEMATIC'
    );
  }

  public startNewGame(): void {
    this.audio.unlock();
    this.isPaused = false;
    this.hitstopTimer = 0;
    this.screenShake = 0;
    this.crashPostTimer = 0;
    this.craneKeys.left = false;
    this.craneKeys.right = false;

    this.stats = {
      elapsedSeconds: 0,
      shotsFired: 0,
      fuseHits: 0,
      fusesPopped: 0,
      peakSwatKmh: 0,
    };

    this.progression.reset();
    this.effects.clear();
    this.world.resetMedkits();
    this.player.reset();
    this.heli.reset();
    this.launchers.reset();
    this.crane.reset();

    this.phase = 'COMBAT_SEEK';
    this.player.setWeaponVisible(true);
    this.hud.showAlert(null);
    this.hud.setSkipHintVisible(false);
    this.hud.showScreen('PLAYING');
    this.requestPointerLockSafe();
  }

  private resumeGame(): void {
    this.audio.unlock();
    this.isPaused = false;
    this.hud.showScreen('PLAYING');
    this.requestPointerLockSafe();
  }

  private requestPointerLockSafe(): void {
    try {
      const promise = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      if (promise && typeof promise.catch === 'function') {
        promise.catch(() => {
          // Pointer lock can fail in headless/automated browsers; gameplay remains visible.
        });
      }
    } catch {
      // Ignore pointer lock rejection
    }
  }

  private exitPointerLockSafe(): void {
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
  }

  private finishVictory(): void {
    if (this.phase === 'VICTORY') return;
    this.phase = 'VICTORY';
    this.exitPointerLockSafe();
    this.audio.updateRotor(100, false, false, this.elapsedTime);
    this.hud.setSkipHintVisible(false);
    this.hud.showScreen('VICTORY', this.stats);
  }

  private handleInteract(): void {
    if (this.phase === 'MOUNTED_LAUNCHER') {
      this.launchers.dismount();
      this.phase = 'COMBAT_SEEK';
      this.player.setWeaponVisible(true);
      return;
    }

    if (this.phase === 'CRANE_SWAT') {
      // Allow stepping back onto top deck if desired
      this.crane.exitCab();
      this.player.position.copy(this.world.craneTopDeckPos);
      this.phase = 'HELI_WONKY';
      this.player.setWeaponVisible(true);
      return;
    }

    if (this.phase === 'COMBAT_SEEK') {
      const launcher = this.launchers.findInteractable(this.player.position);
      if (launcher) {
        this.launchers.mount(launcher, this.heli.position);
        this.player.clearInputs();
        this.player.setWeaponVisible(false);
        this.phase = 'MOUNTED_LAUNCHER';
        return;
      }
    }

    if (this.phase === 'HELI_WONKY') {
      // Express hydraulic hoist at bottom of stairs
      if (this.player.position.distanceTo(this.world.craneBaseHoistPos) < 4.5) {
        this.player.position.copy(this.world.craneTopDeckPos);
        this.player.velocity.set(0, 0, 0);
        this.hud.showAlert('HOISTED TO CRANE DECK — ENTER CAB [E]!', true, 2.5);
        return;
      }

      // Enter Tower Crane Cab from top deck
      if (
        this.player.position.y > 14.5 &&
        this.player.position.distanceTo(this.world.craneCabInteractPos) < 7.2
      ) {
        this.player.clearInputs();
        this.player.setWeaponVisible(false);
        this.crane.enterCab(this.heli.position);
        this.phase = 'CRANE_SWAT';
        this.hud.showAlert('HOLD [LMB] TO CHARGE — RELEASE TO SWAT!', true, 3.2);
      }
    }
  }

  private getCurrentInteractPrompt(): string | null {
    if (this.phase === 'COMBAT_SEEK') {
      const launcher = this.launchers.findInteractable(this.player.position);
      if (launcher) return `MOUNT ${launcher.name}`;
    } else if (this.phase === 'FUSE_EXPOSED') {
      const launcher = this.launchers.findInteractable(this.player.position);
      if (launcher) return 'POP EXPOSED RED FUSE FIRST!';
    } else if (this.phase === 'HELI_WONKY') {
      if (this.player.position.distanceTo(this.world.craneBaseHoistPos) < 4.5) {
        return 'RIDE EXPRESS HOIST TO CRANE CAB (OR CLIMB STAIRS)';
      }
      if (
        this.player.position.y > 14.5 &&
        this.player.position.distanceTo(this.world.craneCabInteractPos) < 7.2
      ) {
        return 'ENTER TOWER CRANE CAB';
      }
    }
    return null;
  }

  private handlePlayerShot(origin: THREE.Vector3, dir: THREE.Vector3, muzzlePos: THREE.Vector3): void {
    this.stats.shotsFired++;

    const ray = new THREE.Raycaster(origin, dir, 0.1, 240);

    // 1. Check world cover distance first
    const worldHits = ray.intersectObjects(this.world.raycastMeshes, false);
    let maxDist = worldHits.length > 0 ? worldHits[0].distance : 240;
    let tracerEnd = worldHits.length > 0 ? worldHits[0].point.clone() : origin.clone().addScaledVector(dir, 140);

    // 2. Check exposed red fuse hitboxes!
    if (this.progression.hasExposedFuse()) {
      const fuseHits = ray.intersectObjects(this.heli.fuseHitboxes, false);
      for (const hit of fuseHits) {
        if (hit.distance >= maxDist) break;
        const fuseIndex = hit.object.userData.fuseIndex as number;
        if (this.progression.fuseStates[fuseIndex] === 'EXPOSED') {
          tracerEnd = hit.point.clone();
          this.effects.spawnTracer(muzzlePos, tracerEnd, 0xff8a65, 0.06);
          this.effects.spawnSparks(hit.point, 12, 0xff4633, 13);
          this.stats.fuseHits++;

          const res = this.progression.damageFuse(fuseIndex, 20);
          const progress = 1 - res.remainingHp / this.progression.maxFuseHp;
          this.audio.playFuseHit(progress);
          this.hud.triggerHitmarker(true, res.popped ? 'FUSE POPPED!' : 'RED FUSE');

          if (res.popped) {
            this.stats.fusesPopped = this.progression.poppedCount;
            this.heli.markFusePopped(fuseIndex, res.allPopped);
            this.hitstopTimer = res.allPopped ? 0.09 : 0.045;
            this.screenShake = Math.max(this.screenShake, res.allPopped ? 0.75 : 0.35);
            this.hud.triggerImpactFlash(res.allPopped ? 0.65 : 0.3);

            if (res.allPopped) {
              this.phase = 'HELI_WONKY';
              this.hud.showAlert('ALL 4 FUSES POPPED — HELI WONKY! CLIMB THE TOWER CRANE!', true, 5.5);
            } else {
              this.phase = 'COMBAT_SEEK';
              this.hud.showAlert(`FUSE ${fuseIndex + 1} POPPED! MOVE TO NEXT ROCKET LAUNCHER!`, true, 3.0);
            }
          }
          return;
        }
      }
    }

    // 3. Check armored helicopter hull (ultra-durable ricochet!)
    const hullHits = ray.intersectObjects(this.heli.hullMeshes, false);
    if (hullHits.length > 0 && hullHits[0].distance < maxDist) {
      tracerEnd = hullHits[0].point.clone();
      this.effects.spawnTracer(muzzlePos, tracerEnd, 0xffe08a, 0.06);
      this.effects.spawnSparks(tracerEnd, 6, 0xcfd9e8, 10);
      this.audio.playArmorRicochet();
      this.hud.triggerHitmarker(false, 'ARMOR');
      return;
    }

    // 4. World hit or sky miss
    this.effects.spawnTracer(muzzlePos, tracerEnd, 0xffe08a, 0.055);
    if (worldHits.length > 0) {
      this.effects.spawnSparks(tracerEnd, 5, 0xffd07a, 8);
    }
  }

  private buildWaypoints(): WaypointItem[] {
    const list: WaypointItem[] = [];
    const camPos = this.camera.position;

    if (this.phase === 'COMBAT_SEEK') {
      for (const u of this.launchers.units) {
        if (u.used) continue;
        const pos = u.position.clone().add(new THREE.Vector3(0, 3.2, 0));
        list.push({
          id: u.id,
          worldPos: pos,
          label: 'ROCKET LAUNCHER',
          kind: 'launcher',
          distance: camPos.distanceTo(pos),
        });
      }
    } else if (this.phase === 'FUSE_EXPOSED' && this.progression.activeExposedIndex !== -1) {
      const fPos = this.heli.getFuseWorldPosition(this.progression.activeExposedIndex);
      list.push({
        id: 'exposed-fuse',
        worldPos: fPos,
        label: 'SHOOT RED FUSE',
        kind: 'fuse',
        distance: camPos.distanceTo(fPos),
      });
    } else if (this.phase === 'HELI_WONKY') {
      const targetPos =
        this.player.position.y < 14
          ? this.world.craneBaseHoistPos.clone().add(new THREE.Vector3(0, 2.2, 0))
          : this.world.craneCabInteractPos.clone().add(new THREE.Vector3(0, 1.0, 0));
      list.push({
        id: 'tower-crane',
        worldPos: targetPos,
        label: this.player.position.y < 14 ? 'CLIMB TOWER CRANE' : 'ENTER CRANE CAB [E]',
        kind: 'crane',
        distance: camPos.distanceTo(targetPos),
      });
    }

    return list;
  }

  private loop = (nowMs: number): void => {
    this.rafId = requestAnimationFrame(this.loop);

    const rawDt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;

    if (!this.isPaused) {
      // Hitstop time-dilation for massive visceral impact!
      let timeScale = 1.0;
      if (this.hitstopTimer > 0) {
        this.hitstopTimer -= rawDt;
        timeScale = 0.04;
      }
      const dt = rawDt * timeScale;
      this.elapsedTime += dt;

      if (this.isActiveGameplayPhase() && this.phase !== 'CRASH_CINEMATIC') {
        this.stats.elapsedSeconds += rawDt;
      }

      // Compute camera shake vector
      this.screenShake = Math.max(0, this.screenShake - rawDt * 2.1);
      const shakeMag = this.screenShake * this.screenShake * 0.65;
      const shakeOffset = new THREE.Vector3(
        (Math.random() - 0.5) * shakeMag,
        (Math.random() - 0.5) * shakeMag,
        (Math.random() - 0.5) * shakeMag
      );

      this.world.update(dt, this.elapsedTime);
      this.world.setCraneStairsHighlighted(this.phase === 'HELI_WONKY', this.elapsedTime);

      if (this.phase === 'TITLE') {
        // Sweeping hero orbit framing sunset harbor water, distant cranes, gunship & crane boom
        const angle = this.elapsedTime * 0.13 + 0.55;
        this.camera.position.set(Math.cos(angle) * 62, 18.5 + Math.sin(this.elapsedTime * 0.25) * 2.5, Math.sin(angle) * 62);
        this.camera.lookAt(0, 14, -8);
        this.player.setWeaponVisible(false);
        this.heli.update(
          dt,
          this.elapsedTime,
          this.progression.fuseStates,
          false,
          this.player.position,
          this.player.getEyePosition(),
          this.world,
          false,
          () => {},
          () => {},
          () => {}
        );
        this.crane.update(dt, this.elapsedTime, this.camera, this.heli.position, false, false, shakeOffset);
        this.audio.updateRotor(120, false, false, this.elapsedTime);
      } else if (this.isActiveGameplayPhase()) {
        // 1. Update Player on foot
        if (this.isFootPhase()) {
          const shot = this.player.updateFootMovement(dt, this.world, true, shakeOffset);
          if (shot) {
            this.handlePlayerShot(shot.origin, shot.direction, shot.muzzleWorldPos);
          }
        }

        // 2. Update Mounted Rocket Launchers
        this.launchers.update(
          dt,
          this.elapsedTime,
          this.camera,
          this.heli.position,
          this.phase === 'COMBAT_SEEK',
          shakeOffset,
          () => {
            const exposedIdx = this.progression.exposeNextFuse();
            if (exposedIdx !== -1) {
              this.heli.detachBellyPlate(exposedIdx);
              this.screenShake = Math.max(this.screenShake, 0.55);
              this.hud.triggerImpactFlash(0.35);
              this.phase = 'FUSE_EXPOSED';
              this.player.setWeaponVisible(true);
              this.hud.showAlert('ARMOR PLATE DETACHED — SHOOT THE EXPOSED RED FUSE!', false, 3.6);
            }
          }
        );

        // 3. Update Helicopter Boss
        const eyePos =
          this.phase === 'MOUNTED_LAUNCHER' || this.phase === 'CRANE_SWAT'
            ? this.camera.position.clone()
            : this.player.getEyePosition();

        this.heli.update(
          dt,
          this.elapsedTime,
          this.progression.fuseStates,
          this.progression.hasExposedFuse(),
          this.phase === 'MOUNTED_LAUNCHER' ? this.camera.position : this.player.position,
          eyePos,
          this.world,
          this.phase === 'COMBAT_SEEK' || this.phase === 'MOUNTED_LAUNCHER' || this.phase === 'FUSE_EXPOSED',
          (dmg, srcPos) => {
            const dead = this.player.takeDamage(dmg, srcPos);
            this.screenShake = Math.max(this.screenShake, 0.28);
            if (dead) {
              this.phase = 'DEFEAT';
              this.exitPointerLockSafe();
              this.audio.updateRotor(100, false, false, this.elapsedTime);
              this.audio.updateCraneAudio(false, 0, 0);
              this.hud.showScreen('DEFEAT');
            }
          },
          (msg) => this.hud.showAlert(msg, false, 0),
          () => {
            // Helicopter slammed into the dockyard after being swatted!
            this.screenShake = Math.max(this.screenShake, 1.85);
            this.hud.triggerImpactFlash(1.0);
            this.hud.triggerChromaticSlam(0.9);
            this.hud.setSkipHintVisible(true);
            this.crashPostTimer = 3.8;
          }
        );

        // 4. Update Tower Crane (and check Power Swat hit!)
        const swatHit = this.crane.update(
          dt,
          this.elapsedTime,
          this.camera,
          this.heli.position,
          this.phase === 'HELI_WONKY',
          this.phase === 'CRANE_SWAT' && !this.heli.isCrashing,
          shakeOffset
        );

        if (swatHit && this.phase === 'CRANE_SWAT') {
          const hitPos = new THREE.Vector3(
            swatHit.contactPoint.x,
            swatHit.contactPoint.y,
            swatHit.contactPoint.z
          );
          const impDir = new THREE.Vector3(
            swatHit.impulseDir.x,
            swatHit.impulseDir.y,
            swatHit.impulseDir.z
          );

          if (swatHit.isKnockout) {
            // HOME-RUN KNOCKOUT SWAT!!
            this.stats.peakSwatKmh = Math.max(this.stats.peakSwatKmh, swatHit.impactSpeedKmh);
            this.hitstopTimer = 0.14;
            this.screenShake = 1.95;
            this.hud.triggerImpactFlash(0.92);
            this.hud.triggerChromaticSlam(1.0);
            this.crane.triggerImpactRecoil();
            this.effects.spawnSwatImpact(hitPos, impDir);
            this.audio.playCraneSwat(true);
            this.audio.updateCraneAudio(false, 0, 0);
            this.heli.launchFromSwat(impDir, swatHit.impactSpeedMs);
            this.phase = 'CRASH_CINEMATIC';
            this.hud.showAlert(`MEGA SWAT! ${Math.round(swatHit.impactSpeedKmh)} KM/H IMPACT!`, true, 3.2);
          } else {
            // Weak graze — knock back with sparks & coach player to charge overdrive!
            this.screenShake = Math.max(this.screenShake, 0.55);
            this.effects.spawnSparks(hitPos, 28, 0xffcc55, 16);
            this.audio.playCraneSwat(false);
            this.heli.applyGrazeBounce(impDir, swatHit.impactSpeedMs);
            this.hud.showAlert('GRAZING HIT — HOLD [LMB] TO CHARGE FULL POWER SWAT!', true, 2.2);
          }
        }

        // 5. Crash Cinematic Camera Tracking -> Multi-stage destruction -> Victory
        if (this.phase === 'CRASH_CINEMATIC') {
          const cabVantage = new THREE.Vector3(2.15, 0.85, -1.25).applyMatrix4(
            this.crane.turntable.matrixWorld
          );
          this.camera.position.copy(cabVantage).add(shakeOffset);
          this.camera.lookAt(this.heli.position);
          const targetFov = this.heli.hasCrashed ? 56 : 70;
          this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, Math.min(1, rawDt * 3.5));
          this.camera.updateProjectionMatrix();

          if (this.heli.hasCrashed) {
            this.crashPostTimer -= rawDt;
            if (this.crashPostTimer <= 0 && this.heli.hasCookedOff) {
              this.finishVictory();
            } else if (this.crashPostTimer <= -1.2) {
              this.finishVictory();
            }
          }
        }

        // 6. Rotor spatial audio & HUD update
        const heliDist = this.camera.position.distanceTo(this.heli.position);
        this.audio.updateRotor(heliDist, !this.heli.hasCrashed, this.heli.isWonky || this.heli.isCrashing, this.elapsedTime);

        this.hud.update(
          rawDt,
          this.phase,
          this.progression.fuseStates,
          this.player.health,
          this.player.maxHealth,
          this.player.shield,
          this.player.maxShield,
          this.player.ammo,
          this.player.magSize,
          this.player.isReloading,
          this.player.isADS,
          this.player.spreadVisual,
          this.getCurrentInteractPrompt(),
          this.player.damageIndicatorTimer,
          this.player.lastDamageYawOffset,
          this.launchers.lockProgress,
          this.crane.charge,
          this.crane.isHeliInStrikeRange(this.heli.position),
          this.camera,
          this.heli.position,
          this.buildWaypoints()
        );
      }

      this.effects.update(dt);
    }

    this.composer.render();
  };

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.envRT?.dispose();
    this.renderer.dispose();
  }
}
