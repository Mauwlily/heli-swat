import * as THREE from 'three';
import type { CraneTelemetry } from './TowerCrane';
import type { FuseState, GamePhase, RunStats, WaypointItem } from './types';

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing HUD element #${id}`);
  return el as T;
}

interface PooledWaypoint {
  root: HTMLDivElement;
  label: HTMLDivElement;
  kind: WaypointItem['kind'];
}

export class GameHUD {
  private readonly hudRoot = byId<HTMLDivElement>('hud');
  private readonly titleScreen = byId<HTMLDivElement>('title-screen');
  private readonly pauseScreen = byId<HTMLDivElement>('pause-screen');
  private readonly victoryScreen = byId<HTMLDivElement>('victory-screen');
  private readonly defeatScreen = byId<HTMLDivElement>('defeat-screen');

  private readonly bossBadge = byId<HTMLSpanElement>('boss-status-badge');
  private readonly fuseSlots: HTMLDivElement[];
  private readonly fuseHpWrap = byId<HTMLDivElement>('fuse-hp-wrap');
  private readonly fuseHpVal = byId<HTMLSpanElement>('fuse-hp-val');
  private readonly fuseHpFill = byId<HTMLDivElement>('fuse-hp-fill');
  private readonly objectiveBanner = byId<HTMLDivElement>('objective-banner');
  private readonly alertBanner = byId<HTMLDivElement>('alert-banner');

  private readonly waypointsLayer = byId<HTMLDivElement>('waypoints-layer');
  private readonly waypointPool = new Map<string, PooledWaypoint>();
  private readonly crosshair = byId<HTMLDivElement>('crosshair');
  private readonly hitmarker = byId<HTMLDivElement>('hitmarker');
  private readonly hitmarkerLabel = byId<HTMLSpanElement>('hitmarker-label');

  private readonly launcherHud = byId<HTMLDivElement>('launcher-hud');
  private readonly lockStatusText = byId<HTMLDivElement>('lock-status-text');
  private readonly lockDiamond = byId<HTMLDivElement>('lock-diamond');
  private readonly lockBox: HTMLDivElement | null;
  private readonly lockPct = byId<HTMLDivElement>('lock-pct');

  private readonly craneHud = byId<HTMLDivElement>('crane-hud');
  private readonly craneGaugeWrap = byId<HTMLDivElement>('crane-gauge-wrap');
  private readonly craneWhipDir = byId<HTMLSpanElement>('crane-whip-dir');
  private readonly craneChargePct = byId<HTMLSpanElement>('crane-charge-pct');
  private readonly craneChargeFill = byId<HTMLDivElement>('crane-charge-fill');
  private readonly craneRangeHint = byId<HTMLDivElement>('crane-range-hint');

  private readonly interactPrompt = byId<HTMLDivElement>('interact-prompt');
  private readonly interactLabel = byId<HTMLSpanElement>('interact-label');

  private readonly shieldFill = byId<HTMLDivElement>('shield-fill');
  private readonly shieldVal = byId<HTMLSpanElement>('shield-val');
  private readonly healthFill = byId<HTMLDivElement>('health-fill');
  private readonly healthVal = byId<HTMLSpanElement>('health-val');
  private readonly vitalsPanel = byId<HTMLDivElement>('vitals-panel');
  private readonly weaponPanel = byId<HTMLDivElement>('weapon-panel');
  private readonly ammoMag = byId<HTMLSpanElement>('ammo-mag');
  private readonly ammoCap = byId<HTMLSpanElement>('ammo-cap');
  private readonly reloadHint = byId<HTMLDivElement>('reload-hint');

  private readonly damageVignette = byId<HTMLDivElement>('damage-vignette');
  private readonly hitFlash = byId<HTMLDivElement>('hit-flash');
  private readonly impactSlam = byId<HTMLDivElement>('impact-slam');
  private readonly shieldBreakFlash = byId<HTMLDivElement>('shield-break-flash');
  private readonly skipHint = byId<HTMLDivElement>('skip-hint');
  private readonly damageArc = byId<HTMLDivElement>('damage-arc');

  private readonly statTime = byId<HTMLElement>('stat-time');
  private readonly statSwat = byId<HTMLElement>('stat-swat');
  private readonly statFuses = byId<HTMLElement>('stat-fuses');
  private readonly statAcc = byId<HTMLElement>('stat-acc');

  private readonly projVec = new THREE.Vector3();

  private hitmarkerTimer = 0;
  private alertTimer = 0;
  private hitFlashAlpha = 0;
  private impactSlamAlpha = 0;
  private shieldBreakAlpha = 0;
  private fuseHpFlashTimer = 0;

  constructor() {
    this.fuseSlots = Array.from(document.querySelectorAll<HTMLDivElement>('.fuse-slot'));
    this.lockBox = this.lockDiamond.querySelector('.lock-box') as HTMLDivElement | null;
  }

  public showScreen(
    mode: 'TITLE' | 'PLAYING' | 'PAUSED' | 'VICTORY' | 'DEFEAT',
    stats?: RunStats
  ): void {
    this.titleScreen.classList.toggle('hidden', mode !== 'TITLE');
    this.pauseScreen.classList.toggle('hidden', mode !== 'PAUSED');
    this.victoryScreen.classList.toggle('hidden', mode !== 'VICTORY');
    this.defeatScreen.classList.toggle('hidden', mode !== 'DEFEAT');
    this.hudRoot.classList.toggle('hidden', mode !== 'PLAYING');

    if (mode === 'VICTORY' && stats) {
      const mins = Math.floor(stats.elapsedSeconds / 60);
      const secs = Math.floor(stats.elapsedSeconds % 60);
      this.statTime.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
      this.statSwat.textContent = `${Math.round(stats.peakSwatKmh)} km/h`;
      this.statFuses.textContent = `${stats.fusesPopped} / 4`;
      const acc =
        stats.shotsFired > 0 ? Math.min(100, Math.round((stats.fuseHits / stats.shotsFired) * 100)) : 0;
      this.statAcc.textContent = `${acc}%`;
    }
  }

  public triggerHitmarker(variant: 'armor' | 'fuse' | 'pop', label: string): void {
    this.hitmarkerTimer = variant === 'pop' ? 0.34 : variant === 'fuse' ? 0.22 : 0.15;
    this.hitmarker.classList.remove('hidden', 'hm-pop', 'fuse-hit', 'pop-burst');
    // Force reflow on hit so CSS pop animation retriggers crisply on rapid shots
    void this.hitmarker.offsetWidth;
    this.hitmarker.classList.add('hm-pop');
    if (variant === 'fuse') this.hitmarker.classList.add('fuse-hit');
    if (variant === 'pop') this.hitmarker.classList.add('pop-burst');
    this.hitmarkerLabel.textContent = label;
  }

  public triggerFuseHpFlash(): void {
    this.fuseHpFlashTimer = 0.095;
    this.fuseHpFill.classList.add('hp-hit-flash');
  }

  public triggerImpactFlash(alpha = 0.9): void {
    this.hitFlashAlpha = Math.max(this.hitFlashAlpha, alpha);
  }

  public triggerChromaticSlam(alpha = 1.0): void {
    this.impactSlamAlpha = Math.max(this.impactSlamAlpha, alpha);
  }

  public triggerShieldBreakFlash(): void {
    this.shieldBreakAlpha = 0.92;
  }

  public setSkipHintVisible(visible: boolean): void {
    this.skipHint.classList.toggle('hidden', !visible);
  }

  public showAlert(message: string | null, isGold = false, duration = 0): void {
    if (!message) {
      if (this.alertTimer <= 0) {
        this.alertBanner.classList.add('hidden');
      }
      return;
    }
    this.alertBanner.textContent = message;
    this.alertBanner.classList.toggle('alert-gold', isGold);
    this.alertBanner.classList.remove('hidden');
    this.alertTimer = duration;
  }

  public update(
    dt: number,
    phase: GamePhase,
    fuseStates: FuseState[],
    exposedFuseHpFrac: number | null,
    health: number,
    maxHealth: number,
    shield: number,
    maxShield: number,
    ammo: number,
    magSize: number,
    isReloading: boolean,
    isADS: boolean,
    spreadVisual: number,
    interactText: string | null,
    damageArcTimer: number,
    damageArcRad: number,
    launcherLock: number,
    craneTelemetry: CraneTelemetry,
    craneInRange: boolean,
    camera: THREE.PerspectiveCamera,
    heliWorldPos: THREE.Vector3,
    waypoints: WaypointItem[]
  ): void {
    // Hitmarker decay
    if (this.hitmarkerTimer > 0) {
      this.hitmarkerTimer -= dt;
      if (this.hitmarkerTimer <= 0) {
        this.hitmarker.classList.add('hidden');
      }
    }

    // Fuse HP flash decay
    if (this.fuseHpFlashTimer > 0) {
      this.fuseHpFlashTimer -= dt;
      if (this.fuseHpFlashTimer <= 0) {
        this.fuseHpFill.classList.remove('hp-hit-flash');
      }
    }

    // Timed alert decay
    if (this.alertTimer > 0) {
      this.alertTimer -= dt;
      if (this.alertTimer <= 0) {
        this.alertBanner.classList.add('hidden');
      }
    }

    // Impact flash, chromatic shock slam & shield break decay
    if (this.hitFlashAlpha > 0) {
      this.hitFlashAlpha = Math.max(0, this.hitFlashAlpha - dt * 2.5);
    }
    this.hitFlash.style.opacity = String(this.hitFlashAlpha);

    if (this.impactSlamAlpha > 0) {
      this.impactSlamAlpha = Math.max(0, this.impactSlamAlpha - dt * 1.9);
    }
    this.impactSlam.style.opacity = String(this.impactSlamAlpha);

    if (this.shieldBreakAlpha > 0) {
      this.shieldBreakAlpha = Math.max(0, this.shieldBreakAlpha - dt * 2.8);
    }
    this.shieldBreakFlash.style.opacity = String(this.shieldBreakAlpha);

    // Low-health & damage vignette
    const lowHealthFactor = Math.max(0, 1 - health / 45) * 0.72;
    const hitVignette = Math.min(0.65, damageArcTimer * 0.7);
    this.damageVignette.style.opacity = String(Math.max(lowHealthFactor, hitVignette));

    if (damageArcTimer > 0.02) {
      this.damageArc.classList.remove('hidden');
      this.damageArc.style.opacity = String(Math.min(1, damageArcTimer * 1.4));
      this.damageArc.style.transform = `rotate(${-damageArcRad}rad)`;
    } else {
      this.damageArc.classList.add('hidden');
    }

    // Fuse slots & Boss status badge
    let exposedCount = 0;
    let poppedCount = 0;
    fuseStates.forEach((state, i) => {
      const slot = this.fuseSlots[i];
      if (!slot) return;
      slot.classList.toggle('exposed', state === 'EXPOSED');
      slot.classList.toggle('popped', state === 'POPPED');
      if (state === 'EXPOSED') exposedCount++;
      if (state === 'POPPED') poppedCount++;
    });

    if (exposedFuseHpFrac !== null) {
      this.fuseHpWrap.classList.remove('hidden');
      const pct = Math.max(0, Math.min(100, Math.round(exposedFuseHpFrac * 100)));
      this.fuseHpFill.style.width = `${pct}%`;
      this.fuseHpVal.textContent = `${pct}%`;
    } else {
      this.fuseHpWrap.classList.add('hidden');
    }

    if (poppedCount === 4) {
      this.bossBadge.textContent = 'SYSTEMS CRITICAL — WONKY!';
      this.bossBadge.className = 'badge-wonky';
    } else if (exposedCount > 0) {
      this.bossBadge.textContent = 'BELLY PLATE BREACHED!';
      this.bossBadge.className = 'badge-exposed';
    } else {
      this.bossBadge.textContent = `HEAVY ARMOR (${4 - poppedCount} PLATES)`;
      this.bossBadge.className = 'badge-armored';
    }

    // Dynamic Objective Banner
    switch (phase) {
      case 'COMBAT_SEEK':
        this.objectiveBanner.textContent = `REACH AN UNUSED MOUNTED ROCKET LAUNCHER (${4 - poppedCount} REMAINING)`;
        break;
      case 'MOUNTED_LAUNCHER':
        this.objectiveBanner.textContent = 'LOCK ONTO THE HELICOPTER AND FIRE [LMB] TO RIP OFF A BELLY PLATE';
        break;
      case 'FUSE_EXPOSED':
        this.objectiveBanner.textContent = 'BELLY PLATE SHED — ADS [RMB] AND SHOOT THE GLOWING RED FUSE!';
        break;
      case 'HELI_WONKY':
        this.objectiveBanner.textContent = 'HELI CRIPPLED! CLIMB THE CENTRAL TOWER CRANE TO THE CAB!';
        break;
      case 'CRANE_SWAT':
        this.objectiveBanner.textContent = 'SLEW [A/D] TO BUILD MOMENTUM — LEAD & INTERCEPT THE GUNSHIP!';
        break;
      case 'CRASH_CINEMATIC':
        this.objectiveBanner.textContent = 'DIRECT HIT — WATCH IT BURN!';
        break;
      default:
        break;
    }

    // Toggle mode-specific sub-HUDs
    const onFoot = phase === 'COMBAT_SEEK' || phase === 'FUSE_EXPOSED' || phase === 'HELI_WONKY';
    this.crosshair.classList.toggle('hidden', !onFoot);
    this.weaponPanel.classList.toggle('hidden', !onFoot);
    this.vitalsPanel.classList.toggle('hidden', phase === 'CRASH_CINEMATIC');
    this.launcherHud.classList.toggle('hidden', phase !== 'MOUNTED_LAUNCHER');
    this.craneHud.classList.toggle('hidden', phase !== 'CRANE_SWAT');

    // Crosshair bloom & ADS
    this.crosshair.classList.toggle('ads', isADS);
    this.crosshair.style.setProperty('--gap', `${Math.round(5 + spreadVisual)}px`);

    // Vitals & Ammo
    this.shieldFill.style.width = `${(shield / maxShield) * 100}%`;
    this.shieldVal.textContent = String(Math.ceil(shield));
    this.healthFill.style.width = `${(health / maxHealth) * 100}%`;
    this.healthVal.textContent = String(Math.ceil(health));
    this.ammoMag.textContent = String(ammo);
    this.ammoMag.classList.toggle('low-ammo', ammo <= 6 && !isReloading);
    this.ammoCap.textContent = String(magSize);
    this.reloadHint.classList.toggle('hidden', !isReloading);

    // Interact prompt
    if (interactText && onFoot) {
      this.interactPrompt.classList.remove('hidden');
      this.interactLabel.textContent = interactText;
    } else {
      this.interactPrompt.classList.add('hidden');
    }

    // Mounted Launcher Lock-On Diamond
    if (phase === 'MOUNTED_LAUNCHER') {
      const locked = launcherLock >= 0.85;
      this.lockStatusText.textContent = locked
        ? 'TARGET LOCKED — FIRE [LMB]!'
        : `ACQUIRING LOCK... ${Math.round(launcherLock * 100)}%`;
      this.lockStatusText.classList.toggle('locked', locked);

      const proj = this.projectToScreen(heliWorldPos, camera);
      if (proj.visible) {
        this.lockDiamond.classList.remove('hidden');
        this.lockDiamond.classList.toggle('locked', locked);
        this.lockDiamond.style.left = `${proj.x}px`;
        this.lockDiamond.style.top = `${proj.y}px`;
        const scale = 1.45 - launcherLock * 0.52;
        if (this.lockBox) {
          this.lockBox.style.transform = `rotate(${45 + (1 - launcherLock) * 90}deg) scale(${scale})`;
        }
        this.lockPct.textContent = locked ? 'LOCKED' : `${Math.round(launcherLock * 100)}%`;
      } else {
        this.lockDiamond.classList.add('hidden');
      }
    }

    // Tower Crane Industrial Slew Momentum Gauge
    if (phase === 'CRANE_SWAT') {
      const pct = Math.round(craneTelemetry.momentumFrac * 100);
      const kmh = Math.round(craneTelemetry.tipSpeedKmh);
      const omega = craneTelemetry.angularVelocity;
      const isLethal = craneTelemetry.isLethalMomentum;
      const isCrushing = craneTelemetry.isCrushingMomentum;
      const isBraking = craneTelemetry.isBraking;

      this.craneChargePct.textContent = `${kmh} KM/H`;
      this.craneChargeFill.style.width = `${pct}%`;

      if (isBraking) {
        this.craneWhipDir.textContent = 'BRAKE LOCK';
      } else if (Math.abs(omega) < 0.08) {
        this.craneWhipDir.textContent = 'SLEW IDLE';
      } else if (omega > 0) {
        this.craneWhipDir.textContent = craneTelemetry.isFullThrottle
          ? '\u25C0 CCW FULL THROTTLE'
          : '\u25C0 SLEWING LEFT';
      } else {
        this.craneWhipDir.textContent = craneTelemetry.isFullThrottle
          ? 'CW FULL THROTTLE \u25B6'
          : 'SLEWING RIGHT \u25B6';
      }

      this.craneGaugeWrap.classList.toggle('ko-armed', isLethal && !isCrushing && !isBraking);
      this.craneGaugeWrap.classList.toggle('crushing-armed', isCrushing && !isBraking);
      this.craneGaugeWrap.classList.toggle('brake-engaged', isBraking);

      if (isBraking) {
        this.craneRangeHint.textContent = 'MECHANICAL SLEW BRAKE CLAMPED — RELEASE TO WIND UP!';
      } else if (isCrushing && craneInRange) {
        this.craneRangeHint.textContent = 'CRUSHING MOMENTUM — HOLD LINE THROUGH TARGET!';
      } else if (isLethal && craneInRange) {
        this.craneRangeHint.textContent = 'LETHAL MASS ARMED — SWING INTO THE GUNSHIP!';
      } else if (craneInRange) {
        this.craneRangeHint.textContent = 'IN STRIKE ZONE — BUILD MORE SWING MOMENTUM [A / D]!';
      } else {
        this.craneRangeHint.textContent = 'WIND UP ACROSS AN ARC — USE MOUSE TO TRACK THROUGH CAB GLASS';
      }
      this.craneRangeHint.classList.toggle('in-range', craneInRange && isLethal && !isBraking);
    }

    // 3D Projected Waypoints (pooled DOM nodes — zero per-frame allocations)
    this.renderWaypoints(waypoints, camera);
  }

  private projectToScreen(
    worldPos: THREE.Vector3,
    camera: THREE.PerspectiveCamera
  ): { x: number; y: number; visible: boolean } {
    this.projVec.copy(worldPos).project(camera);
    const w = window.innerWidth;
    const h = window.innerHeight;
    const inFront = this.projVec.z < 1.0;
    const x = (this.projVec.x * 0.5 + 0.5) * w;
    const y = (-this.projVec.y * 0.5 + 0.5) * h;
    return {
      x,
      y,
      visible: inFront && x >= -40 && x <= w + 40 && y >= -40 && y <= h + 40,
    };
  }

  private renderWaypoints(waypoints: WaypointItem[], camera: THREE.PerspectiveCamera): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const marginX = 96;
    const marginY = 44;

    const seen = new Set<string>();

    for (const wp of waypoints) {
      seen.add(wp.id);
      let entry = this.waypointPool.get(wp.id);
      if (!entry) {
        const root = document.createElement('div');
        root.className = `waypoint wp-${wp.kind}`;
        const diamond = document.createElement('div');
        diamond.className = 'waypoint-diamond';
        const label = document.createElement('div');
        label.className = 'waypoint-label';
        root.appendChild(diamond);
        root.appendChild(label);
        this.waypointsLayer.appendChild(root);
        entry = { root, label, kind: wp.kind };
        this.waypointPool.set(wp.id, entry);
      } else if (entry.kind !== wp.kind) {
        entry.root.className = `waypoint wp-${wp.kind}`;
        entry.kind = wp.kind;
      }

      this.projVec.copy(wp.worldPos).project(camera);
      let sx = (this.projVec.x * 0.5 + 0.5) * w;
      let sy = (-this.projVec.y * 0.5 + 0.5) * h;

      if (this.projVec.z > 1.0) {
        sx = w - sx;
        sy = h - marginY;
      }

      sx = Math.max(marginX, Math.min(w - marginX, sx));
      sy = Math.max(115, Math.min(h - marginY, sy));

      entry.root.classList.remove('hidden');
      entry.root.style.left = `${sx}px`;
      entry.root.style.top = `${sy}px`;
      entry.label.textContent = `${wp.label} (${Math.round(wp.distance)}m)`;
    }

    for (const [id, entry] of this.waypointPool) {
      if (!seen.has(id)) {
        entry.root.classList.add('hidden');
      }
    }
  }
}
