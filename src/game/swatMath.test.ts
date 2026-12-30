import { describe, expect, it } from 'vitest';
import {
  BossProgression,
  CRANE_CRUSHING_SPEED_MS,
  CRANE_LETHAL_SPEED_MS,
  CRANE_MAX_NORMAL_SPEED,
  CRANE_MAX_THROTTLE_SPEED,
  checkSweptBoomHit,
  computeImpactMomentumTransfer,
  createInitialCraneSlewState,
  resolveBoomSolidCollision,
  stepCraneSlew,
} from './swatMath';

describe('BossProgression (4-Fuse Loop)', () => {
  it('progresses cleanly through all 4 rocket hits and red fuse pops before reaching wonky state', () => {
    const boss = new BossProgression(4, 100);
    expect(boss.allPopped).toBe(false);
    expect(boss.hasExposedFuse()).toBe(false);

    for (let stage = 0; stage < 4; stage++) {
      const exposedIdx = boss.exposeNextFuse();
      expect(exposedIdx).toBe(stage);
      expect(boss.hasExposedFuse()).toBe(true);
      expect(boss.fuseStates[stage]).toBe('EXPOSED');

      expect(boss.exposeNextFuse()).toBe(-1);

      const hit1 = boss.damageFuse(stage, 40);
      expect(hit1.hit).toBe(true);
      expect(hit1.popped).toBe(false);
      expect(hit1.remainingHp).toBe(60);

      const hit2 = boss.damageFuse(stage, 60);
      expect(hit2.hit).toBe(true);
      expect(hit2.popped).toBe(true);
      expect(boss.fuseStates[stage]).toBe('POPPED');
      expect(boss.hasExposedFuse()).toBe(false);
      expect(hit2.allPopped).toBe(stage === 3);
    }

    expect(boss.poppedCount).toBe(4);
    expect(boss.allPopped).toBe(true);
    expect(boss.exposeNextFuse()).toBe(-1);
  });

  it('ignores damage to armored or already-popped fuses', () => {
    const boss = new BossProgression(4, 100);
    const armoredHit = boss.damageFuse(0, 50);
    expect(armoredHit.hit).toBe(false);
    expect(armoredHit.popped).toBe(false);
  });
});

describe('stepCraneSlew (Grounded Diesel-Hydraulic Inertia)', () => {
  it('builds angular momentum gradually with torsional boom lag and coasts heavily', () => {
    let state = createInitialCraneSlewState(0);

    // Single frame cannot teleport to top speed
    state = stepCraneSlew(state, { slewDir: 1, fullThrottle: false, braking: false, dt: 1 / 60 });
    expect(state.angularVelocity).toBeGreaterThan(0);
    expect(state.angularVelocity).toBeLessThan(0.05);

    // Sustained 2.0s wind-up builds substantial momentum and lags the boom backward
    for (let i = 0; i < 120; i++) {
      state = stepCraneSlew(state, { slewDir: 1, fullThrottle: false, braking: false, dt: 1 / 60 });
    }
    expect(state.angularVelocity).toBeGreaterThan(0.9);
    expect(state.angularVelocity).toBeLessThanOrEqual(CRANE_MAX_NORMAL_SPEED + 0.02);
    expect(state.boomFlex).toBeLessThan(0); // jib lags behind positive CCW acceleration

    // Releasing input preserves heavy coasting momentum (does not snap to zero)
    const speedAtRelease = state.angularVelocity;
    for (let i = 0; i < 30; i++) {
      state = stepCraneSlew(state, { slewDir: 0, fullThrottle: false, braking: false, dt: 1 / 60 });
    }
    expect(state.angularVelocity).toBeGreaterThan(speedAtRelease * 0.72);

    // Engaging mechanical brake arrests rotation decisively and heats brakes
    for (let i = 0; i < 45; i++) {
      state = stepCraneSlew(state, { slewDir: 0, fullThrottle: false, braking: true, dt: 1 / 60 });
    }
    expect(Math.abs(state.angularVelocity)).toBeLessThan(0.05);
    expect(state.brakeHeat).toBeGreaterThan(0.15);
  });

  it('allows full throttle to reach higher top speed and spikes diesel load when reversing inertia', () => {
    let state = createInitialCraneSlewState(0);
    for (let i = 0; i < 180; i++) {
      state = stepCraneSlew(state, { slewDir: 1, fullThrottle: true, braking: false, dt: 1 / 60 });
    }
    expect(state.angularVelocity).toBeGreaterThan(CRANE_MAX_NORMAL_SPEED);
    expect(state.angularVelocity).toBeLessThanOrEqual(CRANE_MAX_THROTTLE_SPEED + 0.02);

    // Reversing against high CCW momentum spikes dieselLoad and takes time to cross zero
    const reversed = stepCraneSlew(state, { slewDir: -1, fullThrottle: false, braking: false, dt: 0.2 });
    expect(reversed.angularVelocity).toBeGreaterThan(0); // still carrying forward inertia
    expect(reversed.angularVelocity).toBeLessThan(state.angularVelocity);
    expect(reversed.dieselLoad).toBeGreaterThan(0.85);
  });
});

describe('checkSweptBoomHit & computeImpactMomentumTransfer (Relative Closing Speed & Mass Transfer)', () => {
  it('rewards head-on counter-swings with higher relative closing speed than overtaking swings', () => {
    // At yaw = 0, boom extends along -Z, positive angularVelocity sweeps toward -X
    const headOn = checkSweptBoomHit({
      pivot: { x: 0, y: 19, z: 0 },
      rMin: -12.6,
      rMax: 26.8,
      boomRadius: 1.65,
      prevYaw: -0.15,
      currYaw: 0.15,
      angularVelocity: 1.15, // ~23 m/s at r = 20m
      targetCenter: { x: 0, y: 19.1, z: -20 },
      targetVelocity: { x: 10.5, y: 0, z: 0 }, // moving +X head-on into -X boom swing
      targetRadius: 4.6,
      lethalSpeedMs: CRANE_LETHAL_SPEED_MS,
      crushingSpeedMs: CRANE_CRUSHING_SPEED_MS,
    });

    const overtaking = checkSweptBoomHit({
      pivot: { x: 0, y: 19, z: 0 },
      rMin: -12.6,
      rMax: 26.8,
      boomRadius: 1.65,
      prevYaw: -0.15,
      currYaw: 0.15,
      angularVelocity: 1.15,
      targetCenter: { x: 0, y: 19.1, z: -20 },
      targetVelocity: { x: -8.0, y: 0, z: 0 }, // moving -X away from boom swing
      targetRadius: 4.6,
      lethalSpeedMs: CRANE_LETHAL_SPEED_MS,
      crushingSpeedMs: CRANE_CRUSHING_SPEED_MS,
    });

    expect(headOn).not.toBeNull();
    expect(overtaking).not.toBeNull();
    expect(headOn!.isKnockout).toBe(true);
    expect(headOn!.isCrushing).toBe(true);
    expect(headOn!.closingSpeedMs).toBeGreaterThan(overtaking!.closingSpeedMs + 15);
    expect(overtaking!.tier).toBe('scrape');
    expect(overtaking!.isKnockout).toBe(false);
    // Grounded impulse is lateral/slightly downward, not skyward pop
    expect(headOn!.impulseDir.y).toBeLessThanOrEqual(0);
  });

  it('catches a helicopter flying into a completely stationary boom as a scrape instead of missing', () => {
    const stationaryHit = checkSweptBoomHit({
      pivot: { x: 0, y: 19, z: 0 },
      rMin: -12.6,
      rMax: 26.8,
      boomRadius: 1.65,
      prevYaw: 0,
      currYaw: 0,
      angularVelocity: 0,
      prevTargetCenter: { x: 8, y: 19.0, z: -19 },
      targetCenter: { x: 2, y: 19.0, z: -19 },
      targetVelocity: { x: -8, y: 0, z: 0 },
      targetRadius: 4.6,
    });

    expect(stationaryHit).not.toBeNull();
    expect(stationaryHit!.tier).toBe('scrape');
    expect(stationaryHit!.isKnockout).toBe(false);
    expect(stationaryHit!.separationNormal.x).toBeGreaterThan(0.5);
  });

  it('decelerates crane boom on knockout (conservation of momentum) and keeps heli launch grounded', () => {
    const hit = checkSweptBoomHit({
      pivot: { x: 0, y: 19, z: 0 },
      rMin: -12.6,
      rMax: 26.8,
      boomRadius: 1.65,
      prevYaw: -0.1,
      currYaw: 0.1,
      angularVelocity: 1.35,
      targetCenter: { x: 0, y: 19.0, z: -22 },
      targetVelocity: { x: 6, y: 0, z: 0 },
      targetRadius: 4.6,
    });
    expect(hit).not.toBeNull();
    expect(hit!.isKnockout).toBe(true);

    const transfer = computeImpactMomentumTransfer(1.35, hit!);
    expect(transfer.nextCraneAngularVelocity).toBeLessThan(1.35 * 0.6);
    expect(transfer.boomFlexVelocityKick).toBeLessThan(-0.4);
    expect(transfer.heliLaunchSpeedMs).toBeGreaterThanOrEqual(22);
    expect(transfer.heliLaunchSpeedMs).toBeLessThanOrEqual(37);
    expect(transfer.heliVerticalVelMs).toBeLessThanOrEqual(2.0);
  });

  it('returns null when helicopter is well outside boom altitude or radius', () => {
    const miss = checkSweptBoomHit({
      pivot: { x: 0, y: 19, z: 0 },
      rMin: -12.6,
      rMax: 26.8,
      boomRadius: 1.65,
      prevYaw: -0.2,
      currYaw: 0.2,
      angularVelocity: 1.2,
      targetCenter: { x: 0, y: 34, z: -20 },
      targetRadius: 4.6,
    });
    expect(miss).toBeNull();
  });
});

describe('resolveBoomSolidCollision (Zero Clipping Against Stationary Crane)', () => {
  it('pushes a helicopter cleanly out of a stationary forward boom on the side it approached from', () => {
    const res = resolveBoomSolidCollision({
      pivot: { x: 0, y: 19.35, z: 0 },
      boomYaw: 0, // forward boom along -Z
      rBack: -12.6,
      rFront: 26.8,
      boomRadius: 1.65,
      mastRadius: 2.6,
      mastMaxY: 25.8,
      prevTargetCenter: { x: 7.5, y: 19.35, z: -18 },
      targetCenter: { x: 0.1, y: 19.35, z: -18 }, // attempted deep clip near centerline
      targetRadius: 4.6,
    });

    expect(res.collided).toBe(true);
    expect(res.hitPart).toBe('boom');
    // Pushed back to the +X side it came from, at least combinedRadius (6.25m) clear
    expect(res.resolvedCenter.x).toBeGreaterThanOrEqual(6.2);
    expect(res.normal.x).toBeGreaterThan(0.8);
  });

  it('also blocks clipping through the rear counterweight boom and central mast', () => {
    const counterRes = resolveBoomSolidCollision({
      pivot: { x: 0, y: 19.35, z: 0 },
      boomYaw: 0, // rear counterweight extends along +Z up to +12.6m
      rBack: -12.6,
      rFront: 26.8,
      boomRadius: 1.65,
      mastRadius: 2.6,
      mastMaxY: 25.8,
      prevTargetCenter: { x: -7, y: 19.35, z: 10 },
      targetCenter: { x: -2.5, y: 19.35, z: 10 },
      targetRadius: 4.6,
    });
    expect(counterRes.collided).toBe(true);
    expect(counterRes.hitPart).toBe('boom');
    expect(counterRes.resolvedCenter.x).toBeLessThanOrEqual(-6.2);

    const mastRes = resolveBoomSolidCollision({
      pivot: { x: 0, y: 19.35, z: 0 },
      boomYaw: 0,
      rBack: -12.6,
      rFront: 26.8,
      boomRadius: 1.65,
      mastRadius: 2.6,
      mastMaxY: 25.8,
      prevTargetCenter: { x: 8, y: 10, z: 0 },
      targetCenter: { x: 4.5, y: 10, z: 0 },
      targetRadius: 4.6,
    });
    expect(mastRes.collided).toBe(true);
    expect(mastRes.hitPart).toBe('mast');
    expect(mastRes.resolvedCenter.x).toBeGreaterThanOrEqual(7.2);
  });
});
