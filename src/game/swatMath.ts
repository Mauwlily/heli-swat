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

export type SwatTier = 'scrape' | 'knockout' | 'crushing';

/** Grounded industrial slewing & impact constants */
export const CRANE_BASE_TORQUE_ACCEL = 0.74; // rad/s^2 normal diesel slewing
export const CRANE_THROTTLE_TORQUE_ACCEL = 1.08; // rad/s^2 full throttle / governor bypass
export const CRANE_MAX_NORMAL_SPEED = 1.28; // rad/s (~115 km/h at 25m tip)
export const CRANE_MAX_THROTTLE_SPEED = 1.56; // rad/s (~140 km/h at 25m tip)
export const CRANE_BRAKE_DECEL = 2.45; // rad/s^2 mechanical slewing brake clamp
export const CRANE_LETHAL_SPEED_MS = 21; // ~76 km/h relative closing speed
export const CRANE_CRUSHING_SPEED_MS = 33; // ~119 km/h relative closing speed
export const CRANE_BOOM_FLEX_LIMIT = 0.11; // rad (~6.3 deg max structural truss twist)

export interface CraneSlewState {
  yaw: number;
  angularVelocity: number;
  angularAcceleration: number;
  boomFlex: number;
  boomFlexVelocity: number;
  dieselLoad: number; // 0..1
  brakeHeat: number; // 0..1
}

export interface CraneSlewInput {
  slewDir: number; // -1 (CW/right), 0 (coast), +1 (CCW/left)
  fullThrottle: boolean;
  braking: boolean;
  dt: number;
}

export function createInitialCraneSlewState(yaw = 0): CraneSlewState {
  return {
    yaw,
    angularVelocity: 0,
    angularAcceleration: 0,
    boomFlex: 0,
    boomFlexVelocity: 0,
    dieselLoad: 0,
    brakeHeat: 0,
  };
}

/**
 * Pure, frame-rate-independent diesel-hydraulic tower crane slewing dynamics:
 * - Gradual torque buildup with real rotational inertia (no instant velocity snaps)
 * - Heavy counter-torque lugging when reversing against existing angular momentum
 * - Low bearing drag when coasting so 40 tons of jib carries its momentum across an arc
 * - Mechanical slewing-ring brake clamping with heat buildup
 * - Spring-damped torsional steel lattice boom flex lagging behind acceleration
 */
export function stepCraneSlew(state: CraneSlewState, input: CraneSlewInput): CraneSlewState {
  const dt = Math.max(0, Math.min(input.dt, 0.1));
  if (dt <= 0) return { ...state };

  const slewDir = Math.max(-1, Math.min(1, input.slewDir));
  let yaw = state.yaw;
  let omega = state.angularVelocity;
  let boomFlex = state.boomFlex;
  let boomFlexVel = state.boomFlexVelocity;
  let dieselLoad = state.dieselLoad;
  let brakeHeat = state.brakeHeat;
  let lastAccel = 0;

  const maxStep = 1 / 120;
  let remaining = dt;

  while (remaining > 0) {
    const h = Math.min(remaining, maxStep);
    const prevOmega = omega;

    if (input.braking) {
      // Mechanical slew-ring brake shoes clamp hard against rotation
      const drag = omega * 1.45;
      let nextOmega = omega - drag * h;
      if (Math.abs(nextOmega) <= CRANE_BRAKE_DECEL * h) {
        nextOmega = 0;
      } else {
        nextOmega -= Math.sign(nextOmega) * CRANE_BRAKE_DECEL * h;
      }
      omega = nextOmega;

      const slipping = Math.abs(prevOmega) > 0.12 ? Math.min(1, Math.abs(prevOmega) / 1.1) : 0;
      brakeHeat = Math.min(1, brakeHeat + slipping * h * 1.35);
      dieselLoad = Math.max(0, dieselLoad - h * 2.4);
    } else {
      brakeHeat = Math.max(0, brakeHeat - h * 0.65);

      const maxSpeed = input.fullThrottle ? CRANE_MAX_THROTTLE_SPEED : CRANE_MAX_NORMAL_SPEED;
      const baseTorque = input.fullThrottle ? CRANE_THROTTLE_TORQUE_ACCEL : CRANE_BASE_TORQUE_ACCEL;

      if (Math.abs(slewDir) > 0.05) {
        const fightingInertia = Math.abs(omega) > 0.08 && Math.sign(omega) !== Math.sign(slewDir);
        const speedFrac = Math.min(1, Math.abs(omega) / Math.max(maxSpeed, 0.1));
        // Heavy diesel torque curve: strong low-end grunt, tapers gently near governor top speed
        const torqueMult = fightingInertia ? 1.45 : 1.0 - speedFrac * 0.32;
        const driveAccel = slewDir * baseTorque * torqueMult;

        // Subtle bearing & aerodynamic resistance
        const drag = omega * 0.14 + omega * Math.abs(omega) * 0.05;
        omega += (driveAccel - drag) * h;

        // Soft governor cap (allow decaying back down smoothly if releasing full throttle)
        if (!fightingInertia && Math.abs(omega) > maxSpeed) {
          const excess = Math.abs(omega) - maxSpeed;
          omega -= Math.sign(omega) * Math.min(excess, 1.8 * h);
        }

        const targetLoad = fightingInertia
          ? 1.0
          : input.fullThrottle
            ? 0.92
            : 0.42 + (1 - speedFrac) * 0.35;
        dieselLoad += (targetLoad - dieselLoad) * Math.min(1, h * 4.5);
      } else {
        // Low-drag heavy coasting: 40 tons of rotating steel carries its momentum
        const coastDrag = omega * 0.24 + omega * Math.abs(omega) * 0.06;
        omega -= coastDrag * h;
        if (Math.abs(omega) < 0.008) omega = 0;

        dieselLoad = Math.max(0.06, dieselLoad - h * 2.2);
      }
    }

    lastAccel = (omega - prevOmega) / Math.max(h, 1e-6);
    yaw += omega * h;

    // Torsional lattice jib flex: lags behind angular acceleration & rings with steel stiffness
    const flexDrive = -lastAccel * 0.058;
    const flexForce = (flexDrive - boomFlex) * 34 - boomFlexVel * 4.4;
    boomFlexVel += flexForce * h;
    boomFlex += boomFlexVel * h;
    if (boomFlex > CRANE_BOOM_FLEX_LIMIT) {
      boomFlex = CRANE_BOOM_FLEX_LIMIT;
      if (boomFlexVel > 0) boomFlexVel *= -0.35;
    } else if (boomFlex < -CRANE_BOOM_FLEX_LIMIT) {
      boomFlex = -CRANE_BOOM_FLEX_LIMIT;
      if (boomFlexVel < 0) boomFlexVel *= -0.35;
    }

    remaining -= h;
  }

  return {
    yaw,
    angularVelocity: omega,
    angularAcceleration: lastAccel,
    boomFlex,
    boomFlexVelocity: boomFlexVel,
    dieselLoad: Math.max(0, Math.min(1, dieselLoad)),
    brakeHeat: Math.max(0, Math.min(1, brakeHeat)),
  };
}

export interface BoomSweepParams {
  pivot: Vec3Like;
  /** Minimum boom radius along forward -Z axis (can be negative to include rear counterweight) */
  rMin: number;
  /** Maximum boom radius along forward -Z axis */
  rMax: number;
  boomRadius: number;
  prevYaw: number;
  currYaw: number;
  angularVelocity: number;
  prevTargetCenter?: Vec3Like;
  targetCenter: Vec3Like;
  targetVelocity?: Vec3Like;
  targetRadius: number;
  lethalSpeedMs?: number;
  crushingSpeedMs?: number;
}

export interface BoomSweepHit {
  hit: boolean;
  tier: SwatTier;
  isKnockout: boolean;
  isCrushing: boolean;
  contactPoint: Vec3Like;
  separationNormal: Vec3Like;
  impulseDir: Vec3Like;
  boomSpeedMs: number;
  closingSpeedMs: number;
  closingSpeedKmh: number;
  /** Alias for closingSpeedMs */
  impactSpeedMs: number;
  /** Alias for closingSpeedKmh */
  impactSpeedKmh: number;
  contactRadius: number;
}

/**
 * Swept segment-vs-sphere collision test for the rotating horizontal crane boom.
 * Sweeps BOTH boom rotation AND target motion so stationary booms catch incoming targets
 * cleanly without tunneling or clipping.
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
    prevTargetCenter = params.targetCenter,
    targetCenter,
    targetVelocity = { x: 0, y: 0, z: 0 },
    targetRadius,
    lethalSpeedMs = CRANE_LETHAL_SPEED_MS,
    crushingSpeedMs = CRANE_CRUSHING_SPEED_MS,
  } = params;

  const combinedRadius = boomRadius + targetRadius;
  const deltaYaw = currYaw - prevYaw;
  const targetMoveDist = Math.hypot(
    targetCenter.x - prevTargetCenter.x,
    targetCenter.y - prevTargetCenter.y,
    targetCenter.z - prevTargetCenter.z
  );

  const steps = Math.max(
    1,
    Math.ceil(Math.abs(deltaYaw) / 0.02),
    Math.ceil(targetMoveDist / 0.45)
  );

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const yaw = prevYaw + deltaYaw * t;
    const tx = prevTargetCenter.x + (targetCenter.x - prevTargetCenter.x) * t;
    const ty = prevTargetCenter.y + (targetCenter.y - prevTargetCenter.y) * t;
    const tz = prevTargetCenter.z + (targetCenter.z - prevTargetCenter.z) * t;

    const dy = ty - pivot.y;
    if (Math.abs(dy) > combinedRadius) {
      continue;
    }

    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);

    const rx = tx - pivot.x;
    const rz = tz - pivot.z;
    const proj = rx * fx + rz * fz;
    const clampedR = Math.max(rMin, Math.min(rMax, proj));

    const cx = pivot.x + fx * clampedR;
    const cy = pivot.y;
    const cz = pivot.z + fz * clampedR;

    const dx = tx - cx;
    const dz = tz - cz;
    const distSq = dx * dx + dy * dy + dz * dz;

    if (distSq <= combinedRadius * combinedRadius) {
      // Boom tangent velocity vector at radius clampedR:
      // d/dt (-sin(yaw)*r, 0, -cos(yaw)*r) = (-cos(yaw)*r*w, 0, sin(yaw)*r*w)
      const boomVx = -Math.cos(yaw) * clampedR * angularVelocity;
      const boomVz = Math.sin(yaw) * clampedR * angularVelocity;
      const boomSpeedMs = Math.hypot(boomVx, boomVz);

      // Outward separation normal pointing from boom toward target
      let sepX = dx;
      let sepY = dy;
      let sepZ = dz;
      const sepLen = Math.hypot(sepX, sepY, sepZ);
      if (sepLen > 1e-4) {
        sepX /= sepLen;
        sepY /= sepLen;
        sepZ /= sepLen;
      } else if (boomSpeedMs > 0.05) {
        sepX = boomVx / boomSpeedMs;
        sepY = 0;
        sepZ = boomVz / boomSpeedMs;
      } else {
        // Fallback perpendicular to boom axis
        sepX = -Math.cos(yaw);
        sepY = 0;
        sepZ = Math.sin(yaw);
      }

      // Relative velocity of boom point minus target velocity
      const relVx = boomVx - targetVelocity.x;
      const relVz = boomVz - targetVelocity.z;

      // Primary strike direction: along boom motion when swinging, else along separation normal
      let strikeX: number;
      let strikeZ: number;
      if (boomSpeedMs > 0.4) {
        strikeX = boomVx / boomSpeedMs;
        strikeZ = boomVz / boomSpeedMs;
      } else {
        const horizSep = Math.hypot(sepX, sepZ);
        if (horizSep > 1e-3) {
          strikeX = sepX / horizSep;
          strikeZ = sepZ / horizSep;
        } else {
          strikeX = -Math.cos(yaw);
          strikeZ = Math.sin(yaw);
        }
      }

      // Relative closing speed along strike vector (head-on counter-swing adds target speed!)
      const closingAlongStrike = relVx * strikeX + relVz * strikeZ;
      const closingAlongNormal = relVx * sepX + relVz * sepZ;
      const closingSpeedMs = Math.max(0, closingAlongStrike, closingAlongNormal);
      const closingSpeedKmh = closingSpeedMs * 3.6;

      // Grounded lateral + outward shove vector (no skyward baseball pop!)
      const outSign = clampedR >= 0 ? 1 : -1;
      let impX = strikeX * 0.88 + fx * outSign * 0.34;
      let impY = -0.05;
      let impZ = strikeZ * 0.88 + fz * outSign * 0.34;
      const impLen = Math.hypot(impX, impY, impZ) || 1;
      impX /= impLen;
      impY /= impLen;
      impZ /= impLen;

      // Only the forward boom swinging intentionally can score a lethal knockout
      const isKnockout = clampedR >= 6.0 && boomSpeedMs >= 8.0 && closingSpeedMs >= lethalSpeedMs;
      const isCrushing = isKnockout && closingSpeedMs >= crushingSpeedMs;
      const tier: SwatTier = isCrushing ? 'crushing' : isKnockout ? 'knockout' : 'scrape';

      return {
        hit: true,
        tier,
        isKnockout,
        isCrushing,
        contactPoint: { x: cx, y: cy, z: cz },
        separationNormal: { x: sepX, y: sepY, z: sepZ },
        impulseDir: { x: impX, y: impY, z: impZ },
        boomSpeedMs,
        closingSpeedMs,
        closingSpeedKmh,
        impactSpeedMs: closingSpeedMs,
        impactSpeedKmh: closingSpeedKmh,
        contactRadius: clampedR,
      };
    }
  }

  return null;
}

export interface ImpactMomentumTransfer {
  /** Post-collision crane angular velocity after transferring tonnage to the gunship */
  nextCraneAngularVelocity: number;
  /** Torsional kick injected into crane boomFlexVelocity so the 26m jib visibly buckles/shudders */
  boomFlexVelocityKick: number;
  /** Grounded lateral launch / shove speed for the helicopter (m/s) */
  heliLaunchSpeedMs: number;
  /** Vertical velocity component imparted to the helicopter (m/s) */
  heliVerticalVelMs: number;
}

/**
 * Conservation-of-momentum transfer when a 40-ton steel crane boom hits an 8-ton gunship:
 * - Boom visibly decelerates & flexes backward instead of passing effortlessly through the target
 * - Helicopter receives a heavy, grounded lateral/downward clubbing shove (not a baseball home run)
 */
export function computeImpactMomentumTransfer(
  craneAngularVelocity: number,
  hit: BoomSweepHit
): ImpactMomentumTransfer {
  const dirSign =
    Math.abs(craneAngularVelocity) > 0.05
      ? Math.sign(craneAngularVelocity)
      : hit.contactRadius >= 0
        ? 1
        : -1;

  if (hit.isKnockout) {
    // Significant angular momentum drop (~48-55%) + strong opposite torsional recoil on jib
    const retainFactor = hit.isCrushing ? 0.52 : 0.45;
    const nextCraneAngularVelocity = craneAngularVelocity * retainFactor;
    const boomFlexVelocityKick = -dirSign * (hit.isCrushing ? 0.85 : 0.62);
    const heliLaunchSpeedMs = Math.max(22, Math.min(37, hit.closingSpeedMs * 0.88));
    const heliVerticalVelMs = hit.isCrushing ? 0.4 : 1.8;

    return {
      nextCraneAngularVelocity,
      boomFlexVelocityKick,
      heliLaunchSpeedMs,
      heliVerticalVelMs,
    };
  }

  // Glancing scrape or bump into stationary/slow crane boom
  const nextCraneAngularVelocity =
    Math.abs(craneAngularVelocity) > 0.08
      ? craneAngularVelocity * 0.62
      : craneAngularVelocity - dirSign * 0.06;
  const boomFlexVelocityKick = -dirSign * Math.max(0.18, Math.min(0.42, hit.closingSpeedMs * 0.02));
  const heliLaunchSpeedMs = Math.max(9.5, Math.min(15.5, hit.closingSpeedMs * 0.75 + 4.5));
  const heliVerticalVelMs = 0.6;

  return {
    nextCraneAngularVelocity,
    boomFlexVelocityKick,
    heliLaunchSpeedMs,
    heliVerticalVelMs,
  };
}

export interface SolidBoomCollisionParams {
  pivot: Vec3Like;
  boomYaw: number;
  rBack: number; // e.g. -12.6 (rear counterweight)
  rFront: number; // e.g. 26.8 (forward jib tip)
  boomRadius: number;
  mastRadius: number;
  mastMaxY: number;
  prevTargetCenter: Vec3Like;
  targetCenter: Vec3Like;
  targetRadius: number;
}

export interface SolidBoomResolution {
  collided: boolean;
  hitPart: 'boom' | 'mast' | 'none';
  resolvedCenter: Vec3Like;
  normal: Vec3Like;
  contactPoint: Vec3Like;
  penetrationDepth: number;
}

/**
 * Unconditional hard solid collision resolution between the helicopter sphere
 * and the crane's full horizontal beam (forward jib + rear counterweight) + central mast.
 * Runs every frame with zero cooldown so the helicopter NEVER clips through a stationary or slow crane.
 */
export function resolveBoomSolidCollision(params: SolidBoomCollisionParams): SolidBoomResolution {
  const {
    pivot,
    boomYaw,
    rBack,
    rFront,
    boomRadius,
    mastRadius,
    mastMaxY,
    prevTargetCenter,
    targetCenter,
    targetRadius,
  } = params;

  let tx = targetCenter.x;
  let ty = targetCenter.y;
  let tz = targetCenter.z;
  let collided = false;
  let hitPart: 'boom' | 'mast' | 'none' = 'none';
  let outNx = 0;
  let outNy = 0;
  let outNz = 0;
  let contactX = tx;
  let contactY = ty;
  let contactZ = tz;
  let maxPen = 0;

  // 1. Horizontal full boom capsule (rear counterweight rBack .. forward jib tip rFront)
  const fx = -Math.sin(boomYaw);
  const fz = -Math.cos(boomYaw);
  const combinedBoomR = boomRadius + targetRadius;

  const rx = tx - pivot.x;
  const rz = tz - pivot.z;
  const proj = rx * fx + rz * fz;
  const clampedR = Math.max(rBack, Math.min(rFront, proj));

  const cx = pivot.x + fx * clampedR;
  const cy = pivot.y;
  const cz = pivot.z + fz * clampedR;

  let dx = tx - cx;
  let dy = ty - cy;
  let dz = tz - cz;
  const distSq = dx * dx + dy * dy + dz * dz;

  if (distSq < combinedBoomR * combinedBoomR) {
    // Use previous frame side if nearly centered so target is never popped to the far side of the boom
    const dist = Math.sqrt(distSq);
    if (dist < 0.25) {
      dx = prevTargetCenter.x - cx;
      dy = prevTargetCenter.y - cy;
      dz = prevTargetCenter.z - cz;
    }

    // Prefer horizontal push-out when mostly side-on so the heli doesn't warp vertically over the jib
    const horizDist = Math.hypot(dx, dz);
    let nx: number;
    let ny: number;
    let nz: number;
    if (horizDist > 0.15 && Math.abs(dy) < combinedBoomR * 0.72) {
      nx = dx / horizDist;
      ny = dy / Math.max(dist, 0.25) * 0.22;
      nz = dz / horizDist;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;
    } else {
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-4) {
        nx = dx / len;
        ny = dy / len;
        nz = dz / len;
      } else {
        nx = -Math.cos(boomYaw);
        ny = 0;
        nz = Math.sin(boomYaw);
      }
    }

    const pen = combinedBoomR - dist + 0.08;
    tx += nx * pen;
    ty += ny * pen;
    tz += nz * pen;

    collided = true;
    hitPart = 'boom';
    outNx = nx;
    outNy = ny;
    outNz = nz;
    contactX = cx;
    contactY = cy;
    contactZ = cz;
    maxPen = Math.max(maxPen, pen);
  }

  // 2. Central crane tower mast & apex A-frame cylinder
  const combinedMastR = mastRadius + targetRadius;
  if (ty <= mastMaxY + targetRadius) {
    const mx = tx - pivot.x;
    const mz = tz - pivot.z;
    const mDistSq = mx * mx + mz * mz;
    if (mDistSq < combinedMastR * combinedMastR) {
      const mDist = Math.sqrt(mDistSq);
      let nx = 1;
      let nz = 0;
      if (mDist > 1e-4) {
        nx = mx / mDist;
        nz = mz / mDist;
      }
      const pen = combinedMastR - mDist + 0.08;
      tx += nx * pen;
      tz += nz * pen;

      collided = true;
      if (hitPart === 'none') {
        hitPart = 'mast';
        outNx = nx;
        outNy = 0;
        outNz = nz;
        contactX = pivot.x + nx * mastRadius;
        contactY = ty;
        contactZ = pivot.z + nz * mastRadius;
      }
      maxPen = Math.max(maxPen, pen);
    }
  }

  return {
    collided,
    hitPart,
    resolvedCenter: { x: tx, y: ty, z: tz },
    normal: { x: outNx, y: outNy, z: outNz },
    contactPoint: { x: contactX, y: contactY, z: contactZ },
    penetrationDepth: maxPen,
  };
}
