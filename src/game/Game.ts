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
import { CameraTrauma, expDecayFactor } from './feelMath';
import { BossProgression, computeImpactMomentumTransfer } from './swatMath';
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
  private readonly cameraTrauma = new CameraTrauma(1.9);

  private phase: GamePhase = 'TITLE';
  private isPaused = false;
  private elapsedTime = 0;
  private realTime = 0;
  private hitstopTimer = 0;
  private hitstopJitter = 0;
  private crashPostTimer = 0;
  private craneKeys = {
    left: false,
    right: false,
    throttleKey: false,
    throttleMouse: false,
    brakeKey: false,
    brakeMouse: false,
  };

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
        this.clearCraneInputs();
        this.hud.showScreen('PAUSED');
      }
    });

    document.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement !== this.canvas || this.isPaused) return;
      if (this.phase === 'MOUNTED_LAUNCHER') {
        this.launchers.applyLookDelta(e.movementX, e.movementY);
      } else if (this.phase === 'CRANE_SWAT') {
        this.crane.applyCabLookDelta(e.movementX, e.movementY);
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
          this.cameraTrauma.addTrauma(0.38);
          const back = new THREE.Vector3(0, 0, 1).applyQuaternion(this.camera.quaternion);
          this.cameraTrauma.addDirectionalKick(back.x * 0.22, 0.06, back.z * 0.22);
        }
      } else if (this.phase === 'CRANE_SWAT') {
        if (e.button === 0) {
          this.craneKeys.throttleMouse = true;
          this.syncCraneInputs();
        } else if (e.button === 2) {
          this.craneKeys.brakeMouse = true;
          this.syncCraneInputs();
        }
      } else if (this.isFootPhase()) {
        this.player.setMouseButton(e.button, true);
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) {
        this.craneKeys.throttleMouse = false;
        this.syncCraneInputs();
      } else if (e.button === 2) {
        this.craneKeys.brakeMouse = false;
        this.syncCraneInputs();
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
        if (e.code === 'Space') e.preventDefault();
        if (e.code === 'KeyA' || e.code === 'ArrowLeft') this.craneKeys.left = true;
        if (e.code === 'KeyD' || e.code === 'ArrowRight') this.craneKeys.right = true;
        if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') this.craneKeys.throttleKey = true;
        if (e.code === 'Space') this.craneKeys.brakeKey = true;
        this.syncCraneInputs();
        return;
      }

      this.player.setKey(e.code, true);
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'KeyA' || e.code === 'ArrowLeft') this.craneKeys.left = false;
      if (e.code === 'KeyD' || e.code === 'ArrowRight') this.craneKeys.right = false;
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') this.craneKeys.throttleKey = false;
      if (e.code === 'Space') this.craneKeys.brakeKey = false;
      this.syncCraneInputs();
      this.player.setKey(e.code, false);
    });

    // UI Buttons
    document.getElementById('btn-start')?.addEventListener('click', () => this.startNewGame());
    document.getElementById('btn-play-again')?.addEventListener('click', () => this.startNewGame());
    document.getElementById('btn-retry')?.addEventListener('click', () => this.startNewGame());
    document.getElementById('btn-restart-pause')?.addEventListener('click', () => this.startNewGame());
    document.getElementById('btn-resume')?.addEventListener('click', () => this.resumeGame());
  }

  private syncCraneInputs(): void {
    const dir = (this.craneKeys.left ? 1 : 0) - (this.craneKeys.right ? 1 : 0);
    this.crane.setSlewKeyInput(dir);
    this.crane.setThrottleHeld(this.craneKeys.throttleKey || this.craneKeys.throttleMouse);
    this.crane.setBrakeHeld(this.craneKeys.brakeKey || this.craneKeys.brakeMouse);
  }

  private clearCraneInputs(): void {
    this.craneKeys.left = false;
    this.craneKeys.right = false;
    this.craneKeys.throttleKey = false;
    this.craneKeys.throttleMouse = false;
    this.craneKeys.brakeKey = false;
    this.craneKeys.brakeMouse = false;
    this.syncCraneInputs();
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
    this.hitstopJitter = 0;
    this.cameraTrauma.reset();
    this.crashPostTimer = 0;
    this.clearCraneInputs();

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

  private triggerHitstop(duration: number, jitter: number): void {
    this.hitstopTimer = Math.max(this.hitstopTimer, duration);
    this.hitstopJitter = Math.max(this.hitstopJitter, jitter);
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
      this.clearCraneInputs();
      this.crane.exitCab();
      this.audio.playMechanicalLatch('dismount');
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
        this.audio.playMechanicalLatch('hoist');
        this.cameraTrauma.addTrauma(0.22);
        this.cameraTrauma.addDirectionalKick(0, -0.18, 0);
        this.effects.spawnSmoke(this.world.craneTopDeckPos, 0xc8d2de, 1.5, 1.4, 0.7, false);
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
        this.clearCraneInputs();
        this.crane.enterCab(this.heli.position);
        this.audio.playMechanicalLatch('cabEnter');
        this.cameraTrauma.addTrauma(0.2);
        this.phase = 'CRANE_SWAT';
        this.hud.showAlert('SLEW [A/D] TO BUILD MOMENTUM — LEAD & SLAM THE GUNSHIP!', true, 3.6);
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
          this.heli.triggerFuseHitFeedback(fuseIndex);
          this.audio.playFuseHit(progress);
          this.hud.triggerFuseHpFlash();
          this.hud.triggerHitmarker(res.popped ? 'pop' : 'fuse', res.popped ? 'FUSE POPPED!' : 'RED FUSE');

          if (res.popped) {
            this.stats.fusesPopped = this.progression.poppedCount;
            this.heli.markFusePopped(fuseIndex, res.allPopped);
            this.triggerHitstop(res.allPopped ? 0.08 : 0.04, res.allPopped ? 0.45 : 0.2);
            this.cameraTrauma.setMinTrauma(res.allPopped ? 0.8 : 0.44);
            this.hud.triggerImpactFlash(res.allPopped ? 0.7 : 0.34);

            if (res.allPopped) {
              this.phase = 'HELI_WONKY';
              this.hud.showAlert('ALL 4 FUSES POPPED — HELI WONKY! CLIMB THE TOWER CRANE!', true, 5.5);
            } else {
              this.phase = 'COMBAT_SEEK';
              this.hud.showAlert(`FUSE ${fuseIndex + 1} POPPED! MOVE TO NEXT ROCKET LAUNCHER!`, true, 3.0);
            }
          } else {
            // Crisp tactile trauma punch without slowing time on rapid fire
            this.cameraTrauma.addTrauma(0.11, 0.38);
          }
          return;
        }
      }
    }

    // 3. Check armored helicopter hull (ultra-durable normal-aligned ricochet!)
    const hullHits = ray.intersectObjects(this.heli.hullMeshes, false);
    if (hullHits.length > 0 && hullHits[0].distance < maxDist) {
      const hit = hullHits[0];
      tracerEnd = hit.point.clone();
      this.effects.spawnTracer(muzzlePos, tracerEnd, 0xffe08a, 0.06);
      if (hit.face) {
        const normalMatrix = new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld);
        const worldNormal = hit.face.normal.clone().applyMatrix3(normalMatrix).normalize();
        this.effects.spawnDirectedSparks(tracerEnd, worldNormal, 0.85, 9, 0xd8e4f5, 14);
      } else {
        this.effects.spawnSparks(tracerEnd, 7, 0xcfd9e8, 11);
      }
      this.audio.playArmorRicochet();
      this.hud.triggerHitmarker('armor', 'ARMOR');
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
      this.realTime += rawDt;

      // Brief, crisp impact freeze on major finishers — snaps straight back to 1.0x speed
      let timeScale = 1.0;
      let activeJitter = 0;
      if (this.hitstopTimer > 0) {
        this.hitstopTimer -= rawDt;
        timeScale = 0.03;
        activeJitter = this.hitstopJitter;
        if (this.hitstopTimer <= 0) {
          this.hitstopJitter = 0;
        }
      }

      const dt = rawDt * timeScale;
      this.elapsedTime += dt;

      if (this.isActiveGameplayPhase() && this.phase !== 'CRASH_CINEMATIC') {
        this.stats.elapsedSeconds += rawDt;
      }

      // Smooth harmonic positional + rotational camera trauma + freeze-frame vibration
      const trauma = this.cameraTrauma.sample(rawDt, this.realTime, activeJitter);

      this.world.update(dt, this.elapsedTime);
      this.world.setCraneStairsHighlighted(this.phase === 'HELI_WONKY', this.elapsedTime);

      if (this.phase === 'TITLE') {
        // Sweeping hero orbit framing sunset harbor water, distant cranes, gunship & crane boom
        const angle = this.elapsedTime * 0.13 + 0.55;
        this.camera.position.set(
          Math.cos(angle) * 62,
          18.5 + Math.sin(this.elapsedTime * 0.25) * 2.5,
          Math.sin(angle) * 62
        );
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
        this.crane.update(
          dt,
          this.elapsedTime,
          this.camera,
          this.heli.prevPosition,
          this.heli.position,
          this.heli.velocity,
          false,
          false,
          trauma
        );
        this.enforceSolidCraneCollision(false);
        this.audio.updateRotor(120, false, false, this.elapsedTime);
      } else if (this.isActiveGameplayPhase()) {
        // 1. Update Player on foot
        if (this.isFootPhase()) {
          const shot = this.player.updateFootMovement(dt, this.world, true, trauma, (amt) =>
            this.cameraTrauma.addTrauma(amt, 0.55)
          );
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
          trauma,
          () => {
            const exposedIdx = this.progression.exposeNextFuse();
            if (exposedIdx !== -1) {
              this.heli.detachBellyPlate(exposedIdx);
              this.triggerHitstop(0.042, 0.3);
              this.cameraTrauma.setMinTrauma(0.64);
              this.hud.triggerImpactFlash(0.42);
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
            const dmgRes = this.player.takeDamage(dmg, srcPos);
            this.cameraTrauma.addTrauma(dmgRes.shieldBroken ? 0.42 : 0.26, 0.72);
            if (dmgRes.shieldBroken) {
              this.hud.triggerShieldBreakFlash();
            }
            if (dmgRes.dead) {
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
            this.cameraTrauma.setMinTrauma(1.0);
            this.hud.triggerImpactFlash(1.0);
            this.hud.triggerChromaticSlam(0.95);
            this.hud.setSkipHintVisible(true);
            this.crashPostTimer = 3.8;
          },
          (blastPos, dist) => {
            // Near-miss rocket concussion behind cover!
            const prox = Math.max(0, 1 - dist / 18);
            this.cameraTrauma.addTrauma(prox * 0.48, 0.78);
            const away = this.camera.position.clone().sub(blastPos);
            away.y = 0.25;
            if (away.lengthSq() > 0.01) {
              away.normalize().multiplyScalar(prox * 0.26);
              this.cameraTrauma.addDirectionalKick(away.x, away.y, away.z);
            }
          }
        );

        // 4. Update Tower Crane (inertia-driven slewing + swept collision at ANY speed, even 0!)
        const swatHit = this.crane.update(
          dt,
          this.elapsedTime,
          this.camera,
          this.heli.prevPosition,
          this.heli.position,
          this.heli.velocity,
          this.phase === 'HELI_WONKY',
          this.phase === 'CRANE_SWAT' && !this.heli.isCrashing,
          trauma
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
          const sepNormal = new THREE.Vector3(
            swatHit.separationNormal.x,
            swatHit.separationNormal.y,
            swatHit.separationNormal.z
          );
          const transfer = computeImpactMomentumTransfer(this.crane.angularVelocity, swatHit);

          if (swatHit.isKnockout) {
            const isCrushing = swatHit.isCrushing;
            this.stats.peakSwatKmh = Math.max(this.stats.peakSwatKmh, swatHit.closingSpeedKmh);
            this.crane.applyImpactRecoil(transfer, true);
            this.crane.startCoastAfterKnockout();
            this.clearCraneInputs();
            this.triggerHitstop(isCrushing ? 0.075 : 0.055, isCrushing ? 0.92 : 0.65);
            this.cameraTrauma.setMinTrauma(isCrushing ? 1.0 : 0.92);
            this.cameraTrauma.addDirectionalKick(
              impDir.x * 0.36,
              -0.08,
              impDir.z * 0.36
            );
            this.hud.triggerImpactFlash(isCrushing ? 0.44 : 0.32);
            this.effects.spawnSwatImpact(hitPos, impDir, isCrushing);
            this.audio.playCraneSwat(swatHit.tier);
            this.heli.launchFromSwat(
              impDir,
              transfer.heliLaunchSpeedMs,
              transfer.heliVerticalVelMs,
              isCrushing
            );
            this.phase = 'CRASH_CINEMATIC';
            this.hud.showAlert(
              `${isCrushing ? 'CRUSHING IMPACT!' : 'SOLID IMPACT!'} ${Math.round(swatHit.closingSpeedKmh)} KM/H CLOSING!`,
              true,
              3.4
            );
          } else {
            // Stationary or low-speed contact: hard solid separation + heavy scrape bounce!
            const solid = this.crane.resolveSolidCollision(this.heli.prevPosition, this.heli.position);
            if (solid.collided) {
              this.heli.applySolidSeparation(
                new THREE.Vector3(solid.resolvedCenter.x, solid.resolvedCenter.y, solid.resolvedCenter.z),
                new THREE.Vector3(solid.normal.x, solid.normal.y, solid.normal.z)
              );
            }

            if (this.crane.canPlayScrapeFx()) {
              const isNearlyStill = Math.abs(this.crane.angularVelocity) < 0.35;
              this.crane.applyImpactRecoil(transfer, false);
              this.cameraTrauma.setMinTrauma(isNearlyStill ? 0.34 : 0.46);
              this.effects.spawnDirectedSparks(hitPos, sepNormal, 1.0, 34, 0xffc85a, 16);
              this.audio.playCraneSwat('scrape');
              const shoveDir = sepNormal.clone().multiplyScalar(0.75).addScaledVector(impDir, 0.45).normalize();
              this.heli.applyScrapeShove(shoveDir, transfer.heliLaunchSpeedMs, isNearlyStill);
              this.hud.showAlert(
                isNearlyStill
                  ? 'HULL SCRAPE — SLEW [A/D] TO BUILD MOMENTUM ACROSS AN ARC!'
                  : `GLANCING SCRAPE (${Math.round(swatHit.closingSpeedKmh)} KM/H) — BUILD MORE SWING MOMENTUM!`,
                true,
                2.4
              );
            }
          }
        }

        // Unconditional solid crane boom/counterweight/mast anti-clipping pass (every frame!)
        if (!this.heli.isCrashing) {
          this.enforceSolidCraneCollision(
            this.phase === 'HELI_WONKY' || this.phase === 'CRANE_SWAT'
          );
        }

        // 5. Crash Cinematic Camera Tracking -> Multi-stage destruction -> Victory
        if (this.phase === 'CRASH_CINEMATIC') {
          const cabVantage = new THREE.Vector3(2.15, 0.85, -1.25).applyMatrix4(
            this.crane.turntable.matrixWorld
          );
          this.camera.position.set(
            cabVantage.x + trauma.posX,
            cabVantage.y + trauma.posY,
            cabVantage.z + trauma.posZ
          );
          this.camera.lookAt(this.heli.position);
          this.camera.rotation.z += trauma.rotRoll;
          const targetFov = this.heli.hasCrashed ? 56 : 70;
          this.camera.fov += (targetFov - this.camera.fov) * expDecayFactor(3.8, rawDt);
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
        this.audio.updateRotor(
          heliDist,
          !this.heli.hasCrashed,
          this.heli.isWonky || this.heli.isCrashing,
          this.elapsedTime
        );

        const exposedIdx = this.progression.activeExposedIndex;
        const exposedFuseHpFrac =
          this.progression.hasExposedFuse() && exposedIdx !== -1
            ? this.progression.fuseHp[exposedIdx] / this.progression.maxFuseHp
            : null;

        this.hud.update(
          rawDt,
          this.phase,
          this.progression.fuseStates,
          exposedFuseHpFrac,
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
          this.crane.getTelemetry(),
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

  private enforceSolidCraneCollision(playAudioFx: boolean): void {
    const solid = this.crane.resolveSolidCollision(this.heli.prevPosition, this.heli.position);
    if (!solid.collided) return;

    const resolvedPos = new THREE.Vector3(
      solid.resolvedCenter.x,
      solid.resolvedCenter.y,
      solid.resolvedCenter.z
    );
    const normal = new THREE.Vector3(solid.normal.x, solid.normal.y, solid.normal.z);
    this.heli.applySolidSeparation(resolvedPos, normal);

    if (this.crane.canPlayScrapeFx()) {
      this.crane.consumeScrapeFxCooldown();
      const contactPos = new THREE.Vector3(
        solid.contactPoint.x,
        solid.contactPoint.y,
        solid.contactPoint.z
      );
      this.effects.spawnDirectedSparks(contactPos, normal, 0.95, 22, 0xffc85a, 13);
      this.heli.applyScrapeShove(normal, 10.5, true);
      if (playAudioFx) {
        this.audio.playCraneSwat('scrape');
      }
    }
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.envRT?.dispose();
    this.renderer.dispose();
  }
}
