import { describe, expect, it } from 'vitest';
import {
  BossProgression,
  CRANE_KNOCKOUT_SPEED_MS,
  CRANE_OVERDRIVE_SPEED_MS,
  checkSweptBoomHit,
  computeCraneSwatRelease,
} from './swatMath';

describe('BossProgression (4-Fuse Loop)', () => {
  it('progresses cleanly through all 4 rocket hits and red fuse pops before reaching wonky state', () => {
    const boss = new BossProgression(4, 100);
    expect(boss.allPopped).toBe(false);
    expect(boss.hasExposedFuse()).toBe(false);

    for (let stage = 0; stage < 4; stage++) {
      // Rocket hits heli -> detaches belly plate & exposes red fuse
      const exposedIdx = boss.exposeNextFuse();
      expect(exposedIdx).toBe(stage);
      expect(boss.hasExposedFuse()).toBe(true);
      expect(boss.fuseStates[stage]).toBe('EXPOSED');

      // A second rocket hit while a fuse is already exposed should not skip ahead
      expect(boss.exposeNextFuse()).toBe(-1);

      // Partial damage keeps fuse exposed
      const hit1 = boss.damageFuse(stage, 40);
      expect(hit1.hit).toBe(true);
      expect(hit1.popped).toBe(false);
      expect(hit1.remainingHp).toBe(60);

      // Finishing shots pop the fuse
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

describe('checkSweptBoomHit (Tower Crane Swat Physics)', () => {
  it('detects a high-velocity power swing without tunneling across large angular steps', () => {
    // Heli hovers at (0, 19.2, -20) (yaw = 0 direction)
    // Boom sweeps quickly from yaw = -0.45 rad to +0.45 rad in a single frame
    const hit = checkSweptBoomHit({
      pivot: { x: 0, y: 19, z: 0 },
      rMin: 8.5,
      rMax: 26.8,
      boomRadius: 1.65,
      prevYaw: -0.45,
      currYaw: 0.45,
      angularVelocity: 3.8,
      targetCenter: { x: 0, y: 19.2, z: -20 },
      targetRadius: 4.7,
      knockoutSpeedMs: 22,
    });

    expect(hit).not.toBeNull();
    expect(hit!.hit).toBe(true);
    expect(hit!.isKnockout).toBe(true);
    expect(hit!.impactSpeedMs).toBeGreaterThan(50);
    expect(hit!.impactSpeedKmh).toBeGreaterThan(180);
  });

  it('classifies a slow grazing bump as non-knockout', () => {
    const hit = checkSweptBoomHit({
      pivot: { x: 0, y: 19, z: 0 },
      rMin: 8.5,
      rMax: 26.8,
      boomRadius: 1.65,
      prevYaw: -0.08,
      currYaw: 0.08,
      angularVelocity: 0.6,
      targetCenter: { x: 0, y: 19.0, z: -18 },
      targetRadius: 4.7,
      knockoutSpeedMs: 22,
    });

    expect(hit).not.toBeNull();
    expect(hit!.isKnockout).toBe(false);
  });

  it('returns null when helicopter is outside boom altitude or radius', () => {
    const miss = checkSweptBoomHit({
      pivot: { x: 0, y: 19, z: 0 },
      rMin: 8.5,
      rMax: 26.8,
      boomRadius: 1.65,
      prevYaw: -0.5,
      currYaw: 0.5,
      angularVelocity: 4.0,
      targetCenter: { x: 0, y: 34, z: -20 },
      targetRadius: 4.7,
    });
    expect(miss).toBeNull();
  });

  it('gates swat release tiers cleanly across graze (<50%), knockout (50–89%), and overdrive (90–100%)', () => {
    const tap = computeCraneSwatRelease(0);
    const under = computeCraneSwatRelease(0.45);
    const ko = computeCraneSwatRelease(0.5);
    const highKo = computeCraneSwatRelease(0.85);
    const overdrive = computeCraneSwatRelease(0.95);

    expect(tap.tier).toBe('graze');
    expect(under.tier).toBe('graze');
    // Even at max boom tip (26m), undercharged graze stays below knockout speed
    expect(under.angularSpeed * 26).toBeLessThan(CRANE_KNOCKOUT_SPEED_MS);

    expect(ko.tier).toBe('knockout');
    expect(highKo.tier).toBe('knockout');
    // At inner wonky orbit radius (16m), 50% knockout reliably clears threshold
    expect(ko.angularSpeed * 16).toBeGreaterThanOrEqual(CRANE_KNOCKOUT_SPEED_MS);

    expect(overdrive.tier).toBe('overdrive');
    expect(overdrive.angularSpeed * 19).toBeGreaterThanOrEqual(CRANE_OVERDRIVE_SPEED_MS);

    const megaHit = checkSweptBoomHit({
      pivot: { x: 0, y: 19, z: 0 },
      rMin: 8.5,
      rMax: 26.8,
      boomRadius: 1.65,
      prevYaw: -0.45,
      currYaw: 0.45,
      angularVelocity: overdrive.angularSpeed,
      targetCenter: { x: 0, y: 19.2, z: -20 },
      targetRadius: 4.7,
      knockoutSpeedMs: CRANE_KNOCKOUT_SPEED_MS,
      overdriveSpeedMs: CRANE_OVERDRIVE_SPEED_MS,
    });
    expect(megaHit).not.toBeNull();
    expect(megaHit!.isKnockout).toBe(true);
    expect(megaHit!.isOverdrive).toBe(true);
  });
});
