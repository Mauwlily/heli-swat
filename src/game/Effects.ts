import * as THREE from 'three';

interface Particle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  rotVel: THREE.Vector3;
  life: number;
  maxLife: number;
  gravity: number;
  startScale: number;
  endScale: number;
  material: THREE.MeshBasicMaterial;
}

interface Tracer {
  line: THREE.Line;
  material: THREE.LineBasicMaterial;
  life: number;
  maxLife: number;
}

interface Shockwave {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
  maxScale: number;
}

interface FallingDebris {
  mesh: THREE.Object3D;
  vel: THREE.Vector3;
  rotVel: THREE.Vector3;
  life: number;
  bounces: number;
  settled: boolean;
}

export class EffectsManager {
  private readonly scene: THREE.Scene;
  private readonly particles: Particle[] = [];
  private readonly tracers: Tracer[] = [];
  private readonly shockwaves: Shockwave[] = [];
  private readonly debris: FallingDebris[] = [];

  private readonly cubeGeo = new THREE.BoxGeometry(1, 1, 1);
  private readonly ringGeo = new THREE.RingGeometry(0.72, 1.0, 28);

  constructor(scene: THREE.Scene) {
    this.scene = scene;
  }

  public clear(): void {
    for (const p of this.particles) {
      this.scene.remove(p.mesh);
      p.material.dispose();
    }
    this.particles.length = 0;

    for (const t of this.tracers) {
      this.scene.remove(t.line);
      t.line.geometry.dispose();
      t.material.dispose();
    }
    this.tracers.length = 0;

    for (const s of this.shockwaves) {
      this.scene.remove(s.mesh);
      s.material.dispose();
    }
    this.shockwaves.length = 0;

    for (const d of this.debris) {
      this.scene.remove(d.mesh);
    }
    this.debris.length = 0;
  }

  public spawnTracer(start: THREE.Vector3, end: THREE.Vector3, color = 0xffdf7a, duration = 0.065): void {
    const geo = new THREE.BufferGeometry().setFromPoints([start.clone(), end.clone()]);
    const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95 });
    const line = new THREE.Line(geo, mat);
    this.scene.add(line);
    this.tracers.push({ line, material: mat, life: duration, maxLife: duration });
  }

  public spawnSparks(pos: THREE.Vector3, count: number, color = 0xffc857, speed = 12): void {
    for (let i = 0; i < count; i++) {
      if (this.particles.length > 340) break;
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1 });
      const mesh = new THREE.Mesh(this.cubeGeo, mat);
      mesh.position.copy(pos);
      const scale = 0.08 + Math.random() * 0.14;
      mesh.scale.setScalar(scale);
      this.scene.add(mesh);

      const dir = new THREE.Vector3(
        (Math.random() - 0.5) * 2,
        Math.random() * 1.4 - 0.2,
        (Math.random() - 0.5) * 2
      ).normalize();
      const vel = dir.multiplyScalar(speed * (0.4 + Math.random() * 0.9));

      this.particles.push({
        mesh,
        vel,
        rotVel: new THREE.Vector3(Math.random() * 10, Math.random() * 10, Math.random() * 10),
        life: 0.25 + Math.random() * 0.35,
        maxLife: 0.55,
        gravity: 22,
        startScale: scale,
        endScale: 0.01,
        material: mat,
      });
    }
  }

  public spawnSmoke(pos: THREE.Vector3, color = 0x2a2d35, scale = 0.8, riseSpeed = 2.6, life = 1.2): void {
    if (this.particles.length > 340) return;
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.72 });
    const mesh = new THREE.Mesh(this.cubeGeo, mat);
    mesh.position.copy(pos);
    mesh.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
    mesh.scale.setScalar(scale);
    this.scene.add(mesh);

    this.particles.push({
      mesh,
      vel: new THREE.Vector3(
        (Math.random() - 0.5) * 1.6,
        riseSpeed + Math.random() * 1.2,
        (Math.random() - 0.5) * 1.6
      ),
      rotVel: new THREE.Vector3((Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2),
      life,
      maxLife: life,
      gravity: -0.6,
      startScale: scale,
      endScale: scale * 2.6,
      material: mat,
    });
  }

  public spawnShockwave(pos: THREE.Vector3, maxScale: number, color = 0xffa63b, duration = 0.45): void {
    const mat = new THREE.MeshBasicMaterial({
      color,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.ringGeo, mat);
    mesh.position.copy(pos);
    mesh.rotation.x = -Math.PI / 2;
    mesh.scale.setScalar(0.5);
    this.scene.add(mesh);
    this.shockwaves.push({ mesh, material: mat, life: duration, maxLife: duration, maxScale });
  }

  public spawnExplosion(pos: THREE.Vector3, intensity = 1.0): void {
    const fireCount = Math.round(16 * intensity);
    const sparkCount = Math.round(24 * intensity);

    this.spawnShockwave(pos, 7 * intensity, 0xff9f38, 0.45);
    this.spawnSparks(pos, sparkCount, 0xffd26b, 16 * intensity);

    for (let i = 0; i < fireCount; i++) {
      if (this.particles.length > 340) break;
      const isCore = i % 3 === 0;
      const mat = new THREE.MeshBasicMaterial({
        color: isCore ? 0xfff0b3 : i % 2 === 0 ? 0xff6b1a : 0x292b33,
        transparent: true,
        opacity: 0.92,
      });
      const mesh = new THREE.Mesh(this.cubeGeo, mat);
      mesh.position.copy(pos).add(
        new THREE.Vector3(
          (Math.random() - 0.5) * 1.4 * intensity,
          (Math.random() - 0.5) * 1.4 * intensity,
          (Math.random() - 0.5) * 1.4 * intensity
        )
      );
      const startScale = (0.7 + Math.random() * 1.1) * intensity;
      mesh.scale.setScalar(startScale);
      this.scene.add(mesh);

      const vel = new THREE.Vector3(
        (Math.random() - 0.5) * 11 * intensity,
        (2 + Math.random() * 9) * intensity,
        (Math.random() - 0.5) * 11 * intensity
      );
      const maxLife = 0.55 + Math.random() * 0.65;
      this.particles.push({
        mesh,
        vel,
        rotVel: new THREE.Vector3(Math.random() * 4, Math.random() * 4, Math.random() * 4),
        life: maxLife,
        maxLife,
        gravity: 3.5,
        startScale,
        endScale: startScale * 2.4,
        material: mat,
      });
    }
  }

  public spawnSwatImpact(pos: THREE.Vector3, impulseDir: THREE.Vector3): void {
    this.spawnShockwave(pos, 16, 0xffe296, 0.55);
    this.spawnSparks(pos, 75, 0xffd066, 26);
    this.spawnSparks(pos, 35, 0xff5a1f, 20);
    this.spawnExplosion(pos, 1.35);

    // Spawn 2 sheared spinning rotor blades flying off
    for (let i = 0; i < 2; i++) {
      const bladeMat = new THREE.MeshStandardMaterial({ color: 0x22262e, metalness: 0.7, roughness: 0.35 });
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.08, 4.8), bladeMat);
      blade.position.copy(pos);
      const vel = impulseDir
        .clone()
        .multiplyScalar(14 + Math.random() * 12)
        .add(new THREE.Vector3((Math.random() - 0.5) * 14, 7 + Math.random() * 7, (Math.random() - 0.5) * 14));
      this.addFallingDebris(blade, vel, new THREE.Vector3(6, 18 * (i === 0 ? 1 : -1), 8), 8);
    }
  }

  /**
   * Takes ownership of a detached world-space mesh (e.g., helicopter belly armor plate)
   * and simulates it tumbling down and bouncing across the dockyard.
   */
  public addFallingDebris(
    mesh: THREE.Object3D,
    vel: THREE.Vector3,
    rotVel: THREE.Vector3,
    life = 14
  ): void {
    this.scene.add(mesh);
    this.debris.push({
      mesh,
      vel: vel.clone(),
      rotVel: rotVel.clone(),
      life,
      bounces: 0,
      settled: false,
    });
  }

  public update(dt: number): void {
    // Update particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.scene.remove(p.mesh);
        p.material.dispose();
        this.particles.splice(i, 1);
        continue;
      }
      p.vel.y -= p.gravity * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      p.mesh.rotation.x += p.rotVel.x * dt;
      p.mesh.rotation.y += p.rotVel.y * dt;
      p.mesh.rotation.z += p.rotVel.z * dt;

      const t = 1 - p.life / p.maxLife;
      const s = THREE.MathUtils.lerp(p.startScale, p.endScale, t);
      p.mesh.scale.setScalar(Math.max(0.01, s));
      p.material.opacity = Math.max(0, 1 - t);
    }

    // Update tracers
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const tr = this.tracers[i];
      tr.life -= dt;
      if (tr.life <= 0) {
        this.scene.remove(tr.line);
        tr.line.geometry.dispose();
        tr.material.dispose();
        this.tracers.splice(i, 1);
        continue;
      }
      tr.material.opacity = tr.life / tr.maxLife;
    }

    // Update shockwaves
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.life -= dt;
      if (sw.life <= 0) {
        this.scene.remove(sw.mesh);
        sw.material.dispose();
        this.shockwaves.splice(i, 1);
        continue;
      }
      const t = 1 - sw.life / sw.maxLife;
      const eased = 1 - Math.pow(1 - t, 3);
      sw.mesh.scale.setScalar(0.5 + sw.maxScale * eased);
      sw.material.opacity = (1 - t) * 0.85;
    }

    // Update falling debris (belly armor plates & sheared blades)
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.life -= dt;
      if (d.life <= 0) {
        this.scene.remove(d.mesh);
        this.debris.splice(i, 1);
        continue;
      }
      if (!d.settled) {
        d.vel.y -= 24 * dt;
        d.mesh.position.addScaledVector(d.vel, dt);
        d.mesh.rotation.x += d.rotVel.x * dt;
        d.mesh.rotation.y += d.rotVel.y * dt;
        d.mesh.rotation.z += d.rotVel.z * dt;

        if (d.mesh.position.y <= 0.28) {
          d.mesh.position.y = 0.28;
          if (Math.abs(d.vel.y) > 2.8 && d.bounces < 3) {
            d.vel.y = -d.vel.y * 0.36;
            d.vel.x *= 0.62;
            d.vel.z *= 0.62;
            d.rotVel.multiplyScalar(0.55);
            d.bounces++;
            this.spawnSparks(d.mesh.position, 10, 0xffc14d, 7);
          } else {
            d.settled = true;
            d.vel.set(0, 0, 0);
            d.rotVel.set(0, 0, 0);
          }
        }
      }
    }
  }
}
