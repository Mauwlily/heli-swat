import * as THREE from 'three';

export type GamePhase =
  | 'TITLE'
  | 'COMBAT_SEEK'
  | 'MOUNTED_LAUNCHER'
  | 'FUSE_EXPOSED'
  | 'HELI_WONKY'
  | 'CRANE_SWAT'
  | 'CRASH_CINEMATIC'
  | 'VICTORY'
  | 'DEFEAT';

export type FuseState = 'ARMORED' | 'EXPOSED' | 'POPPED';

export interface SolidBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  isCover?: boolean;
}

export interface RampVolume {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  axis: 'x' | 'z';
  /** Height at min coordinate of axis */
  yStart: number;
  /** Height at max coordinate of axis */
  yEnd: number;
  thickness?: number;
}

export interface RunStats {
  elapsedSeconds: number;
  shotsFired: number;
  fuseHits: number;
  fusesPopped: number;
  peakSwatKmh: number;
}

export interface WaypointItem {
  id: string;
  worldPos: THREE.Vector3;
  label: string;
  kind: 'launcher' | 'fuse' | 'crane';
  distance: number;
}

export interface MedkitPickup {
  id: string;
  position: THREE.Vector3;
  mesh: THREE.Group;
  available: boolean;
  respawnTimer: number;
}
