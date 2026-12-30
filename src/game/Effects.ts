import * as THREE from 'three';
import type { DockyardSprites } from './Textures';

interface SpriteParticle {
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
  vel: THREE.Vector3;
  rotSpeed: number;
  life: number;
  maxLife: number;
  gravity: number;
  drag: number;
  startScale: number;
  endScale: number;
  startOpacity: number;
  colorStart: THREE.Color;
  colorEnd: THREE.Color;
  fadeInFrac: number;
}

interface SparkStreak {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  gravity: number;
  baseWidth: number;
  bounces: number;
}

interface TracerBolt {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
}

interface Shockwave {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
  startScale: number;
  maxScale: number;
}

interface BlastDome {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  life: number;
  maxLife: number;
  maxScale: number;
}

interface FlashLightSlot {
  light: THREE.PointLight;
  life: number;
  maxLife: number;
  peakIntensity: number;
}

interface FirePool {
  group: THREE.Group;
  position: THREE.Vector3;
  radius: number;
  intensity: number;
  spawnTimer: number;
  light: THREE.PointLight;
  age: number;
}

export interface DebrisOptions {
  smokeTrail?: boolean;
  fireTrail?: boolean;
  drag?: number;
  restitution?: number;
  onBounce?: (pos: THREE.Vector3) => void;
}

interface FallingDebris {
  mesh: THREE.Object3D;
  vel: THREE.Vector3;
  rotVel: THREE.Vector3;
  life: number;
  bounces: number;
  settled: boolean;
  smokeTrail: boolean;
  fireTrail: boolean;
  drag: number;
  restitution: number;
  trailTimer: number;
  onBounce?: (pos: THREE.Vector3) => void;
}

const BLAST_DOME_VERT = `
  varying vec3 vNormal;
  varying vec3 vViewPos;
  void main() {
    vNormal = normalize(normalMatrix * normal);
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewPos = -mvPos.xyz;
    gl_Position = projectionMatrix * mvPos;
  }
`;

const BLAST_DOME_FRAG = `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec3 vNormal;
  varying vec3 vViewPos;
  void main() {
    float nLen = length(vNormal);
    float vLen = length(vViewPos);
    vec3 N = nLen > 1e-5 ? vNormal / nLen : vec3(0.0, 1.0, 0.0);
    vec3 V = vLen > 1e-5 ? vViewPos / vLen : vec3(0.0, 0.0, 1.0);
    float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);
    float fresnel = pow(max(1.0 - ndotv, 1e-4), 2.2);
    float alpha = clamp(fresnel * uOpacity, 0.0, 1.0);
    gl_FragColor = vec4(uColor * (1.2 + fresnel * 1.4), alpha);
  }
`;

const MAX_SPRITES = 560;
const MAX_SPARKS = 240;

export class EffectsManager {
  private readonly scene: THREE.Scene;
  private readonly sprites: DockyardSprites;

  private readonly spriteParticles: SpriteParticle[] = [];
  private readonly sparks: SparkStreak[] = [];
  private readonly tracers: TracerBolt[] = [];
  private readonly shockwaves: Shockwave[] = [];
  private readonly domes: BlastDome[] = [];
  private readonly debris: FallingDebris[] = [];
  private readonly decals: THREE.Mesh[] = [];
  private readonly firePools: FirePool[] = [];
  private readonly lightPool: FlashLightSlot[] = [];

  private readonly tracerGeo = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true);
  private readonly sparkGeo = new THREE.PlaneGeometry(1, 1);
  private readonly ringGeo = new THREE.RingGeometry(0.68, 1.0, 42);
  private readonly domeGeo = new THREE.SphereGeometry(1, 24, 16);
  private readonly decalGeo = new THREE.PlaneGeometry(1, 1);
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);
  private readonly rightAxis = new THREE.Vector3(1, 0, 0);

  constructor(scene: THREE.Scene, sprites: DockyardSprites) {
    this.scene = scene;
    this.sprites = sprites;

    // Pre-allocate dynamic explosion point lights so blasts illuminate surrounding cover & puddles
    for (let i = 0; i < 4; i++) {
      const light = new THREE.PointLight(0xffa23a, 0, 56, 1.45);
      light.position.set(0, -100, 0);
      scene.add(light);
      this.lightPool.push({ light, life: 0, maxLife: 1, peakIntensity: 0 });
    }
  }

  public clear(): void {
    for (const p of this.spriteParticles) {
      this.scene.remove(p.sprite);
      p.material.dispose();
    }
    this.spriteParticles.length = 0;

    for (const s of this.sparks) {
      this.scene.remove(s.mesh);
      s.material.dispose();
    }
    this.sparks.length = 0;

    for (const t of this.tracers) {
      this.scene.remove(t.mesh);
      t.material.dispose();
    }
    this.tracers.length = 0;

    for (const sw of this.shockwaves) {
      this.scene.remove(sw.mesh);
      sw.material.dispose();
    }
    this.shockwaves.length = 0;

    for (const d of this.domes) {
      this.scene.remove(d.mesh);
      d.material.dispose();
    }
    this.domes.length = 0;

    for (const d of this.debris) {
      this.scene.remove(d.mesh);
    }
    this.debris.length = 0;

    for (const dc of this.decals) {
      this.scene.remove(dc);
      (dc.material as THREE.Material).dispose();
    }
    this.decals.length = 0;

    for (const fp of this.firePools) {
      this.scene.remove(fp.group);
    }
    this.firePools.length = 0;

    for (const slot of this.lightPool) {
      slot.life = 0;
      slot.light.intensity = 0;
    }
  }

  public spawnFlashLight(
    pos: THREE.Vector3,
    color = 0xffa642,
    intensity = 18,
    duration = 0.45,
    distance = 54
  ): void {
    // Pick dead slot or the slot with least remaining life
    let chosen = this.lightPool[0];
    for (const slot of this.lightPool) {
      if (slot.life <= 0) {
        chosen = slot;
        break;
      }
      if (slot.life < chosen.life) {
        chosen = slot;
      }
    }
    chosen.light.position.copy(pos);
    chosen.light.color.setHex(color);
    chosen.light.distance = distance;
    chosen.light.intensity = intensity;
    chosen.peakIntensity = intensity;
    chosen.life = duration;
    chosen.maxLife = duration;
  }

  private pushSprite(opts: {
    pos: THREE.Vector3;
    vel: THREE.Vector3;
    texture: THREE.CanvasTexture;
    additive?: boolean;
    startScale: number;
    endScale: number;
    life: number;
    gravity?: number;
    drag?: number;
    colorStart: number;
    colorEnd: number;
    startOpacity?: number;
    rotSpeed?: number;
    fadeInFrac?: number;
  }): void {
    if (this.spriteParticles.length >= MAX_SPRITES) return;
    const mat = new THREE.SpriteMaterial({
      map: opts.texture,
      color: opts.colorStart,
      transparent: true,
      opacity: opts.startOpacity ?? 0.9,
      depthWrite: false,
      blending: opts.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    mat.rotation = Math.random() * Math.PI * 2;
    const sprite = new THREE.Sprite(mat);
    sprite.position.copy(opts.pos);
    sprite.scale.setScalar(opts.startScale);
    this.scene.add(sprite);

    this.spriteParticles.push({
      sprite,
      material: mat,
      vel: opts.vel,
      rotSpeed: opts.rotSpeed ?? (Math.random() - 0.5) * 2.2,
      life: opts.life,
      maxLife: opts.life,
      gravity: opts.gravity ?? 0,
      drag: opts.drag ?? 0.5,
      startScale: opts.startScale,
      endScale: opts.endScale,
      startOpacity: opts.startOpacity ?? 0.9,
      colorStart: new THREE.Color(opts.colorStart),
      colorEnd: new THREE.Color(opts.colorEnd),
      fadeInFrac: opts.fadeInFrac ?? 0.1,
    });
  }

  public spawnTracer(
    start: THREE.Vector3,
    end: THREE.Vector3,
    color = 0xffdf7a,
    duration = 0.065,
    thickness = 0.048
  ): void {
    const delta = this.tmpVec.subVectors(end, start);
    const len = delta.length();
    if (len < 0.05) return;

    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.tracerGeo, mat);
    mesh.position.addVectors(start, end).multiplyScalar(0.5);
    mesh.scale.set(thickness, len, thickness);
    this.tmpQuat.setFromUnitVectors(this.upAxis, delta.normalize());
    mesh.quaternion.copy(this.tmpQuat);
    this.scene.add(mesh);
    this.tracers.push({ mesh, material: mat, life: duration, maxLife: duration });
  }

  public spawnMuzzleFlare(pos: THREE.Vector3, scale = 0.75, color = 0xffd784, duration = 0.08): void {
    this.pushSprite({
      pos: pos.clone(),
      vel: new THREE.Vector3(),
      texture: this.sprites.flare,
      additive: true,
      startScale: scale,
      endScale: scale * 1.65,
      life: duration,
      colorStart: 0xfff6dc,
      colorEnd: color,
      startOpacity: 0.95,
      fadeInFrac: 0.05,
    });
  }

  public spawnSparks(pos: THREE.Vector3, count: number, color = 0xffc857, speed = 12): void {
    for (let i = 0; i < count; i++) {
      if (this.sparks.length >= MAX_SPARKS) break;
      const mat = new THREE.MeshBasicMaterial({
        map: this.sprites.sparkStreak,
        color,
        transparent: true,
        opacity: 1,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.sparkGeo, mat);
      mesh.position.copy(pos);
      const dir = new THREE.Vector3(
        (Math.random() - 0.5) * 2,
        Math.random() * 1.4 - 0.18,
        (Math.random() - 0.5) * 2
      ).normalize();
      const vel = dir.multiplyScalar(speed * (0.42 + Math.random() * 0.95));
      const baseWidth = 0.08 + Math.random() * 0.12;
      mesh.scale.set(0.5, baseWidth, 1);
      this.scene.add(mesh);

      const maxLife = 0.28 + Math.random() * 0.42;
      this.sparks.push({
        mesh,
        material: mat,
        vel,
        life: maxLife,
        maxLife,
        gravity: 24,
        baseWidth,
        bounces: 0,
      });
    }
  }

  public spawnDirectedSparks(
    pos: THREE.Vector3,
    dir: THREE.Vector3,
    spread: number,
    count: number,
    color = 0xffd778,
    speed = 24
  ): void {
    const baseDir = dir.clone().normalize();
    for (let i = 0; i < count; i++) {
      if (this.sparks.length >= MAX_SPARKS) break;
      const mat = new THREE.MeshBasicMaterial({
        map: this.sprites.sparkStreak,
        color: i % 4 === 0 ? 0xfff6d8 : color,
        transparent: true,
        opacity: 1,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.sparkGeo, mat);
      mesh.position.copy(pos);
      const vDir = baseDir
        .clone()
        .add(
          new THREE.Vector3(
            (Math.random() - 0.5) * spread,
            (Math.random() - 0.5) * spread + 0.18,
            (Math.random() - 0.5) * spread
          )
        )
        .normalize();
      const vel = vDir.multiplyScalar(speed * (0.45 + Math.random() * 0.85));
      const baseWidth = 0.11 + Math.random() * 0.16;
      mesh.scale.set(0.8, baseWidth, 1);
      this.scene.add(mesh);

      const maxLife = 0.42 + Math.random() * 0.58;
      this.sparks.push({
        mesh,
        material: mat,
        vel,
        life: maxLife,
        maxLife,
        gravity: 22,
        baseWidth,
        bounces: 0,
      });
    }
  }

  public spawnSmoke(
    pos: THREE.Vector3,
    color = 0x262932,
    scale = 1.4,
    riseSpeed = 2.6,
    life = 1.45,
    additive = false
  ): void {
    this.pushSprite({
      pos: pos.clone().add(
        new THREE.Vector3((Math.random() - 0.5) * 0.45, (Math.random() - 0.5) * 0.35, (Math.random() - 0.5) * 0.45)
      ),
      vel: new THREE.Vector3(
        (Math.random() - 0.5) * 1.8,
        riseSpeed + Math.random() * 1.5,
        (Math.random() - 0.5) * 1.8
      ),
      texture: additive ? this.sprites.fireball : this.sprites.smokePuff,
      additive,
      startScale: scale,
      endScale: scale * (additive ? 1.8 : 2.9),
      life,
      gravity: additive ? -2.2 : -1.35,
      drag: 0.7,
      colorStart: color,
      colorEnd: additive ? 0x6e1808 : 0x121419,
      startOpacity: additive ? 0.92 : 0.62,
      fadeInFrac: 0.12,
    });
  }

  public spawnShockwave(
    pos: THREE.Vector3,
    maxScale: number,
    color = 0xffa63b,
    duration = 0.45,
    normal?: THREE.Vector3
  ): void {
    const mat = new THREE.MeshBasicMaterial({
      color,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.ringGeo, mat);
    mesh.position.copy(pos);
    if (normal && normal.lengthSq() > 0.001) {
      const q = new THREE.Quaternion().setFromUnitVectors(
        new THREE.Vector3(0, 0, 1),
        normal.clone().normalize()
      );
      mesh.quaternion.copy(q);
    } else {
      mesh.rotation.x = -Math.PI / 2;
    }
    mesh.scale.setScalar(0.6);
    this.scene.add(mesh);
    this.shockwaves.push({ mesh, material: mat, life: duration, maxLife: duration, startScale: 0.6, maxScale });
  }

  public spawnBlastDome(pos: THREE.Vector3, maxScale: number, color = 0xffc46b, duration = 0.48): void {
    const mat = new THREE.ShaderMaterial({
      vertexShader: BLAST_DOME_VERT,
      fragmentShader: BLAST_DOME_FRAG,
      uniforms: {
        uColor: { value: new THREE.Color(color) },
        uOpacity: { value: 0.85 },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(this.domeGeo, mat);
    mesh.position.copy(pos);
    mesh.scale.setScalar(0.8);
    this.scene.add(mesh);
    this.domes.push({ mesh, material: mat, life: duration, maxLife: duration, maxScale });
  }

  public spawnScorchDecal(
    pos: THREE.Vector3,
    radius: number,
    stretchDir?: THREE.Vector3,
    stretchFactor = 1
  ): void {
    const mat = new THREE.MeshBasicMaterial({
      map: this.sprites.scorchDecal,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const mesh = new THREE.Mesh(this.decalGeo, mat);
    mesh.position.set(pos.x, Math.max(0.06, pos.y), pos.z);
    mesh.rotation.x = -Math.PI / 2;
    if (stretchDir && stretchFactor > 1.05) {
      mesh.rotation.z = -Math.atan2(stretchDir.z, stretchDir.x);
      mesh.scale.set(radius * 2 * stretchFactor, radius * 1.5, 1);
    } else {
      mesh.rotation.z = Math.random() * Math.PI * 2;
      mesh.scale.set(radius * 2, radius * 2, 1);
    }
    this.scene.add(mesh);
    this.decals.push(mesh);
  }

  public spawnFirePool(pos: THREE.Vector3, radius = 3.2, intensity = 1.0): void {
    const group = new THREE.Group();
    group.position.set(pos.x, 0.2, pos.z);

    // Subtle glowing ember bed on the ground
    const emberMat = new THREE.MeshBasicMaterial({
      map: this.sprites.fireball,
      color: 0xff5a16,
      transparent: true,
      opacity: 0.65,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const emberBed = new THREE.Mesh(this.decalGeo, emberMat);
    emberBed.rotation.x = -Math.PI / 2;
    emberBed.position.y = -0.1;
    emberBed.scale.set(radius * 2.1, radius * 2.1, 1);
    group.add(emberBed);

    const light = new THREE.PointLight(0xff6b1c, 10 * intensity, 28, 1.5);
    light.position.y = 2.0;
    group.add(light);

    this.scene.add(group);
    this.firePools.push({
      group,
      position: pos.clone(),
      radius,
      intensity,
      spawnTimer: 0,
      light,
      age: 0,
    });
  }

  public spawnExplosion(pos: THREE.Vector3, intensity = 1.0): void {
    this.spawnFlashLight(pos, 0xffaa38, 20 * intensity, 0.48 * Math.min(1.8, intensity), 46 + intensity * 12);
    this.spawnShockwave(pos, 7.5 * intensity, 0xffa83c, 0.42);
    this.spawnSparks(pos, Math.round(28 * intensity), 0xffd268, 18 * Math.sqrt(intensity));

    // Hot additive core flash sprite
    this.pushSprite({
      pos: pos.clone(),
      vel: new THREE.Vector3(),
      texture: this.sprites.flare,
      additive: true,
      startScale: 3.4 * intensity,
      endScale: 9.5 * intensity,
      life: 0.24,
      colorStart: 0xfff8df,
      colorEnd: 0xff7b1f,
      startOpacity: 1.0,
      fadeInFrac: 0.04,
    });

    // Billowing fireball sprites
    const fireCount = Math.round(10 * intensity);
    for (let i = 0; i < fireCount; i++) {
      const offset = new THREE.Vector3(
        (Math.random() - 0.5) * 1.8 * intensity,
        (Math.random() - 0.3) * 1.5 * intensity,
        (Math.random() - 0.5) * 1.8 * intensity
      );
      this.pushSprite({
        pos: pos.clone().add(offset),
        vel: new THREE.Vector3(
          (Math.random() - 0.5) * 7.5 * intensity,
          (2.2 + Math.random() * 6.5) * intensity,
          (Math.random() - 0.5) * 7.5 * intensity
        ),
        texture: this.sprites.fireball,
        additive: true,
        startScale: (1.9 + Math.random() * 1.5) * intensity,
        endScale: (4.8 + Math.random() * 2.4) * intensity,
        life: 0.45 + Math.random() * 0.45,
        gravity: -2.0,
        drag: 2.2,
        colorStart: i % 3 === 0 ? 0xfff2c2 : 0xff9b28,
        colorEnd: 0x991e08,
        startOpacity: 0.92,
      });
    }

    // Thick oily dark smoke billows
    const smokeCount = Math.round(8 * intensity);
    for (let i = 0; i < smokeCount; i++) {
      const offset = new THREE.Vector3(
        (Math.random() - 0.5) * 2.4 * intensity,
        Math.random() * 1.8 * intensity,
        (Math.random() - 0.5) * 2.4 * intensity
      );
      this.pushSprite({
        pos: pos.clone().add(offset),
        vel: new THREE.Vector3(
          (Math.random() - 0.5) * 5.0 * intensity,
          (2.8 + Math.random() * 5.2) * intensity,
          (Math.random() - 0.5) * 5.0 * intensity
        ),
        texture: this.sprites.smokePuff,
        additive: false,
        startScale: (2.2 + Math.random() * 1.6) * intensity,
        endScale: (6.5 + Math.random() * 3.0) * intensity,
        life: 1.4 + Math.random() * 1.0,
        gravity: -1.6,
        drag: 1.3,
        colorStart: 0x3b3330,
        colorEnd: 0x101218,
        startOpacity: 0.72,
      });
    }
  }

  /**
   * Raw industrial metal-on-metal crane-boom collision!
   * Emphasizes grinding steel sparks, dark kerosene/oil smoke, torn aluminum panels,
   * and shattered glass rather than glowing plasma shock-domes.
   */
  public spawnSwatImpact(pos: THREE.Vector3, impulseDir: THREE.Vector3, isCrushing = false): void {
    const mult = isCrushing ? 1.25 : 1.0;

    // Restrained warm spark/fuel ignition flash (not blinding white plasma)
    this.spawnFlashLight(pos, 0xffbd68, 28 * mult, 0.32 * mult, 52 * mult);

    // Subtle dusty/smoky air-displacement ring (muted warm-gray, no neon dome)
    this.spawnShockwave(pos, 12.5 * mult, 0x8f8274, 0.34, impulseDir);

    // Massive directional grinding steel spark cascade along shear plane
    this.spawnDirectedSparks(pos, impulseDir, 1.05, Math.round(115 * mult), 0xffc85a, 28 * mult);
    this.spawnSparks(pos, Math.round(48 * mult), 0xff8228, 19 * mult);

    // Heavy billowing black kerosene/oil smoke & localized ruptured fuel-line fire puff
    for (let i = 0; i < Math.round(12 * mult); i++) {
      this.pushSprite({
        pos: pos.clone().add(
          new THREE.Vector3(
            (Math.random() - 0.5) * 2.8,
            (Math.random() - 0.4) * 1.8,
            (Math.random() - 0.5) * 2.8
          )
        ),
        vel: impulseDir
          .clone()
          .multiplyScalar(4 + Math.random() * 8)
          .add(new THREE.Vector3((Math.random() - 0.5) * 4, 1.5 + Math.random() * 4, (Math.random() - 0.5) * 4)),
        texture: this.sprites.smokePuff,
        additive: false,
        startScale: (2.0 + Math.random() * 1.5) * mult,
        endScale: (6.2 + Math.random() * 2.8) * mult,
        life: 1.6 + Math.random() * 1.1,
        gravity: -1.2,
        drag: 1.6,
        colorStart: i % 3 === 0 ? 0x3a322c : 0x16181e,
        colorEnd: 0x0e1014,
        startOpacity: 0.78,
      });
    }

    for (let i = 0; i < Math.round(6 * mult); i++) {
      this.pushSprite({
        pos: pos.clone().add(
          new THREE.Vector3((Math.random() - 0.5) * 1.6, (Math.random() - 0.4) * 1.2, (Math.random() - 0.5) * 1.6)
        ),
        vel: impulseDir
          .clone()
          .multiplyScalar(3 + Math.random() * 6)
          .add(new THREE.Vector3((Math.random() - 0.5) * 3, 1.2 + Math.random() * 3, (Math.random() - 0.5) * 3)),
        texture: this.sprites.fireball,
        additive: true,
        startScale: (1.4 + Math.random() * 1.0) * mult,
        endScale: (3.4 + Math.random() * 1.6) * mult,
        life: 0.34 + Math.random() * 0.28,
        gravity: -1.5,
        drag: 2.6,
        colorStart: 0xffa638,
        colorEnd: 0x7d1a08,
        startOpacity: 0.82,
      });
    }

    // Reflective shattered cockpit canopy glass shards spraying off the shear
    for (let i = 0; i < 14; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: this.sprites.glassShard,
        color: 0xc2dce8,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.82,
      });
      const shard = new THREE.Mesh(this.sparkGeo, mat);
      shard.position.copy(pos).add(
        new THREE.Vector3((Math.random() - 0.5) * 2.2, (Math.random() - 0.5) * 1.4, (Math.random() - 0.5) * 2.2)
      );
      const sz = 0.4 + Math.random() * 0.55;
      shard.scale.set(sz, sz, 1);
      const vel = impulseDir
        .clone()
        .multiplyScalar(10 + Math.random() * 12)
        .add(new THREE.Vector3((Math.random() - 0.5) * 9, 1.5 + Math.random() * 5, (Math.random() - 0.5) * 9));
      this.addFallingDebris(
        shard,
        vel,
        new THREE.Vector3((Math.random() - 0.5) * 18, (Math.random() - 0.5) * 18, (Math.random() - 0.5) * 18),
        5.5,
        { restitution: 0.22 }
      );
    }

    // Heavy torn painted fuselage aluminum panels & bent steel scraps
    const scrapMat = new THREE.MeshStandardMaterial({ color: 0x353c46, metalness: 0.72, roughness: 0.44 });
    const count = Math.round(14 * mult);
    for (let i = 0; i < count; i++) {
      const w = 0.4 + Math.random() * 0.85;
      const h = 0.08 + Math.random() * 0.14;
      const d = 0.5 + Math.random() * 1.05;
      const scrap = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), scrapMat);
      scrap.position.copy(pos);
      const vel = impulseDir
        .clone()
        .multiplyScalar(10 + Math.random() * 14)
        .add(new THREE.Vector3((Math.random() - 0.5) * 12, 1.5 + Math.random() * 6, (Math.random() - 0.5) * 12));
      this.addFallingDebris(
        scrap,
        vel,
        new THREE.Vector3((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14),
        12,
        { smokeTrail: i % 2 === 0, fireTrail: i % 5 === 0, restitution: 0.24 }
      );
    }
  }

  /**
   * Mid-air structural tear / turbine blowout flash when right wing or tail boom rips free.
   */
  public spawnSubAssemblyBreak(pos: THREE.Vector3, intensity = 1.25): void {
    this.spawnExplosion(pos, intensity);
    this.spawnShockwave(pos, 11 * intensity, 0xffd078, 0.38);
    this.spawnSparks(pos, 32, 0xffc850, 22);
  }

  /**
   * Tiered dockyard ground slam explosion with crater decal and lingering fire pool.
   */
  public spawnGroundCrash(pos: THREE.Vector3, forwardDir: THREE.Vector3, scale = 1.35): void {
    const groundPos = new THREE.Vector3(pos.x, 0.35, pos.z);
    this.spawnFlashLight(groundPos.clone().add(new THREE.Vector3(0, 3.5, 0)), 0xffa030, 62, 0.95, 95);
    this.spawnExplosion(groundPos, 2.35 * scale);
    this.spawnShockwave(groundPos, 32 * scale, 0xff9a2c, 0.78);
    this.spawnShockwave(groundPos.clone().add(new THREE.Vector3(0, 0.4, 0)), 22 * scale, 0xffdf99, 0.55);
    this.spawnBlastDome(groundPos, 20 * scale, 0xffaa3a, 0.6);

    const stretchDir = new THREE.Vector3(forwardDir.x, 0, forwardDir.z);
    if (stretchDir.lengthSq() > 0.01) {
      stretchDir.normalize();
      this.spawnScorchDecal(groundPos, 4.8 * scale, stretchDir, 1.9);
    } else {
      this.spawnScorchDecal(groundPos, 5.2 * scale);
    }

    this.spawnFirePool(groundPos, 3.8 * scale, 1.2);
    this.spawnSparks(groundPos, 65, 0xffca58, 26);

    // Tall mushroom-like dark smoke rising fast
    for (let i = 0; i < 12; i++) {
      this.pushSprite({
        pos: groundPos.clone().add(
          new THREE.Vector3((Math.random() - 0.5) * 4.5, 1.2 + Math.random() * 2.5, (Math.random() - 0.5) * 4.5)
        ),
        vel: new THREE.Vector3(
          (Math.random() - 0.5) * 4.2,
          6.5 + Math.random() * 6.0,
          (Math.random() - 0.5) * 4.2
        ),
        texture: this.sprites.smokePuff,
        additive: false,
        startScale: 3.4 * scale,
        endScale: 11.5 * scale,
        life: 2.6 + Math.random() * 1.4,
        gravity: -1.8,
        drag: 0.9,
        colorStart: i % 3 === 0 ? 0x5c3624 : 0x202128,
        colorEnd: 0x0f1116,
        startOpacity: 0.82,
      });
    }
  }

  /**
   * Delayed secondary fuel-tank cook-off blast erupting from the settled wreckage!
   */
  public spawnCookOffExplosion(pos: THREE.Vector3): void {
    const base = new THREE.Vector3(pos.x, Math.max(0.8, pos.y), pos.z);
    this.spawnFlashLight(base.clone().add(new THREE.Vector3(0, 4.5, 0)), 0xffe4a0, 58, 0.85, 92);
    this.spawnExplosion(base, 2.25);
    this.spawnShockwave(new THREE.Vector3(base.x, 0.4, base.z), 28, 0xffaa38, 0.72);
    this.spawnBlastDome(base, 17, 0xff7b1f, 0.55);

    // Tall vertical fiery geyser column
    for (let i = 0; i < 14; i++) {
      this.pushSprite({
        pos: base.clone().add(new THREE.Vector3((Math.random() - 0.5) * 2.4, 0.8, (Math.random() - 0.5) * 2.4)),
        vel: new THREE.Vector3(
          (Math.random() - 0.5) * 5.0,
          10 + Math.random() * 12,
          (Math.random() - 0.5) * 5.0
        ),
        texture: this.sprites.fireball,
        additive: true,
        startScale: 2.6 + Math.random() * 1.6,
        endScale: 6.5 + Math.random() * 2.8,
        life: 0.65 + Math.random() * 0.45,
        gravity: 2.5,
        drag: 1.5,
        colorStart: 0xfff5d6,
        colorEnd: 0x8f1a06,
        startOpacity: 0.96,
      });
    }
    this.spawnDirectedSparks(base, new THREE.Vector3(0, 1, 0), 1.4, 65, 0xffd268, 28);
    this.spawnFirePool(new THREE.Vector3(base.x, 0.15, base.z), 4.6, 1.35);
  }

  /**
   * Takes ownership of a detached world-space mesh or sub-assembly group
   * and simulates it tumbling down and bouncing across the dockyard.
   */
  public addFallingDebris(
    mesh: THREE.Object3D,
    vel: THREE.Vector3,
    rotVel: THREE.Vector3,
    life = 16,
    opts?: DebrisOptions
  ): void {
    this.scene.add(mesh);
    this.debris.push({
      mesh,
      vel: vel.clone(),
      rotVel: rotVel.clone(),
      life,
      bounces: 0,
      settled: false,
      smokeTrail: opts?.smokeTrail ?? false,
      fireTrail: opts?.fireTrail ?? false,
      drag: opts?.drag ?? 0.08,
      restitution: opts?.restitution ?? 0.34,
      trailTimer: 0,
      onBounce: opts?.onBounce,
    });
  }

  public update(dt: number): void {
    // 1. Dynamic explosion point lights
    for (const slot of this.lightPool) {
      if (slot.life <= 0) continue;
      slot.life -= dt;
      if (slot.life <= 0) {
        slot.light.intensity = 0;
        continue;
      }
      const t = slot.life / slot.maxLife;
      slot.light.intensity = slot.peakIntensity * t * t;
    }

    // 2. Billboard sprites (fire, smoke, flares)
    for (let i = this.spriteParticles.length - 1; i >= 0; i--) {
      const p = this.spriteParticles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.scene.remove(p.sprite);
        p.material.dispose();
        this.spriteParticles.splice(i, 1);
        continue;
      }
      p.vel.y -= p.gravity * dt;
      p.vel.multiplyScalar(Math.max(0, 1 - p.drag * dt));
      p.sprite.position.addScaledVector(p.vel, dt);
      p.material.rotation += p.rotSpeed * dt;

      const t = 1 - p.life / p.maxLife;
      const scale = THREE.MathUtils.lerp(p.startScale, p.endScale, Math.pow(t, 0.72));
      p.sprite.scale.setScalar(Math.max(0.05, scale));

      const fade = t < p.fadeInFrac ? t / Math.max(0.001, p.fadeInFrac) : 1 - (t - p.fadeInFrac) / (1 - p.fadeInFrac);
      p.material.opacity = Math.max(0, p.startOpacity * fade);
      this.tmpColor.copy(p.colorStart).lerp(p.colorEnd, t);
      p.material.color.copy(this.tmpColor);
    }

    // 3. Velocity-stretched bouncing sparks
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.life -= dt;
      if (s.life <= 0) {
        this.scene.remove(s.mesh);
        s.material.dispose();
        this.sparks.splice(i, 1);
        continue;
      }
      s.vel.y -= s.gravity * dt;
      s.mesh.position.addScaledVector(s.vel, dt);

      if (s.mesh.position.y <= 0.08 && s.vel.y < 0) {
        s.mesh.position.y = 0.08;
        s.vel.y = -s.vel.y * 0.42;
        s.vel.x *= 0.74;
        s.vel.z *= 0.74;
        s.bounces++;
      }

      const speed = s.vel.length();
      if (speed > 0.25) {
        const dir = this.tmpVec.copy(s.vel).divideScalar(speed);
        this.tmpQuat.setFromUnitVectors(this.rightAxis, dir);
        s.mesh.quaternion.copy(this.tmpQuat);
        const streakLen = Math.min(2.6, Math.max(0.28, speed * 0.068));
        s.mesh.scale.set(streakLen, s.baseWidth, 1);
      }

      s.material.opacity = Math.max(0, s.life / s.maxLife);
    }

    // 4. 3D Volumetric Tracers
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const tr = this.tracers[i];
      tr.life -= dt;
      if (tr.life <= 0) {
        this.scene.remove(tr.mesh);
        tr.material.dispose();
        this.tracers.splice(i, 1);
        continue;
      }
      const f = tr.life / tr.maxLife;
      tr.material.opacity = f;
    }

    // 5. Shockwave rings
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
      sw.mesh.scale.setScalar(sw.startScale + sw.maxScale * eased);
      sw.material.opacity = (1 - t) * 0.9;
    }

    // 6. Expanding Fresnel blast domes
    for (let i = this.domes.length - 1; i >= 0; i--) {
      const d = this.domes[i];
      d.life -= dt;
      if (d.life <= 0) {
        this.scene.remove(d.mesh);
        d.material.dispose();
        this.domes.splice(i, 1);
        continue;
      }
      const t = 1 - d.life / d.maxLife;
      const eased = 1 - Math.pow(1 - t, 2.6);
      d.mesh.scale.setScalar(0.8 + d.maxScale * eased);
      d.material.uniforms.uOpacity.value = (1 - t) * 0.85;
    }

    // 7. Persistent burning wreck fire pools
    for (const fp of this.firePools) {
      fp.age += dt;
      fp.light.intensity =
        (9.0 + Math.sin(fp.age * 16) * 2.5 + Math.cos(fp.age * 27) * 1.5) * fp.intensity;
      fp.spawnTimer -= dt;
      if (fp.spawnTimer <= 0) {
        fp.spawnTimer = 0.085;
        const angle = Math.random() * Math.PI * 2;
        const r = Math.random() * fp.radius * 0.72;
        const p = new THREE.Vector3(
          fp.position.x + Math.cos(angle) * r,
          0.6,
          fp.position.z + Math.sin(angle) * r
        );
        this.spawnSmoke(p, 0xff8c24, 1.8 * fp.intensity, 3.8, 0.52, true);
        if (Math.random() < 0.78) {
          this.spawnSmoke(
            p.clone().add(new THREE.Vector3(0, 1.4, 0)),
            0x1b1d24,
            2.5 * fp.intensity,
            4.5,
            2.3,
            false
          );
        }
      }
    }

    // 8. Falling debris & detached sub-assemblies
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.life -= dt;
      if (d.life <= 0) {
        this.scene.remove(d.mesh);
        this.debris.splice(i, 1);
        continue;
      }
      if (!d.settled) {
        d.vel.y -= 23.5 * dt;
        d.vel.multiplyScalar(Math.max(0, 1 - d.drag * dt));
        d.mesh.position.addScaledVector(d.vel, dt);
        d.mesh.rotation.x += d.rotVel.x * dt;
        d.mesh.rotation.y += d.rotVel.y * dt;
        d.mesh.rotation.z += d.rotVel.z * dt;

        if (d.smokeTrail || d.fireTrail) {
          d.trailTimer -= dt;
          if (d.trailTimer <= 0) {
            d.trailTimer = 0.05;
            if (d.smokeTrail) {
              this.spawnSmoke(d.mesh.position, 0x20222a, 1.35, 1.8, 1.15, false);
            }
            if (d.fireTrail) {
              this.spawnSmoke(d.mesh.position, 0xff6b1c, 0.95, 1.2, 0.36, true);
            }
          }
        }

        if (d.mesh.position.y <= 0.35) {
          d.mesh.position.y = 0.35;
          if (Math.abs(d.vel.y) > 2.6 && d.bounces < 3) {
            d.vel.y = -d.vel.y * d.restitution;
            d.vel.x *= 0.64;
            d.vel.z *= 0.64;
            d.rotVel.multiplyScalar(0.55);
            d.bounces++;
            this.spawnSparks(d.mesh.position, 14, 0xffc652, 10);
            if (d.onBounce) d.onBounce(d.mesh.position.clone());
          } else {
            d.settled = true;
            d.vel.set(0, 0, 0);
            d.rotVel.set(0, 0, 0);
            d.smokeTrail = false;
            d.fireTrail = false;
          }
        }
      }
    }
  }
}
