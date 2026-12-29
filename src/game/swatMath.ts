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
}

export interface BoomSweepHit {
  hit: boolean;
  isKnockout: boolean;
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

      return {
        hit: true,
        isKnockout: impactSpeedMs >= knockoutSpeedMs,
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
