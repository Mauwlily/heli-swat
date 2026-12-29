import type { FuseState } from './types';

export interface FuseDamageResult {
  hit: boolean;
  popped: boolean;
  fuseIndex: number;
  allPopped: boolean;
  remainingHp: number;
}

export class BossProgression {
  public readonly fuseStates: FuseState[];
  public readonly fuseHp: number[];
  public readonly maxFuseHp: number;
  public activeExposedIndex = -1;

  constructor(fuseCount = 4, maxFuseHp = 100) {
    this.maxFuseHp = maxFuseHp;
    this.fuseStates = Array.from({ length: fuseCount }, () => 'ARMORED');
    this.fuseHp = Array.from({ length: fuseCount }, () => maxFuseHp);
  }

  public reset(): void {
    for (let i = 0; i < this.fuseStates.length; i++) {
      this.fuseStates[i] = 'ARMORED';
      this.fuseHp[i] = this.maxFuseHp;
    }
    this.activeExposedIndex = -1;
  }

  public get poppedCount(): number {
    let count = 0;
    for (const s of this.fuseStates) {
      if (s === 'POPPED') count++;
    }
    return count;
  }

  public get allPopped(): boolean {
    return this.poppedCount === this.fuseStates.length;
  }

  public hasExposedFuse(): boolean {
    return this.activeExposedIndex !== -1 && this.fuseStates[this.activeExposedIndex] === 'EXPOSED';
  }

  /**
   * Called when a mounted rocket hits the helicopter.
   * Detaches the next armored belly plate and exposes its red fuse.
   * Returns the exposed fuse index, or -1 if a fuse is already exposed or all are popped.
   */
  public exposeNextFuse(): number {
    if (this.hasExposedFuse()) {
      return -1;
    }
    const nextIdx = this.fuseStates.findIndex((s) => s === 'ARMORED');
    if (nextIdx === -1) {
      return -1;
    }
    this.fuseStates[nextIdx] = 'EXPOSED';
    this.fuseHp[nextIdx] = this.maxFuseHp;
    this.activeExposedIndex = nextIdx;
    return nextIdx;
  }

  /**
   * Apply carbine damage to a specific exposed red fuse.
   */
  public damageFuse(fuseIndex: number, damage: number): FuseDamageResult {
    if (
      fuseIndex < 0 ||
      fuseIndex >= this.fuseStates.length ||
      this.fuseStates[fuseIndex] !== 'EXPOSED'
    ) {
      return {
        hit: false,
        popped: false,
        fuseIndex,
        allPopped: this.allPopped,
        remainingHp: fuseIndex >= 0 && fuseIndex < this.fuseHp.length ? this.fuseHp[fuseIndex] : 0,
      };
    }

    this.fuseHp[fuseIndex] = Math.max(0, this.fuseHp[fuseIndex] - damage);
    const popped = this.fuseHp[fuseIndex] <= 0;
    if (popped) {
      this.fuseStates[fuseIndex] = 'POPPED';
      if (this.activeExposedIndex === fuseIndex) {
        this.activeExposedIndex = -1;
      }
    }

    return {
      hit: true,
      popped,
      fuseIndex,
      allPopped: this.allPopped,
      remainingHp: this.fuseHp[fuseIndex],
    };
  }
}

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export type SwatTier = 'graze' | 'knockout' | 'overdrive';

export const CRANE_KNOCKOUT_CHARGE = 0.5;
export const CRANE_OVERDRIVE_CHARGE = 0.9;
export const CRANE_KNOCKOUT_SPEED_MS = 46;
export const CRANE_OVERDRIVE_SPEED_MS = 84;

export interface CraneSwatRelease {
  tier: SwatTier;
  angularSpeed: number;
}

/**
 * Maps Hydraulic Overdrive charge (0..1) into a crisp 3-tier angular velocity curve:
 * - < 50%: Undercharged graze (spark shower & stagger, cannot knockout)
 * - 50–89%: Home-run Knockout Swat (reliably exceeds knockoutSpeedMs across wonky orbit)
 * - 90–100%: Mega Overdrive Swat (maximum whip speed & amplified destruction)
 */
export function computeCraneSwatRelease(charge01: number): CraneSwatRelease {
  const c = Math.max(0, Math.min(1, charge01));
  if (c < CRANE_KNOCKOUT_CHARGE) {
    return {
      tier: 'graze',
      angularSpeed: 0.95 + c * 1.3,
    };
  }
  if (c < CRANE_OVERDRIVE_CHARGE) {
    const t = (c - CRANE_KNOCKOUT_CHARGE) / (CRANE_OVERDRIVE_CHARGE - CRANE_KNOCKOUT_CHARGE);
    return {
      tier: 'knockout',
      angularSpeed: 3.05 + t * 1.05,
    };
  }
  const t = (c - CRANE_OVERDRIVE_CHARGE) / (1 - CRANE_OVERDRIVE_CHARGE);
  return {
    tier: 'overdrive',
    angularSpeed: 4.65 + t * 0.65,
  };
}

export interface BoomSweepParams {
  pivot: Vec3Like;
  rMin: number;
  rMax: number;
  boomRadius: number;
  prevYaw: number;
  currYaw: number;
  angularVelocity: number;
  targetCenter: Vec3Like;
  targetRadius: number;
  knockoutSpeedMs?: number;
  overdriveSpeedMs?: number;
}

export interface BoomSweepHit {
  hit: boolean;
  isKnockout: boolean;
  isOverdrive: boolean;
  contactPoint: Vec3Like;
  impulseDir: Vec3Like;
  impactSpeedMs: number;
  impactSpeedKmh: number;
  contactRadius: number;
}

/**
 * Swept segment-vs-sphere collision test for a rotating horizontal crane boom.
 * Prevents fast crane power-swings from tunneling through the helicopter between frames.
 *
 * Convention matches Three.js Y-up rotation around +Y:
 * Local boom extends along -Z (forward), so at rotation.y = yaw:
 *   forwardDir = (-sin(yaw), 0, -cos(yaw))
 *   derivative d(forwardDir)/d(yaw) = (-cos(yaw), 0, sin(yaw))
 */
export function checkSweptBoomHit(params: BoomSweepParams): BoomSweepHit | null {
  const {
    pivot,
    rMin,
    rMax,
    boomRadius,
    prevYaw,
    currYaw,
    angularVelocity,
    targetCenter,
    targetRadius,
    knockoutSpeedMs = 20,
    overdriveSpeedMs = CRANE_OVERDRIVE_SPEED_MS,
  } = params;

  const combinedRadius = boomRadius + targetRadius;
  const dy = targetCenter.y - pivot.y;
  if (Math.abs(dy) > combinedRadius) {
    return null;
  }

  const deltaYaw = currYaw - prevYaw;
  const steps = Math.max(1, Math.ceil(Math.abs(deltaYaw) / 0.025));

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const yaw = prevYaw + deltaYaw * t;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);

    // Closest point on horizontal ray segment [rMin, rMax] to targetCenter
    const rx = targetCenter.x - pivot.x;
    const rz = targetCenter.z - pivot.z;
    const proj = rx * fx + rz * fz;
    const clampedR = Math.max(rMin, Math.min(rMax, proj));

    const cx = pivot.x + fx * clampedR;
    const cy = pivot.y;
    const cz = pivot.z + fz * clampedR;

    const dx = targetCenter.x - cx;
    const dz = targetCenter.z - cz;
    const distSq = dx * dx + dy * dy + dz * dz;

    if (distSq <= combinedRadius * combinedRadius) {
      // Tangent velocity of point on boom at radius clampedR
      // d/dt (-sin(yaw)*r, 0, -cos(yaw)*r) = (-cos(yaw)*r*w, 0, sin(yaw)*r*w)
      const sign = angularVelocity >= 0 ? 1 : -1;
      const tanX = -Math.cos(yaw) * sign;
      const tanZ = Math.sin(yaw) * sign;

      // Blend tangent with slight outward radial kick so the heli flies dramatically away from the crane
      let impX = tanX * 0.92 + fx * 0.35;
      let impY = 0.22;
      let impZ = tanZ * 0.92 + fz * 0.35;
      const impLen = Math.hypot(impX, impY, impZ) || 1;
      impX /= impLen;
      impY /= impLen;
      impZ /= impLen;

      const impactSpeedMs = Math.abs(angularVelocity) * Math.max(clampedR, 10);
      const impactSpeedKmh = impactSpeedMs * 3.6;
      const isKnockout = impactSpeedMs >= knockoutSpeedMs;

      return {
        hit: true,
        isKnockout,
        isOverdrive: isKnockout && impactSpeedMs >= overdriveSpeedMs,
        contactPoint: { x: cx, y: cy, z: cz },
        impulseDir: { x: impX, y: impY, z: impZ },
        impactSpeedMs,
        impactSpeedKmh,
        contactRadius: clampedR,
      };
    }
  }

  return null;
}
