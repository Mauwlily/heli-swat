import { describe, expect, it } from 'vitest';
import { CameraTrauma, Spring1D, expDecayFactor, stepGroundVelocity } from './feelMath';

describe('expDecayFactor', () => {
  it('stays bounded in [0, 1) and is invariant to timestep subdivision', () => {
    expect(expDecayFactor(10, 0)).toBe(0);
    const full = 1 - expDecayFactor(12, 0.1);
    const half = 1 - expDecayFactor(12, 0.05);
    expect(half * half).toBeCloseTo(full, 6);
  });
});

describe('Spring1D', () => {
  it('responds crisply to impulse and settles back to equilibrium without diverging', () => {
    const spring = new Spring1D(260, 22);
    spring.impulse(5);

    let peak = 0;
    for (let i = 0; i < 120; i++) {
      const v = spring.step(1 / 60);
      peak = Math.max(peak, v);
    }

    expect(peak).toBeGreaterThan(0.1);
    expect(peak).toBeLessThan(0.2);
    expect(Math.abs(spring.value)).toBeLessThan(0.01);
    expect(Math.abs(spring.velocity)).toBeLessThan(0.01);
  });
});

describe('CameraTrauma', () => {
  it('decays trauma quadratically and injects micro-jitter during hitstop', () => {
    const cam = new CameraTrauma(2.0);
    cam.addTrauma(0.8);

    const early = cam.sample(1 / 60, 0.5, 0);
    const earlyMag = Math.hypot(early.posX, early.posY, early.posZ) + Math.abs(early.rotRoll);
    expect(earlyMag).toBeGreaterThan(0.01);

    // Let trauma decay completely
    for (let i = 0; i < 60; i++) {
      cam.sample(1 / 60, 1 + i / 60, 0);
    }
    const settled = cam.sample(1 / 60, 2.5, 0);
    expect(settled.posX).toBe(0);
    expect(settled.rotRoll).toBe(0);

    // Hitstop vibration still rattles even with zero trauma
    const vibrating = cam.sample(1 / 60, 2.6, 1.0);
    expect(Math.hypot(vibrating.posX, vibrating.posY) + Math.abs(vibrating.rotRoll)).toBeGreaterThan(0.05);
  });
});

describe('stepGroundVelocity', () => {
  it('snaps to a stop quickly with no wish input and boosts counter-strafing', () => {
    // High stopping friction
    let vx = 10;
    let vz = 0;
    for (let i = 0; i < 20; i++) {
      const next = stepGroundVelocity({ vx, vz, wishX: 0, wishZ: 0, targetSpeed: 8.4, grounded: true, dt: 1 / 60 });
      vx = next.vx;
      vz = next.vz;
    }
    expect(vx).toBeLessThan(0.05);

    // Counter-strafe reversal accelerates faster than cold-start
    const coldStart = stepGroundVelocity({
      vx: 0,
      vz: 0,
      wishX: 1,
      wishZ: 0,
      targetSpeed: 8.4,
      grounded: true,
      dt: 1 / 60,
    });
    const reverseSnap = stepGroundVelocity({
      vx: -8.4,
      vz: 0,
      wishX: 1,
      wishZ: 0,
      targetSpeed: 8.4,
      grounded: true,
      dt: 1 / 60,
    });
    const coldDelta = coldStart.vx;
    const reverseDelta = reverseSnap.vx - -8.4;
    expect(reverseDelta).toBeGreaterThan(coldDelta * 2.2);
  });

  it('preserves excess forward slide-hop momentum while airborne', () => {
    const hopped = stepGroundVelocity({
      vx: 14.5,
      vz: 0,
      wishX: 1,
      wishZ: 0,
      targetSpeed: 8.4,
      grounded: false,
      dt: 1 / 60,
    });
    expect(hopped.vx).toBeGreaterThan(14.0);
  });
});
