/**
 * Pure, frame-rate-independent game feel math helpers:
 * - Exponential damping factor
 * - Sub-stepped damped harmonic 1D spring (recoil, landing dip, tube kick, FOV punch)
 * - Harmonic CameraTrauma (positional + rotational trauma, directional kicks, hitstop vibration)
 * - Crisp ground/air horizontal movement with counter-strafe snap & slide-hop preservation
 */

export function expDecayFactor(rate: number, dt: number): number {
  if (dt <= 0 || rate <= 0) return 0;
  return 1 - Math.exp(-rate * dt);
}

export class Spring1D {
  public value = 0;
  public velocity = 0;
  public readonly stiffness: number;
  public readonly damping: number;

  constructor(stiffness = 180, damping = 18) {
    this.stiffness = stiffness;
    this.damping = damping;
  }

  public impulse(deltaVelocity: number): void {
    this.velocity += deltaVelocity;
  }

  public reset(): void {
    this.value = 0;
    this.velocity = 0;
  }

  public step(dt: number, target = 0): number {
    if (dt <= 0) return this.value;
    // Sub-step to keep stiff springs rock-solid even at low frame rates
    const maxStep = 1 / 120;
    let remaining = Math.min(dt, 0.1);
    while (remaining > 0) {
      const h = Math.min(remaining, maxStep);
      const force = (target - this.value) * this.stiffness - this.velocity * this.damping;
      this.velocity += force * h;
      this.value += this.velocity * h;
      remaining -= h;
    }
    if (Math.abs(this.value - target) < 1e-4 && Math.abs(this.velocity) < 1e-4) {
      this.value = target;
      this.velocity = 0;
    }
    return this.value;
  }
}

export interface TraumaSample {
  posX: number;
  posY: number;
  posZ: number;
  rotPitch: number;
  rotYaw: number;
  rotRoll: number;
}

export class CameraTrauma {
  public trauma = 0;
  public readonly decayRate: number;

  private kickX = 0;
  private kickY = 0;
  private kickZ = 0;
  private jitterPhase = 0;

  constructor(decayRate = 1.85) {
    this.decayRate = decayRate;
  }

  public reset(): void {
    this.trauma = 0;
    this.kickX = 0;
    this.kickY = 0;
    this.kickZ = 0;
    this.jitterPhase = 0;
  }

  public addTrauma(amount: number, cap = 1.0): void {
    if (amount <= 0) return;
    this.trauma = Math.min(cap, Math.max(this.trauma, this.trauma + amount));
  }

  public setMinTrauma(level: number, cap = 1.0): void {
    this.trauma = Math.min(cap, Math.max(this.trauma, level));
  }

  public addDirectionalKick(x: number, y: number, z: number): void {
    this.kickX = Math.max(-0.55, Math.min(0.55, this.kickX + x));
    this.kickY = Math.max(-0.55, Math.min(0.55, this.kickY + y));
    this.kickZ = Math.max(-0.55, Math.min(0.55, this.kickZ + z));
  }

  public sample(rawDt: number, timeSec: number, hitstopJitter = 0): TraumaSample {
    const dt = Math.max(0, rawDt);
    this.trauma = Math.max(0, this.trauma - this.decayRate * dt);

    const kickDecay = expDecayFactor(14, dt);
    this.kickX += (0 - this.kickX) * kickDecay;
    this.kickY += (0 - this.kickY) * kickDecay;
    this.kickZ += (0 - this.kickZ) * kickDecay;

    const mag = this.trauma * this.trauma;

    // Multi-frequency harmonic wave (smooth, weighty feel vs harsh white noise)
    const n1 = Math.sin(timeSec * 37.3) * 0.62 + Math.cos(timeSec * 61.7) * 0.38;
    const n2 = Math.cos(timeSec * 43.1 + 1.1) * 0.64 + Math.sin(timeSec * 73.9) * 0.36;
    const n3 = Math.sin(timeSec * 29.9 + 2.4) * 0.65 + Math.cos(timeSec * 53.3) * 0.35;
    const r1 = Math.sin(timeSec * 47.7 + 0.7) * 0.6 + Math.cos(timeSec * 79.1) * 0.4;
    const r2 = Math.cos(timeSec * 41.3 + 2.1) * 0.6 + Math.sin(timeSec * 67.7) * 0.4;
    const r3 = Math.sin(timeSec * 33.7 + 3.5) * 0.65 + Math.cos(timeSec * 59.9) * 0.35;

    let jitX = 0;
    let jitY = 0;
    let jitRoll = 0;
    if (hitstopJitter > 0) {
      this.jitterPhase += dt * 165;
      jitX = Math.sin(this.jitterPhase) * hitstopJitter * 0.22;
      jitY = Math.cos(this.jitterPhase * 1.37) * hitstopJitter * 0.2;
      jitRoll = Math.sin(this.jitterPhase * 1.71) * hitstopJitter * 0.022;
    }

    return {
      posX: n1 * mag * 0.38 + this.kickX + jitX,
      posY: n2 * mag * 0.34 + this.kickY + jitY,
      posZ: n3 * mag * 0.28 + this.kickZ,
      rotPitch: r1 * mag * 0.048,
      rotYaw: r2 * mag * 0.036,
      rotRoll: r3 * mag * 0.062 + jitRoll,
    };
  }
}

export interface HorizontalVelocityInput {
  vx: number;
  vz: number;
  wishX: number;
  wishZ: number;
  targetSpeed: number;
  grounded: boolean;
  dt: number;
}

export interface HorizontalVelocityOutput {
  vx: number;
  vz: number;
}

/**
 * Crisp, frame-rate-independent FPS ground & air velocity step:
 * - High stopping friction when releasing keys (no skating)
 * - Counter-strafe boost when reversing direction (tight peeking behind cover)
 * - Air steering preserves excess momentum from slide-hops when moving forward
 */
export function stepGroundVelocity(input: HorizontalVelocityInput): HorizontalVelocityOutput {
  const { vx, vz, wishX, wishZ, targetSpeed, grounded, dt } = input;
  if (dt <= 0) return { vx, vz };

  const wishLen = Math.hypot(wishX, wishZ);
  const currSpeed = Math.hypot(vx, vz);

  if (grounded) {
    if (wishLen < 0.001) {
      const f = expDecayFactor(18, dt);
      const nextVx = vx * (1 - f);
      const nextVz = vz * (1 - f);
      if (Math.hypot(nextVx, nextVz) < 0.04) {
        return { vx: 0, vz: 0 };
      }
      return { vx: nextVx, vz: nextVz };
    }

    const nx = wishX / wishLen;
    const nz = wishZ / wishLen;
    const goalVx = nx * targetSpeed;
    const goalVz = nz * targetSpeed;

    // Counter-strafe snap when reversing or sharply cutting direction
    let accelRate = 24;
    if (currSpeed > 0.5) {
      const dot = (vx * nx + vz * nz) / currSpeed;
      if (dot < 0.15) {
        accelRate = 38;
      }
    }

    const f = expDecayFactor(accelRate, dt);
    return {
      vx: vx + (goalVx - vx) * f,
      vz: vz + (goalVz - vz) * f,
    };
  }

  // Airborne steering
  if (wishLen < 0.001) {
    const airDrag = expDecayFactor(0.9, dt);
    return {
      vx: vx * (1 - airDrag),
      vz: vz * (1 - airDrag),
    };
  }

  const nx = wishX / wishLen;
  const nz = wishZ / wishLen;
  const effectiveSpeed =
    currSpeed > targetSpeed && (vx * nx + vz * nz) / Math.max(currSpeed, 0.001) > 0.35
      ? currSpeed
      : targetSpeed;
  const goalVx = nx * effectiveSpeed;
  const goalVz = nz * effectiveSpeed;
  const f = expDecayFactor(7.2, dt);

  return {
    vx: vx + (goalVx - vx) * f,
    vz: vz + (goalVz - vz) * f,
  };
}
