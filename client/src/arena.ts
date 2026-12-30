import * as THREE from 'three';
import { FLOOR_VISUAL_PRESETS } from './lighting';
import {
  ANTIGRAV_AURA_RADIUS,
  BUILDING_HALF_D,
  BUILDING_HALF_W,
  DOORS,
  FLOOR_OPENINGS,
  FLOOR_SLABS,
  HIDING_SPOTS,
  LIGHT_FIXTURES,
  ROOF_Y,
  STAIRS,
  WALL_BOXES,
  WINDOWS,
  type EscapeDoorDef,
  type KeySpawnDef,
  type DoorDef,
  type HidingSpot,
  type StairRamp,
} from '../../shared/map';
import type { EscapeDoorSnapshot, KeySnapshot, ProjectileSnapshot, WorldEvent } from '../../shared/protocol';

/** Build the two local objective snapshots used by the sandboxed MAP_EXPLORE mode. */
export function createOfflineObjectiveSnapshots(
  keySlot: KeySpawnDef,
  doorSlot: EscapeDoorDef,
  keyCollected: boolean,
  doorUnlocked: boolean,
): { keys: KeySnapshot[]; escapeDoors: EscapeDoorSnapshot[] } {
  return {
    keys: [{
      id: keySlot.id,
      label: keySlot.label,
      x: keySlot.x,
      y: keySlot.y,
      z: keySlot.z,
      floor: keySlot.floor,
      pickedUpBy: keyCollected ? 'explore_local' : null,
    }],
    escapeDoors: [{
      id: doorSlot.id,
      label: doorSlot.label,
      x: doorSlot.x,
      y: doorSlot.y,
      z: doorSlot.z,
      yaw: doorSlot.yaw,
      floor: doorSlot.floor,
      unlocked: doorUnlocked,
    }],
  };
}

export interface PBRSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

export interface HidingSpotVisual {
  spot: HidingSpot;
  group: THREE.Group;
  doorPivot: THREE.Object3D | null;
  curtainGroup: THREE.Group | null;
  openAmount: number;
  targetOpen: number;
}

export interface DoorVisual {
  def: DoorDef;
  pivotA: THREE.Object3D;
  pivotB: THREE.Object3D | null;
  openAmount: number;
}

export interface FlickerLight {
  x: number;
  y: number;
  z: number;
  tint: number;
  isBroken: boolean;
  baseIntensity: number;
  fixtureMat: THREE.MeshBasicMaterial;
  seed: number;
  nextBurst: number;
  burstTimer: number;
  mult: number;
}

export interface LooseProp {
  mesh: THREE.Object3D;
  basePos: THREE.Vector3;
  baseRot: THREE.Euler;
  seed: number;
  lift: number;
}

export interface ArenaHandles {
  hidingSpots: Map<string, HidingSpotVisual>;
  doors: Map<string, DoorVisual>;
  flickerLights: FlickerLight[];
  looseProps: LooseProp[];
  update: (
    dt: number,
    timeSec: number,
    viewerPos: THREE.Vector3,
    ghostPos: THREE.Vector3 | null,
    ghostAntiGrav: boolean,
    openedSpotId: string | null,
    occupiedSpotIds: Set<string>,
    openDoors: Set<string>,
    isGhostViewer: boolean
  ) => void;
  updateGameObjects: (
    timeSec: number,
    serverTime: number,
    viewerPos: THREE.Vector3,
    viewerHasKey: boolean,
    keys: KeySnapshot[],
    escapeDoors: EscapeDoorSnapshot[],
    projectiles: ProjectileSnapshot[],
    events: WorldEvent[]
  ) => void;
  setAntiGravAura: (active: boolean, center: THREE.Vector3, timeSec: number) => void;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeTex(canvas: HTMLCanvasElement, isColor = true, repeat = true): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.anisotropy = 2;
  tex.generateMipmaps = true;
  if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createCanvas(size = 256): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return [c, c.getContext('2d')!];
}

function makeWorldBox(w: number, h: number, d: number, tileSize = 3.2, stretchV = false): THREE.BoxGeometry {
  const geo = new THREE.BoxGeometry(w, h, d);
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const vScale = stretchV ? 1.0 : h / tileSize;
  const scales: Array<[number, number]> = [
    [d / tileSize, vScale],
    [d / tileSize, vScale],
    [w / tileSize, d / tileSize],
    [w / tileSize, d / tileSize],
    [w / tileSize, vScale],
    [w / tileSize, vScale],
  ];
  for (let f = 0; f < 6; f++) {
    const [sx, sy] = scales[f];
    const base = f * 4;
    for (let v = 0; v < 4; v++) {
      uv.setXY(base + v, uv.getX(base + v) * sx, uv.getY(base + v) * sy);
    }
  }
  uv.needsUpdate = true;
  return geo;
}

class BoxBatcher {
  private matrices: THREE.Matrix4[] = [];
  private readonly mat: THREE.Material;
  private readonly dummy = new THREE.Object3D();

  constructor(mat: THREE.Material) {
    this.mat = mat;
  }

  add(
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    rx = 0,
    ry = 0,
    rz = 0
  ): void {
    this.dummy.position.set(x, y, z);
    this.dummy.rotation.set(rx, ry, rz);
    this.dummy.scale.set(sx, sy, sz);
    this.dummy.updateMatrix();
    this.matrices.push(this.dummy.matrix.clone());
  }

  build(scene: THREE.Scene): THREE.InstancedMesh | null {
    if (!this.matrices.length) return null;
    const mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      this.mat,
      this.matrices.length
    );
    for (let i = 0; i < this.matrices.length; i++) {
      mesh.setMatrixAt(i, this.matrices[i]);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    scene.add(mesh);
    return mesh;
  }
}

/**
 * Iconic weathered haunted mansion wall:
 * - Upper 62%: peeling sickly teal / sage-slate plaster with jagged flakes, damp mold, dark backing
 * - Chair rail molding strip
 * - Lower 38%: aged vertical beadboard wainscoting with dark olive grime & black floor rot
 */
function createTealPlasterWainscotPBR(): PBRSet {
  const size = 256;
  const rng = mulberry32(101);
  const [albedoC, a] = createCanvas(size);
  const [roughC, r] = createCanvas(size);
  const [bumpC, b] = createCanvas(size);

  const railY = Math.floor(size * 0.62);

  // Upper peeling seafoam/sage-teal plaster base
  const topGrad = a.createLinearGradient(0, 0, 0, railY);
  topGrad.addColorStop(0, '#3a4d4a');
  topGrad.addColorStop(0.55, '#59746f');
  topGrad.addColorStop(1, '#445753');
  a.fillStyle = topGrad;
  a.fillRect(0, 0, size, railY);

  r.fillStyle = '#cfcfcf';
  r.fillRect(0, 0, size, size);
  b.fillStyle = '#888888';
  b.fillRect(0, 0, size, size);

  // Soft feathered dampness gradients on upper plaster (no hard circles or cartoon flakes!)
  for (let i = 0; i < 60; i++) {
    const x = rng() * size;
    const y = rng() * railY;
    const rad = 16 + rng() * 36;
    const g = 58 + Math.floor(rng() * 44);
    const grad = a.createRadialGradient(x, y, 2, x, y, rad);
    grad.addColorStop(0, `rgba(${g - 14}, ${g + 6}, ${g + 4}, ${0.08 + rng() * 0.1})`);
    grad.addColorStop(1, `rgba(${g - 14}, ${g + 6}, ${g + 4}, 0)`);
    a.fillStyle = grad;
    a.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }

  // Subtle organic aged plaster scuffs & hairline cracks
  for (let i = 0; i < 20; i++) {
    let cx = rng() * size;
    let cy = rng() * (railY - 10);
    a.strokeStyle = 'rgba(20, 26, 23, 0.34)';
    a.lineWidth = 0.7 + rng() * 0.6;
    a.beginPath();
    a.moveTo(cx, cy);
    for (let s = 0; s < 5; s++) {
      cx += (rng() - 0.5) * 20;
      cy += (rng() - 0.35) * 16;
      a.lineTo(cx, Math.min(railY - 4, Math.max(0, cy)));
    }
    a.stroke();
    b.strokeStyle = 'rgba(32,32,32,0.5)';
    b.lineWidth = 1;
    b.stroke();
  }

  // Vertical wallpaper seam lines
  for (let sx = 64; sx < size; sx += 64) {
    a.fillStyle = 'rgba(24, 34, 30, 0.22)';
    a.fillRect(sx, 0, 1, railY);
  }

  // Soft weathered damp patches (feathered radial wash, zero hard borders)
  for (let i = 0; i < 12; i++) {
    const px = rng() * size;
    const py = rng() * (railY - 18);
    const rad = 14 + rng() * 26;
    const pg = a.createRadialGradient(px, py, 2, px, py, rad);
    pg.addColorStop(0, 'rgba(34, 38, 34, 0.34)');
    pg.addColorStop(0.65, 'rgba(42, 46, 40, 0.14)');
    pg.addColorStop(1, 'rgba(42, 46, 40, 0)');
    a.fillStyle = pg;
    a.fillRect(px - rad, py - rad, rad * 2, rad * 2);
    r.fillStyle = 'rgba(235,235,235,0.22)';
    r.fillRect(px - rad * 0.5, py - rad * 0.5, rad, rad);
  }

  // Vertical damp mold streaks from ceiling
  for (let i = 0; i < 36; i++) {
    const x = rng() * size;
    const h = 30 + rng() * (railY - 15);
    const grad = a.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(18, 28, 24, 0.55)');
    grad.addColorStop(1, 'rgba(18, 28, 24, 0)');
    a.fillStyle = grad;
    a.fillRect(x, 0, 1 + rng() * 4, h);
  }

  // Chair rail molding separating upper plaster and beadboard wainscoting
  a.fillStyle = '#252c28';
  a.fillRect(0, railY - 4, size, 9);
  a.fillStyle = '#6c7c73';
  a.fillRect(0, railY - 4, size, 2);
  b.fillStyle = '#e5e5e5';
  b.fillRect(0, railY - 4, size, 7);

  // Lower aged olive-cream beadboard wainscoting
  a.fillStyle = '#535547';
  a.fillRect(0, railY + 5, size, size - railY - 5);
  const slatW = 8;
  for (let x = 0; x < size; x += slatW) {
    const tone = Math.floor((rng() - 0.5) * 18);
    a.fillStyle = `rgb(${84 + tone}, ${86 + tone}, ${72 + Math.floor(tone * 0.7)})`;
    a.fillRect(x + 1, railY + 5, slatW - 2, size - railY - 5);
    // Vertical groove shadow
    a.fillStyle = 'rgba(20, 22, 16, 0.72)';
    a.fillRect(x, railY + 5, 1.5, size - railY - 5);
    b.fillStyle = '#242424';
    b.fillRect(x, railY + 5, 2, size - railY - 5);
  }

  // Yellowish-green water stain & peeling rot splotches on wainscoting
  for (let i = 0; i < 42; i++) {
    const x = rng() * size;
    const y = railY + 8 + rng() * (size - railY - 12);
    a.fillStyle = rng() > 0.45 ? 'rgba(34, 38, 28, 0.34)' : 'rgba(130, 128, 102, 0.2)';
    a.fillRect(x, y, 4 + rng() * 14, 14 + rng() * 44);
  }

  // Heavy black damp rot gradient at bottom edge
  const rotGrad = a.createLinearGradient(0, size - 40, 0, size);
  rotGrad.addColorStop(0, 'rgba(10, 14, 12, 0)');
  rotGrad.addColorStop(1, 'rgba(8, 11, 9, 0.85)');
  a.fillStyle = rotGrad;
  a.fillRect(0, size - 40, size, 40);

  return {
    map: makeTex(albedoC, true, true),
    roughnessMap: makeTex(roughC, false, true),
    bumpMap: makeTex(bumpC, false, true),
  };
}

/**
 * Warm-amber scuffed herringbone/parquet flooring for Floor 1 Dining & Kitchen wing
 */
function createWarmParquetPBR(): PBRSet {
  const size = 256;
  const rng = mulberry32(252);
  const [albedoC, a] = createCanvas(size);
  const [roughC, r] = createCanvas(size);
  const [bumpC, b] = createCanvas(size);

  a.fillStyle = '#382718';
  a.fillRect(0, 0, size, size);
  r.fillStyle = '#b4b4b4';
  r.fillRect(0, 0, size, size);
  b.fillStyle = '#7e7e7e';
  b.fillRect(0, 0, size, size);

  const cell = 64;
  for (let gx = 0; gx < size; gx += cell) {
    for (let gy = 0; gy < size; gy += cell) {
      const horiz = ((gx / cell) + (gy / cell)) % 2 === 0;
      const strips = 4;
      const sw = cell / strips;
      for (let s = 0; s < strips; s++) {
        const tone = Math.floor((rng() - 0.5) * 24);
        a.fillStyle = `rgb(${84 + tone}, ${56 + Math.floor(tone * 0.72)}, ${33 + Math.floor(tone * 0.5)})`;
        const rv = 132 + Math.floor(rng() * 58);
        r.fillStyle = `rgb(${rv},${rv},${rv})`;
        if (horiz) {
          a.fillRect(gx + 1, gy + s * sw + 1, cell - 2, sw - 2);
          r.fillRect(gx + 1, gy + s * sw + 1, cell - 2, sw - 2);
          a.fillStyle = 'rgba(20, 12, 6, 0.58)';
          a.fillRect(gx, gy + s * sw, cell, 1.5);
          b.fillStyle = '#222222';
          b.fillRect(gx, gy + s * sw, cell, 2);
        } else {
          a.fillRect(gx + s * sw + 1, gy + 1, sw - 2, cell - 2);
          r.fillRect(gx + s * sw + 1, gy + 1, sw - 2, cell - 2);
          a.fillStyle = 'rgba(20, 12, 6, 0.58)';
          a.fillRect(gx + s * sw, gy, 1.5, cell);
          b.fillStyle = '#222222';
          b.fillRect(gx + s * sw, gy, 2, cell);
        }
      }
    }
  }
  for (let i = 0; i < 70; i++) {
    a.strokeStyle = 'rgba(18, 12, 8, 0.25)';
    a.lineWidth = 0.8 + rng() * 1.1;
    const x = rng() * size;
    const y = rng() * size;
    a.beginPath();
    a.moveTo(x, y);
    a.lineTo(x + (rng() - 0.5) * 32, y + (rng() - 0.5) * 16);
    a.stroke();
  }

  return {
    map: makeTex(albedoC, true, true),
    roughnessMap: makeTex(roughC, false, true),
    bumpMap: makeTex(bumpC, false, true),
  };
}

/**
 * Dark worn timber stair treads with pale scuffed nosing edges
 */
function createStairWoodPBR(): PBRSet {
  const size = 256;
  const rng = mulberry32(288);
  const [albedoC, a] = createCanvas(size);
  const [roughC, r] = createCanvas(size);
  const [bumpC, b] = createCanvas(size);

  a.fillStyle = '#261d16';
  a.fillRect(0, 0, size, size);
  r.fillStyle = '#c4c4c4';
  r.fillRect(0, 0, size, size);
  b.fillStyle = '#828282';
  b.fillRect(0, 0, size, size);

  for (let i = 0; i < 95; i++) {
    const y = rng() * size;
    a.fillStyle = rng() > 0.45 ? 'rgba(14, 10, 7, 0.42)' : 'rgba(84, 62, 42, 0.2)';
    a.fillRect(0, y, size, 1 + rng() * 2.5);
    b.fillStyle = rng() > 0.5 ? '#606060' : '#a4a4a4';
    b.fillRect(0, y, size, 1.5);
  }
  // Scuffed pale foot-traffic band down the center of stair treads
  const wear = a.createLinearGradient(0, 0, size, 0);
  wear.addColorStop(0, 'rgba(110,92,72,0)');
  wear.addColorStop(0.5, 'rgba(128,108,86,0.22)');
  wear.addColorStop(1, 'rgba(110,92,72,0)');
  a.fillStyle = wear;
  a.fillRect(0, 0, size, size);
  r.fillStyle = 'rgba(105,105,105,0.45)';
  r.fillRect(size * 0.22, 0, size * 0.56, size);

  return {
    map: makeTex(albedoC, true, true),
    roughnessMap: makeTex(roughC, false, true),
    bumpMap: makeTex(bumpC, false, true),
  };
}

/**
 * Glossy wet crimson blood pool PBR (shared texture set with irregular splatter edges)
 */
export function createBloodPoolPBR(): PBRSet {
  const size = 256;
  const rng = mulberry32(991);
  const [albedoC, a] = createCanvas(size);
  const [roughC, r] = createCanvas(size);
  const [bumpC, b] = createCanvas(size);

  a.clearRect(0, 0, size, size);
  r.fillStyle = '#e0e0e0';
  r.fillRect(0, 0, size, size);
  b.fillStyle = '#606060';
  b.fillRect(0, 0, size, size);

  const cx = size * 0.5;
  const cy = size * 0.5;

  // Irregular organic puddle silhouette
  const drawBlob = (ctx: CanvasRenderingContext2D, radScale: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    const pts = 26;
    for (let i = 0; i <= pts; i++) {
      const ang = (i / pts) * Math.PI * 2;
      const wobble = 0.78 + 0.16 * Math.sin(ang * 3 + 0.8) + 0.1 * Math.cos(ang * 5 - 0.5);
      const rad = size * 0.36 * radScale * wobble;
      const px = cx + Math.cos(ang) * rad;
      const py = cy + Math.sin(ang) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  };

  drawBlob(a, 1.0, 'rgba(72, 4, 10, 0.94)');
  drawBlob(a, 0.74, 'rgba(98, 6, 14, 0.97)');
  drawBlob(a, 0.42, 'rgba(42, 2, 6, 0.98)');

  // Outer coagulated droplets / spatters
  for (let i = 0; i < 36; i++) {
    const ang = rng() * Math.PI * 2;
    const dist = size * (0.28 + rng() * 0.18);
    const rad = 2 + rng() * 9;
    const px = cx + Math.cos(ang) * dist;
    const py = cy + Math.sin(ang) * dist;
    a.fillStyle = `rgba(${56 + Math.floor(rng() * 38)}, 3, 9, ${0.72 + rng() * 0.25})`;
    a.beginPath();
    a.arc(px, py, rad, 0, Math.PI * 2);
    a.fill();
    r.fillStyle = '#383838';
    r.beginPath();
    r.arc(px, py, rad, 0, Math.PI * 2);
    r.fill();
    b.fillStyle = '#c8c8c8';
    b.beginPath();
    b.arc(px, py, rad, 0, Math.PI * 2);
    b.fill();
  }

  // Wet low-roughness glossy interior vs matte dried rim
  const rGrad = r.createRadialGradient(cx, cy, 8, cx, cy, size * 0.42);
  rGrad.addColorStop(0, '#181818');
  rGrad.addColorStop(0.65, '#3a3a3a');
  rGrad.addColorStop(1, '#c8c8c8');
  r.fillStyle = rGrad;
  r.fillRect(0, 0, size, size);

  const bGrad = b.createRadialGradient(cx, cy, 6, cx, cy, size * 0.38);
  bGrad.addColorStop(0, '#d8d8d8');
  bGrad.addColorStop(0.75, '#a8a8a8');
  bGrad.addColorStop(1, '#585858');
  b.fillStyle = bGrad;
  b.fillRect(0, 0, size, size);

  return {
    map: makeTex(albedoC, true, false),
    roughnessMap: makeTex(roughC, false, false),
    bumpMap: makeTex(bumpC, false, false),
  };
}

/**
 * Dusty slate-grey & weathered teal-ash wooden floorboards with plaster dust speckles
 */
function createDustyWoodFloorPBR(): PBRSet {
  const size = 256;
  const rng = mulberry32(202);
  const [albedoC, a] = createCanvas(size);
  const [roughC, r] = createCanvas(size);
  const [bumpC, b] = createCanvas(size);

  const plankCount = 8;
  const plankH = size / plankCount;
  a.fillStyle = '#2d3331';
  a.fillRect(0, 0, size, size);
  r.fillStyle = '#cccccc';
  r.fillRect(0, 0, size, size);
  b.fillStyle = '#888888';
  b.fillRect(0, 0, size, size);

  for (let p = 0; p < plankCount; p++) {
    const y = p * plankH;
    const tone = Math.floor((rng() - 0.5) * 18);
    a.fillStyle = `rgb(${54 + tone}, ${60 + tone}, ${56 + tone})`;
    a.fillRect(0, y + 1, size, plankH - 2);

    for (let g = 0; g < 14; g++) {
      a.fillStyle = rng() > 0.4 ? 'rgba(18, 22, 20, 0.28)' : 'rgba(125, 138, 132, 0.14)';
      a.fillRect(0, y + 2 + rng() * (plankH - 4), size, 1.3);
    }

    a.fillStyle = '#121614';
    a.fillRect(0, y, size, 2);
    b.fillStyle = '#181818';
    b.fillRect(0, y, size, 2);

    const jx = Math.floor(((p * 89) % size + rng() * 44) % size);
    a.fillStyle = '#121614';
    a.fillRect(jx, y, 2, plankH);
  }

  // Organic micro-scratches & soft edge dust wear (zero bokeh circles!)
  for (let i = 0; i < 65; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const len = 10 + rng() * 38;
    a.strokeStyle = rng() > 0.5 ? 'rgba(14, 18, 16, 0.22)' : 'rgba(116, 128, 122, 0.1)';
    a.lineWidth = 0.7 + rng() * 0.8;
    a.beginPath();
    a.moveTo(x, y);
    a.lineTo(x + len, y + (rng() - 0.5) * 4);
    a.stroke();
  }
  for (let p = 0; p < plankCount; p++) {
    const y = p * plankH;
    const edge = a.createLinearGradient(0, y, 0, y + plankH);
    edge.addColorStop(0, 'rgba(8, 12, 10, 0.24)');
    edge.addColorStop(0.2, 'rgba(0, 0, 0, 0)');
    edge.addColorStop(0.8, 'rgba(0, 0, 0, 0)');
    edge.addColorStop(1, 'rgba(8, 12, 10, 0.26)');
    a.fillStyle = edge;
    a.fillRect(0, y, size, plankH);
  }

  return {
    map: makeTex(albedoC, true, true),
    roughnessMap: makeTex(roughC, false, true),
    bumpMap: makeTex(bumpC, false, true),
  };
}


/**
 * Weathered dusty sage-grey foyer checkerboard tiles
 */
function createAgedTilePBR(): PBRSet {
  const size = 256;
  const rng = mulberry32(303);
  const [albedoC, a] = createCanvas(size);
  const [roughC, r] = createCanvas(size);
  const [bumpC, b] = createCanvas(size);

  const tiles = 4;
  const tSize = size / tiles;
  a.fillStyle = '#141918';
  a.fillRect(0, 0, size, size);
  r.fillStyle = '#dcdcdc';
  r.fillRect(0, 0, size, size);
  b.fillStyle = '#1a1a1a';
  b.fillRect(0, 0, size, size);

  for (let tx = 0; tx < tiles; tx++) {
    for (let ty = 0; ty < tiles; ty++) {
      const dark = (tx + ty) % 2 === 0;
      const v = dark ? 44 + Math.floor(rng() * 14) : 88 + Math.floor(rng() * 20);
      a.fillStyle = `rgb(${v - 4}, ${v + 6}, ${v + 4})`;
      a.fillRect(tx * tSize + 2, ty * tSize + 2, tSize - 4, tSize - 4);
      const rv = dark ? 115 + Math.floor(rng() * 50) : 135 + Math.floor(rng() * 55);
      r.fillStyle = `rgb(${rv},${rv},${rv})`;
      r.fillRect(tx * tSize + 2, ty * tSize + 2, tSize - 4, tSize - 4);
      b.fillStyle = '#c8c8c8';
      b.fillRect(tx * tSize + 2, ty * tSize + 2, tSize - 4, tSize - 4);

      if (rng() > 0.55) {
        a.strokeStyle = 'rgba(12, 18, 16, 0.72)';
        a.lineWidth = 1.3;
        a.beginPath();
        a.moveTo(tx * tSize + rng() * tSize, ty * tSize + rng() * tSize);
        a.lineTo(tx * tSize + rng() * tSize, ty * tSize + rng() * tSize);
        a.stroke();
      }
    }
  }

  // Fine stone grit & subtle grout-edge grime (zero circular blobs!)
  for (let i = 0; i < 140; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const w = 1 + rng() * 3;
    a.fillStyle = rng() > 0.5 ? 'rgba(18, 22, 20, 0.16)' : 'rgba(130, 146, 140, 0.08)';
    a.fillRect(x, y, w, 1 + rng() * 2);
  }
  for (let tx = 0; tx < tiles; tx++) {
    for (let ty = 0; ty < tiles; ty++) {
      const wear = a.createLinearGradient(tx * tSize, ty * tSize, tx * tSize + tSize, ty * tSize + tSize);
      wear.addColorStop(0, 'rgba(10, 14, 12, 0.18)');
      wear.addColorStop(0.5, 'rgba(0, 0, 0, 0)');
      wear.addColorStop(1, 'rgba(10, 14, 12, 0.18)');
      a.fillStyle = wear;
      a.fillRect(tx * tSize + 2, ty * tSize + 2, tSize - 4, tSize - 4);
    }
  }

  return {
    map: makeTex(albedoC, true, true),
    roughnessMap: makeTex(roughC, false, true),
    bumpMap: makeTex(bumpC, false, true),
  };
}


/**
 * Iconic faded teal-painted paneled Victorian door texture (matches photo!)
 */
function createPaneledTealDoorPBR(): PBRSet {
  const size = 256;
  const rng = mulberry32(414);
  const [albedoC, a] = createCanvas(size);
  const [roughC, r] = createCanvas(size);
  const [bumpC, b] = createCanvas(size);

  // Dusty faded seafoam-teal door paint
  const grad = a.createLinearGradient(0, 0, 0, size);
  grad.addColorStop(0, '#4f7a78');
  grad.addColorStop(0.55, '#466c69');
  grad.addColorStop(1, '#2d403d');
  a.fillStyle = grad;
  a.fillRect(0, 0, size, size);
  r.fillStyle = '#c2c2c2';
  r.fillRect(0, 0, size, size);
  b.fillStyle = '#a0a0a0';
  b.fillRect(0, 0, size, size);

  // Classic 6 recessed Victorian molded panels
  const panelRows: Array<[number, number]> = [
    [16, 48],
    [78, 86],
    [178, 60],
  ];
  for (const [py, ph] of panelRows) {
    for (const px of [24, 138]) {
      const pw = 94;
      // Outer recessed bevel shadow
      a.fillStyle = 'rgba(20, 32, 30, 0.72)';
      a.fillRect(px, py, pw, ph);
      // Inner raised panel face
      a.fillStyle = 'rgba(72, 108, 105, 0.85)';
      a.fillRect(px + 9, py + 9, pw - 18, ph - 18);
      // Highlight bevel edge
      a.strokeStyle = 'rgba(135, 175, 170, 0.45)';
      a.lineWidth = 2;
      a.strokeRect(px + 10, py + 10, pw - 20, ph - 20);

      b.fillStyle = '#383838';
      b.fillRect(px, py, pw, ph);
      b.fillStyle = '#b4b4b4';
      b.fillRect(px + 9, py + 9, pw - 18, ph - 18);
    }
  }

  // Peeling grime & chipped wood rot splotches
  for (let i = 0; i < 65; i++) {
    const x = rng() * size;
    const y = rng() * size;
    a.fillStyle = rng() > 0.4 ? 'rgba(28, 30, 24, 0.28)' : 'rgba(135, 152, 144, 0.16)';
    a.fillRect(x, y, 4 + rng() * 20, 8 + rng() * 34);
  }

  // Dark bottom grime
  const rot = a.createLinearGradient(0, size - 48, 0, size);
  rot.addColorStop(0, 'rgba(10, 12, 10, 0)');
  rot.addColorStop(1, 'rgba(10, 12, 10, 0.78)');
  a.fillStyle = rot;
  a.fillRect(0, size - 48, size, 48);

  return {
    map: makeTex(albedoC, true, false),
    roughnessMap: makeTex(roughC, false, false),
    bumpMap: makeTex(bumpC, false, false),
  };
}

function createRustedIronPBR(): PBRSet {
  const size = 128;
  const rng = mulberry32(404);
  const [albedoC, a] = createCanvas(size);
  const [roughC, r] = createCanvas(size);
  const [bumpC, b] = createCanvas(size);

  a.fillStyle = '#252a29';
  a.fillRect(0, 0, size, size);
  r.fillStyle = '#909090';
  r.fillRect(0, 0, size, size);
  b.fillStyle = '#727272';
  b.fillRect(0, 0, size, size);

  for (let y = 6; y < size; y += 16) {
    for (let x = 6; x < size; x += 20) {
      const dx = ((y / 16) | 0) % 2 === 0 ? x : x + 10;
      a.fillStyle = 'rgba(72, 82, 80, 0.42)';
      a.fillRect(dx % size, y, 8, 3);
      b.fillStyle = '#d8d8d8';
      b.fillRect(dx % size, y, 8, 3);
    }
  }
  for (let i = 0; i < 65; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const rad = 3 + rng() * 14;
    a.fillStyle = `rgba(${78 + Math.floor(rng() * 34)}, ${44 + Math.floor(rng() * 16)}, 28, ${0.18 + rng() * 0.25})`;
    a.beginPath();
    a.arc(x, y, rad, 0, Math.PI * 2);
    a.fill();
  }

  return {
    map: makeTex(albedoC, true, true),
    roughnessMap: makeTex(roughC, false, true),
    bumpMap: makeTex(bumpC, false, true),
  };
}


function createDarkAgedWoodPBR(): PBRSet {
  const size = 128;
  const rng = mulberry32(505);
  const [albedoC, a] = createCanvas(size);
  const [roughC, r] = createCanvas(size);
  const [bumpC, b] = createCanvas(size);

  a.fillStyle = '#292822';
  a.fillRect(0, 0, size, size);
  r.fillStyle = '#bcbcbc';
  r.fillRect(0, 0, size, size);
  b.fillStyle = '#808080';
  b.fillRect(0, 0, size, size);

  for (let i = 0; i < 52; i++) {
    const x = rng() * size;
    a.fillStyle = rng() > 0.45 ? 'rgba(14, 14, 11, 0.42)' : 'rgba(72, 78, 70, 0.2)';
    a.fillRect(x, 0, 1 + rng() * 3, size);
  }

  return {
    map: makeTex(albedoC, true, true),
    roughnessMap: makeTex(roughC, false, true),
    bumpMap: makeTex(bumpC, false, true),
  };
}


function createLabConcretePBR(): PBRSet {
  const size = 256;
  const rng = mulberry32(606);
  const [albedoC, a] = createCanvas(size);
  const [roughC, r] = createCanvas(size);
  const [bumpC, b] = createCanvas(size);

  a.fillStyle = '#2e3836';
  a.fillRect(0, 0, size, size);
  r.fillStyle = '#cfcfcf';
  r.fillRect(0, 0, size, size);
  b.fillStyle = '#828282';
  b.fillRect(0, 0, size, size);

  a.strokeStyle = 'rgba(12, 18, 16, 0.68)';
  a.lineWidth = 2;
  for (let i = 0; i <= size; i += 128) {
    a.beginPath();
    a.moveTo(i, 0);
    a.lineTo(i, size);
    a.moveTo(0, i);
    a.lineTo(size, i);
    a.stroke();
  }
  // Subtle troweled concrete streaks & surface grit (zero circular blobs!)
  for (let i = 0; i < 120; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const v = 38 + Math.floor(rng() * 34);
    a.fillStyle = `rgba(${v - 4}, ${v + 6}, ${v + 5}, 0.1)`;
    a.fillRect(x, y, 6 + rng() * 26, 1 + rng() * 3);
  }
  for (let i = 0; i < 40; i++) {
    const x = rng() * size;
    const y = rng() * size;
    a.fillStyle = 'rgba(14, 20, 18, 0.22)';
    a.fillRect(x, y, 1 + rng() * 2, 1 + rng() * 2);
  }

  return {
    map: makeTex(albedoC, true, true),
    roughnessMap: makeTex(roughC, false, true),
    bumpMap: makeTex(bumpC, false, true),
  };
}


/**
 * Draped lace-like dusty cobweb & tattered cheesecloth spiderweb alpha texture!
 * Matches the heavy hanging webs over stairs, doorways, and windows in the reference photo.
 */
function createCobwebTexture(): THREE.CanvasTexture {
  const size = 256;
  const rng = mulberry32(808);
  const [c, ctx] = createCanvas(size);
  ctx.clearRect(0, 0, size, size);

  // Main upper draped swags (catenary curves)
  for (let swag = 0; swag < 5; swag++) {
    const yBase = 12 + swag * 20;
    const drop = 48 + swag * 28 + rng() * 24;
    ctx.strokeStyle = `rgba(218, 228, 222, ${0.42 - swag * 0.05})`;
    ctx.lineWidth = 1.6 + (swag === 0 ? 1.0 : 0);
    ctx.beginPath();
    ctx.moveTo(0, yBase);
    ctx.quadraticCurveTo(size * 0.5, yBase + drop, size, yBase + (rng() - 0.5) * 18);
    ctx.stroke();

    // Soft gossamer fill veil along top swag
    const grad = ctx.createLinearGradient(0, 0, 0, yBase + drop);
    grad.addColorStop(0, `rgba(195, 212, 204, ${0.22 - swag * 0.03})`);
    grad.addColorStop(1, 'rgba(195, 212, 204, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, yBase);
    ctx.quadraticCurveTo(size * 0.5, yBase + drop * 0.9, size, yBase);
    ctx.lineTo(size, 0);
    ctx.lineTo(0, 0);
    ctx.closePath();
    ctx.fill();
  }

  // Lacy crisscrossing web filaments & radial threads
  for (let i = 0; i < 160; i++) {
    const x1 = rng() * size;
    const y1 = rng() * size * 0.65;
    const len = 18 + rng() * 75;
    const ang = rng() * Math.PI * 2;
    ctx.strokeStyle = `rgba(212, 224, 218, ${0.14 + rng() * 0.28})`;
    ctx.lineWidth = 0.6 + rng() * 1.1;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 + Math.cos(ang) * len, y1 + Math.sin(ang) * len);
    ctx.stroke();
  }

  // Long ragged hanging cobweb tendrils dropping downward
  for (let i = 0; i < 24; i++) {
    let x = rng() * size;
    let y = rng() * 48;
    const steps = 6 + Math.floor(rng() * 10);
    ctx.strokeStyle = `rgba(215, 226, 220, ${0.2 + rng() * 0.32})`;
    ctx.lineWidth = 0.8 + rng() * 1.6;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let s = 0; s < steps; s++) {
      x += (rng() - 0.5) * 14;
      y += 14 + rng() * 18;
      ctx.lineTo(x, Math.min(size, y));
    }
    ctx.stroke();
  }

  // Soft dusty knots
  for (let i = 0; i < 36; i++) {
    ctx.fillStyle = `rgba(210, 222, 215, ${0.08 + rng() * 0.14})`;
    ctx.beginPath();
    ctx.arc(rng() * size, rng() * size * 0.55, 3 + rng() * 12, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSoftParticleTexture(innerColor: string, outerColor: string): THREE.CanvasTexture {
  const [c, ctx] = createCanvas(32);
  const grad = ctx.createRadialGradient(16, 16, 1, 16, 16, 15);
  grad.addColorStop(0, innerColor);
  grad.addColorStop(0.45, outerColor);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(c);
}

function buildStaircaseBatched(
  s: StairRamp,
  woodTreads: BoxBatcher,
  metalTreads: BoxBatcher,
  woodTrim: BoxBatcher,
  ironBatch: BoxBatcher
): void {
  const width = s.maxX - s.minX;
  const cx = (s.minX + s.maxX) * 0.5;
  const run = s.zStart - s.zEnd;
  const rise = s.yEnd - s.yStart;
  const stepCount = 16;
  const treadDepth = run / stepCount;
  const treadRise = rise / stepCount;

  const isGrand = s.material === 'grand_wood';
  const treadBatch = isGrand ? woodTreads : metalTreads;
  const beamBatch = isGrand ? woodTrim : ironBatch;

  for (let i = 0; i < stepCount; i++) {
    const t = (i + 0.5) / stepCount;
    const z = s.zStart - t * run;
    const y = s.yStart + t * rise;
    treadBatch.add(cx, y - 0.045, z, width, 0.09, treadDepth + 0.06);
    beamBatch.add(cx, y - treadRise * 0.5, z + treadDepth * 0.46, width - 0.06, treadRise + 0.04, 0.06);
  }

  const length = Math.hypot(run, rise);
  const slopeAngle = Math.atan2(rise, run);
  const midZ = (s.zStart + s.zEnd) * 0.5;
  const midY = (s.yStart + s.yEnd) * 0.5;

  for (const side of [-1, 1]) {
    const sx = cx + side * (width * 0.5 - 0.08);
    // Heavy dark Victorian stringer & handrail
    beamBatch.add(sx, midY - 0.14, midZ, 0.18, 0.32, length + 0.2, slopeAngle, 0, 0);
    beamBatch.add(sx, midY + 1.0, midZ, 0.09, 0.09, length + 0.2, slopeAngle, 0, 0);
    // Thin vertical wrought-iron/wooden spindles matching photo
    for (let p = 0; p <= 10; p++) {
      const f = p / 10;
      const isNewel = p === 0 || p === 10;
      beamBatch.add(
        sx,
        s.yStart + f * rise + 0.48,
        s.zStart - f * run,
        isNewel ? 0.11 : 0.04,
        isNewel ? 1.16 : 1.02,
        isNewel ? 0.11 : 0.04
      );
    }
  }
}

function buildHidingSpotVisual(
  spot: HidingSpot,
  darkWoodMat: THREE.MeshStandardMaterial,
  tealDoorMat: THREE.MeshStandardMaterial,
  ironMat: THREE.MeshStandardMaterial,
  fabricMat: THREE.MeshStandardMaterial
): HidingSpotVisual {
  const group = new THREE.Group();
  group.position.set(spot.x, spot.y, spot.z);
  group.rotation.y = spot.yaw;

  let doorPivot: THREE.Object3D | null = null;
  let curtainGroup: THREE.Group | null = null;

  if (spot.type === 'locker') {
    const isMetal = spot.id.includes('security') || spot.id.includes('lab') || spot.id.includes('or_');
    const bodyMat = isMetal ? ironMat : tealDoorMat;
    const trimMat = isMetal ? ironMat : darkWoodMat;
    const h = 2.28;
    const w = 1.18;
    const d = 0.88;

    const back = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.07), trimMat);
    back.position.set(0, h / 2, d / 2 - 0.035);
    group.add(back);

    for (const side of [-1, 1]) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(0.07, h, d), trimMat);
      wall.position.set(side * (w / 2 - 0.035), h / 2, 0);
      group.add(wall);
    }
    const top = new THREE.Mesh(new THREE.BoxGeometry(w + 0.08, 0.09, d + 0.08), trimMat);
    top.position.set(0, h, 0);
    group.add(top);

    const floorPad = new THREE.Mesh(new THREE.BoxGeometry(w, 0.06, d), trimMat);
    floorPad.position.set(0, 0.03, 0);
    group.add(floorPad);

    const darkIn = new THREE.Mesh(
      new THREE.PlaneGeometry(w - 0.14, h - 0.14),
      new THREE.MeshBasicMaterial({ color: 0x050808 })
    );
    darkIn.position.set(0, h / 2, d / 2 - 0.08);
    darkIn.rotation.y = Math.PI;
    group.add(darkIn);

    const pivot = new THREE.Group();
    pivot.position.set(-w / 2 + 0.05, 0, -d / 2 + 0.03);
    const doorW = w - 0.1;

    for (const sx of [0.06, doorW - 0.06]) {
      const stile = new THREE.Mesh(new THREE.BoxGeometry(0.11, h - 0.1, 0.05), bodyMat);
      stile.position.set(sx, h / 2, 0);
      pivot.add(stile);
    }
    const botRail = new THREE.Mesh(new THREE.BoxGeometry(doorW, 0.96, 0.05), bodyMat);
    botRail.position.set(doorW / 2, 0.5, 0);
    pivot.add(botRail);
    const topRail = new THREE.Mesh(new THREE.BoxGeometry(doorW, 0.24, 0.05), bodyMat);
    topRail.position.set(doorW / 2, h - 0.16, 0);
    pivot.add(topRail);

    for (let sy = 1.08; sy < h - 0.34; sy += 0.16) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(doorW - 0.18, 0.07, 0.035), bodyMat);
      slat.position.set(doorW / 2, sy, 0);
      slat.rotation.x = 0.25;
      pivot.add(slat);
    }

    const handle = new THREE.Mesh(
      new THREE.BoxGeometry(0.04, 0.18, 0.05),
      new THREE.MeshBasicMaterial({ color: 0xa69362 })
    );
    handle.position.set(doorW - 0.13, 1.15, -0.05);
    pivot.add(handle);

    group.add(pivot);
    doorPivot = pivot;
  } else if (spot.type === 'alcove') {
    const h = 2.45;
    const w = 1.55;
    const d = 1.05;
    for (const side of [-1, 1]) {
      const panel = new THREE.Mesh(new THREE.BoxGeometry(0.1, h, d), darkWoodMat);
      panel.position.set(side * (w / 2), h / 2, 0);
      group.add(panel);
    }
    const header = new THREE.Mesh(new THREE.BoxGeometry(w + 0.1, 0.14, d + 0.06), darkWoodMat);
    header.position.set(0, h, 0);
    group.add(header);
    const back = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: 0x050808, side: THREE.DoubleSide })
    );
    back.position.set(0, h / 2, d / 2 - 0.02);
    group.add(back);

    curtainGroup = new THREE.Group();
    for (let i = 0; i < 4; i++) {
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.32, h - 0.28, 0.04), fabricMat);
      strip.position.set(-0.54 + i * 0.36, h / 2 - 0.04, -d / 2 + 0.06);
      curtainGroup.add(strip);
    }
    group.add(curtainGroup);
  } else {
    const isTable = spot.id.includes('desk') || spot.id.includes('table');
    const frameMat = isTable ? darkWoodMat : ironMat;
    const w = 1.85;
    const d = 1.25;
    const topH = isTable ? 1.08 : 0.96;

    for (const lx of [-w / 2 + 0.1, w / 2 - 0.1]) {
      for (const lz of [-d / 2 + 0.1, d / 2 - 0.1]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.11, topH, 0.11), frameMat);
        leg.position.set(lx, topH / 2, lz);
        group.add(leg);
      }
    }
    const deck = new THREE.Mesh(new THREE.BoxGeometry(w + 0.08, 0.14, d + 0.08), frameMat);
    deck.position.set(0, topH, 0);
    group.add(deck);

    if (!isTable) {
      const mattress = new THREE.Mesh(
        new THREE.BoxGeometry(w - 0.06, 0.24, d - 0.06),
        new THREE.MeshStandardMaterial({ color: 0x525951, roughness: 0.96 })
      );
      mattress.position.set(0, topH + 0.18, 0);
      group.add(mattress);
      const pillow = new THREE.Mesh(
        new THREE.BoxGeometry(0.45, 0.12, 0.72),
        new THREE.MeshStandardMaterial({ color: 0x707870, roughness: 0.95 })
      );
      pillow.position.set(-w / 2 + 0.34, topH + 0.34, 0);
      group.add(pillow);
      const skirt = new THREE.Mesh(new THREE.BoxGeometry(w - 0.16, 0.38, 0.03), fabricMat);
      skirt.position.set(0, topH - 0.14, -d / 2 - 0.02);
      group.add(skirt);
    } else {
      const cloth = new THREE.Mesh(new THREE.BoxGeometry(w - 0.1, 0.32, 0.04), fabricMat);
      cloth.position.set(0, topH - 0.12, -d / 2 - 0.02);
      group.add(cloth);
    }
  }

  const marker = new THREE.Mesh(
    new THREE.RingGeometry(0.32, 0.39, 12),
    new THREE.MeshBasicMaterial({
      color: 0x9ec4ba,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.16,
    })
  );
  marker.rotation.x = -Math.PI / 2;
  marker.position.set(0, 0.02, spot.type === 'under_bed' ? -0.9 : -0.78);
  group.add(marker);

  return {
    spot,
    group,
    doorPivot,
    curtainGroup,
    openAmount: 0,
    targetOpen: 0,
  };
}

export function buildArena(scene: THREE.Scene): ArenaHandles {
  // ---- SHARED PBR TEXTURES (reused across Floors 0–4 to keep draw calls & VRAM low!) ----
  const wallPBR = createTealPlasterWainscotPBR();
  const woodFloorPBR = createDustyWoodFloorPBR();
  const parquetFloorPBR = createWarmParquetPBR();
  const stairWoodPBR = createStairWoodPBR();
  const tilePBR = createAgedTilePBR();
  const tealDoorPBR = createPaneledTealDoorPBR();
  const ironPBR = createRustedIronPBR();
  const darkWoodPBR = createDarkAgedWoodPBR();
  const labPBR = createLabConcretePBR();
  const cobwebTex = createCobwebTexture();

  // Floor-specific wall materials reusing the SAME wallPBR CanvasTexture triplet,
  // with roughness driven by FLOOR_VISUAL_PRESETS!
  const floorWallMats = [
    new THREE.MeshStandardMaterial({ map: wallPBR.map, roughnessMap: wallPBR.roughnessMap, bumpMap: wallPBR.bumpMap, bumpScale: 0.055, color: 0xd0deda, roughness: FLOOR_VISUAL_PRESETS[0].wallRoughness, metalness: 0.03 }), // F0: dim cellar/lobby
    new THREE.MeshStandardMaterial({ map: wallPBR.map, roughnessMap: wallPBR.roughnessMap, bumpMap: wallPBR.bumpMap, bumpScale: 0.05, color: 0xe6cda6, roughness: FLOOR_VISUAL_PRESETS[1].wallRoughness, metalness: 0.03 }),  // F1: warm-amber dining/kitchen
    new THREE.MeshStandardMaterial({ map: wallPBR.map, roughnessMap: wallPBR.roughnessMap, bumpMap: wallPBR.bumpMap, bumpScale: 0.055, color: 0xcdc0aa, roughness: FLOOR_VISUAL_PRESETS[2].wallRoughness, metalness: 0.03 }), // F2: dusty library/guest
    new THREE.MeshStandardMaterial({ map: wallPBR.map, roughnessMap: wallPBR.roughnessMap, bumpMap: wallPBR.bumpMap, bumpScale: 0.05, color: 0xaac9c2, roughness: FLOOR_VISUAL_PRESETS[3].wallRoughness, metalness: 0.04 }),  // F3: cold slate asylum ward
    new THREE.MeshStandardMaterial({ map: wallPBR.map, roughnessMap: wallPBR.roughnessMap, bumpMap: wallPBR.bumpMap, bumpScale: 0.06, color: 0xa4a99d, roughness: FLOOR_VISUAL_PRESETS[4].wallRoughness, metalness: 0.03 }),  // F4: raftered attic/loft
  ];
  const plasterMat = floorWallMats[0];
  const tileFloorMat = new THREE.MeshStandardMaterial({
    map: tilePBR.map,
    roughnessMap: tilePBR.roughnessMap,
    bumpMap: tilePBR.bumpMap,
    bumpScale: 0.04,
    roughness: FLOOR_VISUAL_PRESETS[0].floorRoughness,
    metalness: 0.04,
  });
  const parquetFloorMat = new THREE.MeshStandardMaterial({
    map: parquetFloorPBR.map,
    roughnessMap: parquetFloorPBR.roughnessMap,
    bumpMap: parquetFloorPBR.bumpMap,
    bumpScale: 0.045,
    roughness: FLOOR_VISUAL_PRESETS[1].floorRoughness,
    metalness: 0.04,
  });
  const woodFloorMat = new THREE.MeshStandardMaterial({
    map: woodFloorPBR.map,
    roughnessMap: woodFloorPBR.roughnessMap,
    bumpMap: woodFloorPBR.bumpMap,
    bumpScale: 0.04,
    roughness: FLOOR_VISUAL_PRESETS[2].floorRoughness,
    metalness: 0.04,
  });
  const stairWoodMat = new THREE.MeshStandardMaterial({
    map: stairWoodPBR.map,
    roughnessMap: stairWoodPBR.roughnessMap,
    bumpMap: stairWoodPBR.bumpMap,
    bumpScale: 0.055,
    roughness: FLOOR_VISUAL_PRESETS[4].floorRoughness,
    metalness: 0.04,
  });
  const labFloorMat = new THREE.MeshStandardMaterial({
    map: labPBR.map,
    roughnessMap: labPBR.roughnessMap,
    bumpMap: labPBR.bumpMap,
    bumpScale: 0.045,
    roughness: FLOOR_VISUAL_PRESETS[3].floorRoughness,
    metalness: 0.05,
  });
  const tealDoorMat = new THREE.MeshStandardMaterial({
    map: tealDoorPBR.map,
    roughnessMap: tealDoorPBR.roughnessMap,
    bumpMap: tealDoorPBR.bumpMap,
    bumpScale: 0.05,
    color: 0xbccdc9,
    emissive: 0x0b1615,
    emissiveIntensity: 0.55,
    envMapIntensity: 0.85,
    roughness: FLOOR_VISUAL_PRESETS[0].trimRoughness,
    metalness: 0.06,
  });
  const darkWoodMat = new THREE.MeshStandardMaterial({
    map: darkWoodPBR.map,
    roughnessMap: darkWoodPBR.roughnessMap,
    bumpMap: darkWoodPBR.bumpMap,
    bumpScale: 0.045,
    color: 0xa69d8e,
    emissive: 0x0b0907,
    emissiveIntensity: 0.45,
    envMapIntensity: 0.8,
    roughness: FLOOR_VISUAL_PRESETS[2].trimRoughness,
    metalness: 0.05,
  });
  const ironMat = new THREE.MeshStandardMaterial({
    map: ironPBR.map,
    roughnessMap: ironPBR.roughnessMap,
    bumpMap: ironPBR.bumpMap,
    bumpScale: 0.05,
    color: 0x677270,
    emissive: 0x0a0d0c,
    emissiveIntensity: 0.4,
    envMapIntensity: 0.9,
    roughness: 0.62,
    metalness: 0.52,
  });
  const crateMat = new THREE.MeshStandardMaterial({
    map: woodFloorPBR.map,
    color: 0x6f6c58,
    roughness: 0.92,
  });
  const fabricMat = new THREE.MeshStandardMaterial({
    color: 0x353c38,
    roughness: 0.98,
    side: THREE.DoubleSide,
  });
  const curtainMat = new THREE.MeshStandardMaterial({
    color: 0x4a2a2c,
    roughness: 0.95,
    side: THREE.DoubleSide,
  });
  const bookSpineMat = new THREE.MeshStandardMaterial({
    color: 0x5c362c,
    roughness: 0.88,
  });

  // Single shared cobweb drape material (zero lag, incredible eerie mood!)
  const webMat = new THREE.MeshBasicMaterial({
    map: cobwebTex,
    transparent: true,
    opacity: 0.56,
    depthWrite: false,
    side: THREE.DoubleSide,
    color: 0xcfe0d8,
  });
  const cobwebSwayGroup = new THREE.Group();
  const addWeb = (x: number, y: number, z: number, w: number, h: number, rotY = 0, rotZ = 0) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), webMat);
    m.position.set(x, y, z);
    m.rotation.set(0, rotY, rotZ);
    cobwebSwayGroup.add(m);
  };

  // InstancedMesh batchers keep draw calls minimal!
  const ironBatch = new BoxBatcher(ironMat);
  const woodTrimBatch = new BoxBatcher(darkWoodMat);
  const woodTreadBatch = new BoxBatcher(stairWoodMat);
  const metalTreadBatch = new BoxBatcher(ironMat);
  const crateBatch = new BoxBatcher(crateMat);
  const bookSpineBatch = new BoxBatcher(bookSpineMat);
  const pillarBatch = new BoxBatcher(labFloorMat);

  // ---- 1. FLOOR SLABS (all 5 floors with floor-specific PBR surfaces!) ----
  for (const slab of FLOOR_SLABS) {
    const w = slab.maxX - slab.minX;
    const d = slab.maxZ - slab.minZ;
    const h = slab.topY - slab.bottomY;
    const mat =
      slab.floor === 0
        ? tileFloorMat
        : slab.floor === 1
          ? parquetFloorMat
          : slab.floor === 2
            ? woodFloorMat
            : slab.floor === 3
              ? labFloorMat
              : stairWoodMat;
    const tileScale = slab.floor === 0 ? 2.6 : slab.floor === 1 ? 2.4 : slab.floor === 3 ? 3.2 : 2.8;
    const mesh = new THREE.Mesh(makeWorldBox(w, h, d, tileScale), mat);
    mesh.position.set((slab.minX + slab.maxX) * 0.5, (slab.bottomY + slab.topY) * 0.5, (slab.minZ + slab.maxZ) * 0.5);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    scene.add(mesh);
  }

  const roof = new THREE.Mesh(
    makeWorldBox(BUILDING_HALF_W * 2 + 1.2, 0.5, BUILDING_HALF_D * 2 + 1.2, 4.0),
    labFloorMat
  );
  roof.position.set(0, ROOF_Y + 0.1, 0);
  scene.add(roof);

  // ---- 2. WALLS (floor-tinted peeling plaster + wainscoting!), RAILINGS & UNDER-STAIR PANELING ----
  for (const b of WALL_BOXES) {
    const w = b.maxX - b.minX;
    const h = b.maxY - b.minY;
    const d = b.maxZ - b.minZ;
    const cx = (b.minX + b.maxX) * 0.5;
    const cy = (b.minY + b.maxY) * 0.5;
    const cz = (b.minZ + b.maxZ) * 0.5;

    if (b.kind === 'railing') {
      ironBatch.add(cx, b.maxY - 0.04, cz, w + 0.04, 0.09, d + 0.04);
      ironBatch.add(cx, b.minY + 0.08, cz, w + 0.02, 0.06, d + 0.02);
      const isAlongX = w > d;
      const span = isAlongX ? w : d;
      const count = Math.max(2, Math.floor(span / 0.62));
      for (let i = 0; i <= count; i++) {
        const f = i / count - 0.5;
        ironBatch.add(
          isAlongX ? cx + f * (w - 0.08) : cx,
          cy,
          isAlongX ? cz : cz + f * (d - 0.08),
          0.04,
          h,
          0.04
        );
      }
      continue;
    }

    if (b.kind === 'under_stair') {
      woodTrimBatch.add(cx, cy, cz, w, h, d);
      continue;
    }

    // Stretch V=1 so wainscoting sits on the bottom & peeling plaster sits on top of EVERY wall!
    const mesh = new THREE.Mesh(makeWorldBox(w, h, d, 3.6, true), floorWallMats[b.floor] ?? plasterMat);
    mesh.position.set(cx, cy, cz);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    scene.add(mesh);

    woodTrimBatch.add(cx, b.minY + 0.09, cz, w + 0.04, 0.18, d + 0.04);
    // Subtle dark contact AO strip flush at floorY so trim & walls sit solidly grounded
    ironBatch.add(cx, b.minY + 0.012, cz, w + 0.08, 0.024, d + 0.08);
    // Floor 0 recessed cellar baseboard crown trim
    if (b.floor === 0) {
      woodTrimBatch.add(cx, b.minY + 0.22, cz, w + 0.06, 0.05, d + 0.06);
    }
  }

  // ---- 3. DOORFRAMES & PANELED TEAL SWINGING DOORS ----
  const handleMat = new THREE.MeshStandardMaterial({
    color: 0xc2a266,
    roughness: 0.36,
    metalness: 0.78,
    emissive: 0x1e160a,
    emissiveIntensity: 0.3,
  });
  const plateMat = new THREE.MeshStandardMaterial({
    color: 0x3b352a,
    roughness: 0.55,
    metalness: 0.65,
  });
  const doorVisuals = new Map<string, DoorVisual>();
  const plateGeo = new THREE.BoxGeometry(0.065, 0.2, 0.015);
  const knobGeo = new THREE.BoxGeometry(0.11, 0.036, 0.075);

  for (const df of DOORS) {
    const postH = df.height;
    const thick = 0.54;
    const postW = 0.15;
    const fillH = Math.max(0.2, 3.65 - (postH + 0.12));
    if (df.axis === 'x') {
      for (const side of [-1, 1]) {
        woodTrimBatch.add(df.x + side * (df.width / 2 - postW * 0.35), df.y + postH / 2, df.z, postW, postH, thick);
      }
      woodTrimBatch.add(df.x, df.y + postH + 0.06, df.z, df.width + 0.22, 0.2, thick + 0.05);
      ironBatch.add(df.x, df.y + 0.01, df.z, df.width + 0.14, 0.02, thick + 0.04);
      const transom = new THREE.Mesh(makeWorldBox(df.width, fillH, 0.4, 3.4, true), floorWallMats[df.floor] ?? plasterMat);
      transom.position.set(df.x, df.y + postH + 0.15 + fillH / 2, df.z);
      transom.receiveShadow = true;
      scene.add(transom);
    } else {
      for (const side of [-1, 1]) {
        woodTrimBatch.add(df.x, df.y + postH / 2, df.z + side * (df.width / 2 - postW * 0.35), thick, postH, postW);
      }
      woodTrimBatch.add(df.x, df.y + postH + 0.06, df.z, thick + 0.05, 0.2, df.width + 0.22);
      ironBatch.add(df.x, df.y + 0.01, df.z, thick + 0.04, 0.02, df.width + 0.14);
      const transom = new THREE.Mesh(makeWorldBox(0.4, fillH, df.width, 3.4, true), floorWallMats[df.floor] ?? plasterMat);
      transom.position.set(df.x, df.y + postH + 0.15 + fillH / 2, df.z);
      transom.receiveShadow = true;
      scene.add(transom);
    }

    // Faded teal paneled door leaf (or rusted steel on Asylum floor 2)
    const leafMat = df.isMetal ? ironMat : tealDoorMat;
    const doorThick = 0.085;
    const leafH = df.height - 0.08;

    const createLeaf = (w: number, dirSign: 1 | -1): THREE.Group => {
      const pivot = new THREE.Group();
      const panel = new THREE.Mesh(new THREE.BoxGeometry(w, leafH, doorThick), leafMat);
      panel.position.set(dirSign * (w / 2), leafH / 2 + 0.015, 0);
      panel.receiveShadow = true;
      panel.castShadow = false;
      pivot.add(panel);
      // Flush latch backplate + lever handles on BOTH sides of the door leaf
      for (const sideZ of [-1, 1]) {
        const plate = new THREE.Mesh(plateGeo, plateMat);
        plate.position.set(dirSign * (w - 0.14), 1.05, sideZ * (doorThick / 2 + 0.008));
        const knob = new THREE.Mesh(knobGeo, handleMat);
        knob.position.set(dirSign * (w - 0.16), 1.05, sideZ * (doorThick / 2 + 0.042));
        pivot.add(plate, knob);
      }
      return pivot;
    };

    const holder = new THREE.Group();
    holder.position.set(df.x, df.y, df.z);
    if (df.axis === 'z') holder.rotation.y = Math.PI / 2;

    if (df.isDouble) {
      const halfW = (df.width - 0.24) / 2;
      const pivotA = createLeaf(halfW, 1);
      pivotA.position.set(-df.width / 2 + 0.1, 0, 0);
      const pivotB = createLeaf(halfW, -1);
      pivotB.position.set(df.width / 2 - 0.1, 0, 0);
      holder.add(pivotA, pivotB);
      doorVisuals.set(df.id, { def: df, pivotA, pivotB, openAmount: 0 });
    } else {
      const leafW = df.width - 0.22;
      const pivotA = createLeaf(leafW, 1);
      pivotA.position.set(-df.width / 2 + 0.1, 0, 0);
      holder.add(pivotA);
      doorVisuals.set(df.id, { def: df, pivotA, pivotB: null, openAmount: 0 });
    }
    scene.add(holder);

    // Drape wispy cobwebs above doorways across the house!
    if (doorVisuals.size % 2 === 0) {
      addWeb(df.x, df.y + df.height - 0.12, df.z + (df.axis === 'x' ? 0.24 : 0), df.width * 1.15, 1.5, df.axis === 'z' ? Math.PI / 2 : 0);
    }
  }

  // ---- 4. STAIRCASES + HEAVY DRAPED COBWEBS (matching hero photo!) ----
  for (const s of STAIRS) {
    buildStaircaseBatched(s, woodTreadBatch, metalTreadBatch, woodTrimBatch, ironBatch);
    const cx = (s.minX + s.maxX) * 0.5;
    const width = s.maxX - s.minX;
    // Heavy draped spiderwebs hanging across upper stair landings & under railings
    addWeb(cx, s.yEnd - 0.6, s.zEnd + 1.1, width * 1.35, 2.8, 0.08);
    addWeb(s.minX + 0.12, s.yStart + 2.35, s.zStart - 2.6, 3.6, 2.6, Math.PI / 2);
    addWeb(s.maxX - 0.12, s.yStart + 2.1, s.zStart - 4.4, 3.8, 2.8, -Math.PI / 2);
    addWeb(cx, s.yStart + 1.5, s.zStart - 5.2, width * 1.25, 2.4, -0.15);
  }

  // Grand Atrium corner cobweb curtains across all 5 stories
  for (const fy of [0, 4, 8, 12, 16]) {
    addWeb(-4.4, fy + 2.6, 5.2, 3.8, 2.9, Math.PI / 4);
    addWeb(4.4, fy + 2.6, 5.2, 3.8, 2.9, -Math.PI / 4);
    addWeb(-4.4, fy + 2.6, -1.6, 3.8, 2.9, -Math.PI / 4);
    addWeb(4.4, fy + 2.6, -1.6, 3.8, 2.9, Math.PI / 4);
  }
  // Dramatic hanging webs right across the Foyer entrance view
  addWeb(-2.6, 2.5, 9.2, 3.4, 3.1, 0.3);
  addWeb(2.8, 2.7, 8.6, 3.6, 3.0, -0.25);
  addWeb(0, 3.1, 6.2, 4.4, 2.4, 0.04);

  // ---- 5. FLOOR DROP HATCH RIMS ----
  const rimMat = new THREE.MeshBasicMaterial({ color: 0x8f2d2d });
  for (const op of FLOOR_OPENINGS) {
    if (op.kind !== 'hatch') continue;
    const w = op.maxX - op.minX;
    const d = op.maxZ - op.minZ;
    const cx = (op.minX + op.maxX) * 0.5;
    const cz = (op.minZ + op.maxZ) * 0.5;
    const y = op.floor * 4.0 + 0.04;
    for (const sz of [-d / 2, d / 2]) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(w + 0.16, 0.1, 0.14), rimMat);
      bar.position.set(cx, y, cz + sz);
      scene.add(bar);
    }
    for (const sx of [-w / 2, w / 2]) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.1, d + 0.16), rimMat);
      bar.position.set(cx + sx, y, cz);
      scene.add(bar);
    }
    ironBatch.add(op.maxX + 0.18, y + d * 0.4, cz, 0.12, d * 0.85, d, 0, 0, -0.18);
  }

  // ---- 6. SEALED BOARDED EXIT DOOR (South Foyer) ----
  const exitDoor = new THREE.Mesh(new THREE.BoxGeometry(2.8, 2.75, 0.18), tealDoorMat);
  exitDoor.position.set(0, 1.38, BUILDING_HALF_D - 0.36);
  scene.add(exitDoor);
  const exitSign = new THREE.Mesh(
    new THREE.BoxGeometry(0.76, 0.24, 0.12),
    new THREE.MeshBasicMaterial({ color: 0xef4444 })
  );
  exitSign.position.set(0, 3.02, BUILDING_HALF_D - 0.42);
  scene.add(exitSign);
  for (let i = 0; i < 3; i++) {
    crateBatch.add(0, 0.85 + i * 0.62, BUILDING_HALF_D - 0.5, 3.15, 0.18, 0.08, 0, 0, (i - 1) * 0.11);
  }

  // ---- 7. PALE FOG-BACKLIT VICTORIAN SASH WINDOWS + RADIATORS + COBWEBS ----
  const glassMat = new THREE.MeshBasicMaterial({
    color: 0x9ec4c2,
    transparent: true,
    opacity: 0.48,
    side: THREE.DoubleSide,
  });
  // Soft feathered alpha gradient texture eliminates hard diagonal triangle edges on light shafts!
  const [shaftC, shaftCtx] = createCanvas(64);
  const sg = shaftCtx.createLinearGradient(0, 0, 0, 64);
  sg.addColorStop(0, 'rgba(255,255,255,0.55)');
  sg.addColorStop(0.28, 'rgba(255,255,255,0.32)');
  sg.addColorStop(0.75, 'rgba(255,255,255,0.08)');
  sg.addColorStop(1, 'rgba(255,255,255,0)');
  shaftCtx.fillStyle = sg;
  shaftCtx.fillRect(0, 0, 64, 64);
  const shaftAlphaTex = makeTex(shaftC, false, false);

  const shaftMat = new THREE.MeshBasicMaterial({
    color: 0x9ec4c2,
    alphaMap: shaftAlphaTex,
    transparent: true,
    opacity: 0.048,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });

  for (const win of WINDOWS) {
    const g = new THREE.Group();
    g.position.set(win.x, win.y, win.z);
    g.lookAt(win.x + win.normalX, win.y, win.z + win.normalZ);

    const glass = new THREE.Mesh(new THREE.PlaneGeometry(win.width, win.height), glassMat);
    glass.position.z = 0.05;
    g.add(glass);

    // Victorian wood sash frame + central crossbar
    const frameGeo = new THREE.BoxGeometry(win.width + 0.18, 0.14, 0.18);
    const railTop = new THREE.Mesh(frameGeo, darkWoodMat);
    railTop.position.set(0, win.height / 2, 0.08);
    const railBot = new THREE.Mesh(frameGeo, darkWoodMat);
    railBot.position.set(0, -win.height / 2, 0.08);
    const sashMid = new THREE.Mesh(new THREE.BoxGeometry(win.width, 0.07, 0.14), darkWoodMat);
    sashMid.position.set(0, 0, 0.09);
    g.add(railTop, railBot, sashMid);

    const barGeo = new THREE.BoxGeometry(0.045, win.height, 0.06);
    for (const bx of [-win.width * 0.25, 0, win.width * 0.25]) {
      const bar = new THREE.Mesh(barGeo, ironMat);
      bar.position.set(bx, 0, 0.1);
      g.add(bar);
    }

    // Soft pale cyan-green volumetric shaft spilling through misty window
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(win.width * 0.42, win.width * 1.05, 6.2, 16, 1, true),
      shaftMat
    );
    shaft.rotation.x = Math.PI / 2 + 0.42;
    shaft.position.set(0, -1.3, 2.8);
    g.add(shaft);

    scene.add(g);

    // Cast-iron radiator fins beneath every window (matches photo!)
    const rx = win.x + win.normalX * 0.28;
    const rz = win.z + win.normalZ * 0.28;
    const ry = win.floor * 4.0 + 0.48;
    const isAlongZ = Math.abs(win.normalX) > 0.5;
    for (let f = -4; f <= 4; f++) {
      ironBatch.add(
        rx + (isAlongZ ? 0 : f * 0.14),
        ry,
        rz + (isAlongZ ? f * 0.14 : 0),
        isAlongZ ? 0.24 : 0.06,
        0.78,
        isAlongZ ? 0.06 : 0.24
      );
    }

    // Heavy cobweb draped across window corner!
    addWeb(
      win.x + win.normalX * 0.32,
      win.y + win.height * 0.25,
      win.z + win.normalZ * 0.32,
      win.width * 1.35,
      win.height * 1.25,
      Math.atan2(win.normalX, win.normalZ)
    );
  }

  scene.add(cobwebSwayGroup);

  // ---- 8. LOW-LIGHT FLICKERING OVERHEAD FIXTURES (Pooled 3 nearest PointLights!) ----
  const flickerLights: FlickerLight[] = [];
  const fixtureRng = mulberry32(707);

  for (const lf of LIGHT_FIXTURES) {
    ironBatch.add(lf.x, lf.y + 0.08, lf.z, 1.65, 0.09, 0.34, 0, lf.rotY, 0);

    const fixtureMat = new THREE.MeshBasicMaterial({ color: lf.isBroken ? 0x162120 : lf.tint });
    const tube = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.05, 0.18), fixtureMat);
    tube.position.set(lf.x, lf.y + 0.02, lf.z);
    tube.rotation.y = lf.rotY;
    scene.add(tube);

    flickerLights.push({
      x: lf.x,
      y: lf.y - 0.2,
      z: lf.z,
      // Tint lights subtly greenish-teal/cold overcast like the photo!
      tint: lf.tint === 0xdcc3a6 ? 0xb4cec4 : lf.tint,
      isBroken: lf.isBroken,
      baseIntensity: lf.isBroken ? 4.2 : 11.5,
      fixtureMat,
      seed: fixtureRng() * 100,
      nextBurst: lf.isBroken ? 1.0 + fixtureRng() * 4.5 : 1.8 + fixtureRng() * 5.2,
      burstTimer: 0,
      mult: lf.isBroken ? 0.05 : 0.85,
    });
  }

  const pooledLights = [0, 1, 2].map(() => {
    const l = new THREE.PointLight(0x9ec4c2, 0, 13.0, 1.75);
    l.castShadow = false;
    scene.add(l);
    return l;
  });

  // ---- 9. INTERACTIVE HIDING SPOTS ----
  const hidingSpots = new Map<string, HidingSpotVisual>();
  for (const spot of HIDING_SPOTS) {
    const visual = buildHidingSpotVisual(spot, darkWoodMat, tealDoorMat, ironMat, fabricMat);
    scene.add(visual.group);
    hidingSpots.set(spot.id, visual);
  }

  // ---- 10. FLOOR-SPECIFIC HORROR ARCHITECTURE & PROPS (all batched!) ----
  const addBookshelf = (x: number, floor: 0 | 1 | 2 | 3 | 4, z: number, rotY: number) => {
    const baseY = floor * 4.0;
    woodTrimBatch.add(x, baseY + 1.18, z, 1.8, 2.35, 0.45, 0, rotY, 0);
    // Add aged book spine rows for silhouettes on library & study shelves
    const cos = Math.cos(rotY);
    const sin = Math.sin(rotY);
    for (let row = 0; row < 3; row++) {
      bookSpineBatch.add(
        x + sin * 0.2,
        baseY + 0.6 + row * 0.62,
        z + cos * 0.2,
        1.52,
        0.34,
        0.1,
        0,
        rotY,
        0
      );
    }
  };
  const addBrokenTable = (x: number, floor: 0 | 1 | 2 | 3 | 4, z: number, rotY: number, tilt = 0) => {
    const baseY = floor * 4.0;
    woodTrimBatch.add(x, baseY + 0.82, z, 1.9, 0.1, 1.0, 0, rotY, tilt);
    const cos = Math.cos(rotY);
    const sin = Math.sin(rotY);
    for (const lx of [-0.82, 0.82]) {
      for (const lz of [-0.38, 0.38]) {
        woodTrimBatch.add(
          x + lx * cos + lz * sin,
          baseY + 0.41,
          z - lx * sin + lz * cos,
          0.1,
          0.82,
          0.1
        );
      }
    }
  };
  const addCrate = (x: number, floor: 0 | 1 | 2 | 3 | 4, z: number, size: number, rotY = 0) => {
    crateBatch.add(x, floor * 4.0 + size * 0.5, z, size, size, size, 0, rotY, 0);
  };

  // Floor 0: Dim Lobby/Cellar Entry - flickering warm-amber foyer sconces framing stairs
  const sconceMats: THREE.MeshBasicMaterial[] = [];
  for (const [sx, sz] of [[-4.8, 12.6], [4.8, 12.6], [-4.8, 6.2], [4.8, 6.2]]) {
    ironBatch.add(sx, 2.25, sz, 0.16, 0.36, 0.16);
    const sMat = new THREE.MeshBasicMaterial({ color: 0xf6b96c });
    sconceMats.push(sMat);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 8), sMat);
    bulb.position.set(sx, 2.48, sz);
    scene.add(bulb);
  }
  flickerLights.push({
    x: 0,
    y: 2.5,
    z: 11.4,
    tint: 0xf6b96c,
    isBroken: true,
    baseIntensity: 7.5,
    fixtureMat: sconceMats[0],
    seed: 42.1,
    nextBurst: 1.2,
    burstTimer: 0,
    mult: 0.72,
  });

  // Floor 1: Warm-Amber Dining/Kitchen Wing - dining table & pantry shelving silhouettes
  addBrokenTable(-10.8, 1, 10.6, 0, 0);
  addBookshelf(-13.8, 1, 12.8, Math.PI / 2);
  addBookshelf(13.8, 1, -11.4, -Math.PI / 2);

  // Floor 2: Dusty Library/Guest Wing - bookshelf bays & draped balcony curtains
  addBookshelf(-5.4, 2, -15.1, 0);
  addBookshelf(5.4, 2, -15.1, 0);
  addBookshelf(-6.8, 2, 12.2, Math.PI / 2);
  addBookshelf(6.8, 2, 12.2, -Math.PI / 2);
  const curtainGeo = new THREE.PlaneGeometry(1.15, 2.9);
  for (const cx of [-4.1, 4.1]) {
    for (const cz of [-1.75, 5.75]) {
      const drape = new THREE.Mesh(curtainGeo, curtainMat);
      drape.position.set(cx, 9.65, cz);
      scene.add(drape);
    }
  }

  // Floor 3: Cold Greenish-Slate Asylum Ward - tiled corridor pillars & locker alcoves
  for (const px of [-6.75, 6.75]) {
    for (const pz of [-5.8, 1.8, 11.4]) {
      pillarBatch.add(px, 13.85, pz, 0.56, 3.7, 0.56);
      ironBatch.add(px, 12.22, pz, 0.62, 0.42, 0.62);
    }
  }

  // Floor 4: Raftered Attic/Loft - angled rafters & exposed cross-bracing overhead
  for (let rx = -16.5; rx <= 16.5; rx += 5.5) {
    woodTrimBatch.add(rx, 19.35, 0, 0.24, 0.28, BUILDING_HALF_D * 2 - 1.2);
    woodTrimBatch.add(rx, 18.65, -9.2, 0.18, 0.22, 12.5, 0.22, 0, 0);
    woodTrimBatch.add(rx, 18.65, 9.2, 0.18, 0.22, 12.5, -0.22, 0, 0);
    // Cross-bracing tie beam
    woodTrimBatch.add(rx, 18.18, -11.5, 0.16, 0.16, 4.8, 0, 0, 0.35);
    woodTrimBatch.add(rx, 18.18, 11.5, 0.16, 0.16, 4.8, 0, 0, -0.35);
  }
  for (let rz = -12; rz <= 12; rz += 6) {
    woodTrimBatch.add(0, 19.1, rz, BUILDING_HALF_W * 2 - 1.4, 0.22, 0.24);
  }

  addBookshelf(-4.2, 0, -15.1, 0);
  addBookshelf(4.2, 0, -15.1, 0);
  addBrokenTable(-10.8, 0, 11.4, 0.18, 0.08);
  addCrate(-18.2, 0, 12.6, 0.9, 0.25);
  addCrate(10.8, 0, 3.6, 0.85, 0.4);
  addBrokenTable(10.6, 0, -11.5, 0.0, 0);
  // Subtle red wooden toolbox / fallen debris matching reference photo floor clutter!
  crateBatch.add(-2.8, 0.25, 6.2, 0.6, 0.5, 0.48, 0, 0.3, 0);
  addBookshelf(-18.9, 1, -11.0, Math.PI / 2);
  addBookshelf(18.9, 1, 9.6, -Math.PI / 2);
  addBrokenTable(-12.2, 1, -12.4, 0.12, 0.06);
  addCrate(12.2, 1, 13.4, 0.82, 0.22);
  addCrate(-17.8, 2, 11.8, 0.92, 0.15);
  addBrokenTable(-11.2, 2, -5.6, 0.1, 0.09);
  addBookshelf(-4.4, 3, -15.1, 0);
  addBookshelf(4.4, 3, -15.1, 0);
  addCrate(16.8, 3, 13.6, 0.9, 0.35);
  addBrokenTable(16.8, 3, -5.2, 0.1, 0.07);
  // Floor 4 props (Belfry, Sanctum & Observatory)
  addBookshelf(-4.4, 4, -15.1, 0);
  addBookshelf(4.4, 4, -15.1, 0);
  addCrate(17.4, 4, 13.2, 0.88, 0.25);
  addBrokenTable(-17.4, 4, -4.6, 0.12, 0.06);

  // Scattered fallen plaster chunks & decaying floor debris along all 5 floors
  const debrisRng = mulberry32(3131);
  for (let i = 0; i < 80; i++) {
    const fl = (i % 5) as 0 | 1 | 2 | 3 | 4;
    const dx = (debrisRng() - 0.5) * 34;
    const dz = (debrisRng() - 0.5) * 26;
    crateBatch.add(dx, fl * 4.0 + 0.04, dz, 0.18 + debrisRng() * 0.28, 0.06, 0.16 + debrisRng() * 0.24, 0, debrisRng() * Math.PI, 0);
  }

  ironBatch.build(scene);
  woodTrimBatch.build(scene);
  woodTreadBatch.build(scene);
  metalTreadBatch.build(scene);
  crateBatch.build(scene);
  bookSpineBatch.build(scene);
  pillarBatch.build(scene);

  // Specimen tanks in Floor 4 High Ritual Sanctum
  const fluidMat = new THREE.MeshBasicMaterial({
    color: 0x3b8c7c,
    transparent: true,
    opacity: 0.48,
  });
  for (const tx of [-2.8, 2.8]) {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.52, 0.35, 10), ironMat);
    base.position.set(tx, 16.175, -13.4);
    scene.add(base);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.25, 10), ironMat);
    cap.position.set(tx, 18.55, -13.4);
    scene.add(cap);
    const fluid = new THREE.Mesh(new THREE.CylinderGeometry(0.39, 0.39, 2.15, 10), fluidMat);
    fluid.position.set(tx, 17.4, -13.4);
    scene.add(fluid);
  }

  // ---- 11. LOOSE TELEKINETIC PROPS ----
  const looseProps: LooseProp[] = [];
  const debrisDefs: Array<[number, 0 | 1 | 2 | 3 | 4, number, 'box' | 'bottle' | 'book' | 'chair']> = [
    [-3.5, 0, 7.6, 'book'],
    [3.8, 0, 7.8, 'box'],
    [2.6, 0, 12.8, 'chair'],
    [-9.2, 0, 8.0, 'bottle'],
    [-12.5, 0, 9.5, 'book'],
    [-10.8, 0, -5.8, 'box'],
    [9.4, 0, 9.2, 'chair'],
    [9.2, 0, -6.5, 'bottle'],
    [-6.6, 1, 8.0, 'book'],
    [6.6, 1, 8.2, 'box'],
    [-11.8, 1, 7.8, 'chair'],
    [11.2, 1, -6.2, 'bottle'],
    [-2.4, 1, -9.8, 'box'],
    [2.8, 1, -10.2, 'book'],
    [-6.2, 2, -3.5, 'bottle'],
    [6.2, 2, -4.0, 'book'],
    [0.0, 2, -11.5, 'chair'],
    [10.8, 2, 4.4, 'box'],
    [13.4, 2, -6.8, 'bottle'],
    [-10.2, 2, 7.4, 'box'],
    [-4.2, 3, -10.8, 'book'],
    [4.4, 3, -10.6, 'bottle'],
    [16.2, 3, -5.4, 'box'],
    [-12.2, 3, 8.4, 'chair'],
    [-3.6, 4, -10.8, 'book'],
    [3.8, 4, -10.6, 'bottle'],
    [11.8, 4, -4.2, 'box'],
    [-16.8, 4, 8.8, 'chair'],
  ];

  const bottleMat = new THREE.MeshStandardMaterial({ color: 0x3b6358, roughness: 0.35 });
  const bookMat = new THREE.MeshStandardMaterial({ color: 0x5c3b2e, roughness: 0.88 });
  const propRng = mulberry32(909);

  for (const [x, floor, z, kind] of debrisDefs) {
    let mesh: THREE.Object3D;
    const baseY = floor * 4.0;
    if (kind === 'box') {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.34, 0.38), crateMat);
      mesh.position.set(x, baseY + 0.17, z);
    } else if (kind === 'bottle') {
      mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 0.38, 6), bottleMat);
      mesh.position.set(x, baseY + 0.19, z);
    } else if (kind === 'book') {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.08, 0.42), bookMat);
      mesh.position.set(x, baseY + 0.04, z);
    } else {
      const chair = new THREE.Group();
      const seat = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.07, 0.46), darkWoodMat);
      seat.position.y = 0.46;
      chair.add(seat);
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.56, 0.06), darkWoodMat);
      back.position.set(0, 0.75, 0.2);
      chair.add(back);
      for (const lx of [-0.2, 0.2]) {
        for (const lz of [-0.18, 0.18]) {
          const leg = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.46, 0.06), darkWoodMat);
          leg.position.set(lx, 0.23, lz);
          chair.add(leg);
        }
      }
      chair.position.set(x, baseY, z);
      mesh = chair;
    }
    mesh.rotation.y = propRng() * Math.PI * 2;
    scene.add(mesh);
    looseProps.push({
      mesh,
      basePos: mesh.position.clone(),
      baseRot: mesh.rotation.clone(),
      seed: propRng() * 50,
      lift: 0,
    });
  }

  // ---- 12. DRIFTING ASH / DUST MOTES ----
  const dustCount = 260;
  const dustPositions = new Float32Array(dustCount * 3);
  const dustRng = mulberry32(1212);
  for (let i = 0; i < dustCount; i++) {
    dustPositions[i * 3] = (dustRng() - 0.5) * 36;
    dustPositions[i * 3 + 1] = 0.4 + dustRng() * 18.8;
    dustPositions[i * 3 + 2] = (dustRng() - 0.5) * 28;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPositions, 3));
  const dustMat = new THREE.PointsMaterial({
    map: createSoftParticleTexture('rgba(205,228,222,0.62)', 'rgba(110,150,144,0.22)'),
    size: 0.2,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const dustPoints = new THREE.Points(dustGeo, dustMat);
  scene.add(dustPoints);

  // ---- 13. ANTI-GRAVITY TELEKINETIC PARTICLE WISPS ----
  const wispCount = 64;
  const wispPos = new Float32Array(wispCount * 3);
  const wispCol = new Float32Array(wispCount * 3);
  const wispRng = mulberry32(1414);
  for (let i = 0; i < wispCount; i++) {
    const s = wispRng() * Math.PI * 2;
    const rad = 0.9 + ((i * 0.73) % 5.6);
    wispPos[i * 3] = Math.cos(s) * rad;
    wispPos[i * 3 + 1] = (wispRng() - 0.25) * 3.0;
    wispPos[i * 3 + 2] = Math.sin(s) * rad;
    const isCrimson = wispRng() > 0.55;
    wispCol[i * 3] = isCrimson ? 0.96 : 0.64;
    wispCol[i * 3 + 1] = isCrimson ? 0.18 : 0.24;
    wispCol[i * 3 + 2] = isCrimson ? 0.34 : 0.98;
  }
  const wispGeo = new THREE.BufferGeometry();
  wispGeo.setAttribute('position', new THREE.BufferAttribute(wispPos, 3));
  wispGeo.setAttribute('color', new THREE.BufferAttribute(wispCol, 3));
  const wispMat = new THREE.PointsMaterial({
    map: createSoftParticleTexture('rgba(255,210,255,0.95)', 'rgba(180,60,255,0.35)'),
    size: 0.45,
    vertexColors: true,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const wispPoints = new THREE.Points(wispGeo, wispMat);
  wispPoints.visible = false;
  scene.add(wispPoints);

  const antiGravLight = new THREE.PointLight(0xa855f7, 0, 14, 1.4);
  scene.add(antiGravLight);

  function setAntiGravAura(active: boolean, center: THREE.Vector3, timeSec: number): void {
    const targetOp = active ? 0.85 : 0;
    wispMat.opacity = THREE.MathUtils.lerp(wispMat.opacity, targetOp, 0.15);
    wispPoints.visible = wispMat.opacity > 0.02;

    if (wispPoints.visible) {
      wispPoints.position.set(center.x, center.y + 1.0 + Math.sin(timeSec * 3.0) * 0.22, center.z);
      wispPoints.rotation.y = timeSec * 1.45;
    }
    antiGravLight.position.set(center.x, center.y + 1.4, center.z);
    antiGravLight.intensity = active ? 22 + Math.sin(timeSec * 14) * 5 : 0;
  }

  const rankedFixtures = flickerLights.map((_fl, idx) => ({ idx, distSq: 0 }));
  const zeroVec = new THREE.Vector3();
  const tmpColor = new THREE.Color();

  function update(
    dt: number,
    timeSec: number,
    viewerPos: THREE.Vector3,
    ghostPos: THREE.Vector3 | null,
    ghostAntiGrav: boolean,
    openedSpotId: string | null,
    occupiedSpotIds: Set<string>,
    openDoors: Set<string>,
    isGhostViewer: boolean
  ): void {
    dustPoints.position.set(
      Math.sin(timeSec * 0.22) * 0.55,
      Math.cos(timeSec * 0.18) * 0.28,
      Math.sin(timeSec * 0.2) * 0.55
    );
    // Very subtle cobweb breeze sway
    cobwebSwayGroup.position.x = Math.sin(timeSec * 0.9) * 0.025;
    // Gentle warm flicker on Floor 0 foyer sconces (no extra PointLight allocations)
    for (let i = 1; i < sconceMats.length; i++) {
      const f = 0.72 + Math.sin(timeSec * (8.5 + i * 2.1) + i * 1.7) * 0.18;
      tmpColor.setHex(0xf6b96c).multiplyScalar(f);
      sconceMats[i].color.copy(tmpColor);
    }

    for (let i = 0; i < flickerLights.length; i++) {
      const fl = flickerLights[i];
      fl.nextBurst -= dt;
      if (fl.nextBurst <= 0) {
        fl.burstTimer = fl.isBroken
          ? 0.08 + (Math.sin(timeSec * 11 + fl.seed) * 0.5 + 0.5) * 0.2
          : 0.22 + (Math.sin(timeSec * 7 + fl.seed) * 0.5 + 0.5) * 0.5;
        fl.nextBurst = fl.isBroken
          ? 2.2 + (Math.cos(timeSec * 5 + fl.seed) * 0.5 + 0.5) * 6.5
          : 2.0 + (Math.cos(timeSec * 3 + fl.seed) * 0.5 + 0.5) * 5.2;
      }
      let mult = fl.isBroken ? 0.04 : 0.78 + Math.sin(timeSec * 12 + fl.seed) * 0.08;
      if (fl.burstTimer > 0) {
        fl.burstTimer -= dt;
        const strobe = Math.sin(timeSec * 58 + fl.seed * 3);
        mult = fl.isBroken ? (strobe > 0.55 ? 0.95 : 0.03) : strobe > 0.25 ? 0.98 : 0.1;
      }
      fl.mult = mult;
      tmpColor.setHex(fl.tint).multiplyScalar(Math.min(1, mult));
      fl.fixtureMat.color.copy(tmpColor);

      const dx = fl.x - viewerPos.x;
      const dy = fl.y - viewerPos.y;
      const dz = fl.z - viewerPos.z;
      rankedFixtures[i].idx = i;
      rankedFixtures[i].distSq = dx * dx + dy * dy * 2.6 + dz * dz;
    }

    rankedFixtures.sort((a, b) => a.distSq - b.distSq);
    for (let p = 0; p < pooledLights.length; p++) {
      const fl = flickerLights[rankedFixtures[p].idx];
      const l = pooledLights[p];
      l.position.set(fl.x, fl.y, fl.z);
      l.color.setHex(fl.tint);
      l.intensity = fl.baseIntensity * fl.mult;
    }

    setAntiGravAura(ghostAntiGrav && Boolean(ghostPos), ghostPos ?? zeroVec, timeSec);

    for (const lp of looseProps) {
      if (!ghostAntiGrav && lp.lift < 0.01) continue;
      const dist = ghostPos ? lp.basePos.distanceTo(ghostPos) : 999;
      const affected = ghostAntiGrav && dist <= ANTIGRAV_AURA_RADIUS;
      const targetLift = affected
        ? (0.55 + (lp.seed % 1.0) * 1.15) * (1 - dist / (ANTIGRAV_AURA_RADIUS + 2.5))
        : 0;
      lp.lift = THREE.MathUtils.lerp(lp.lift, targetLift, Math.min(1, dt * 6));

      if (lp.lift > 0.02) {
        const wobble = Math.sin(timeSec * 8 + lp.seed);
        lp.mesh.position.set(
          lp.basePos.x + Math.sin(timeSec * 14 + lp.seed) * 0.045 * lp.lift,
          lp.basePos.y + lp.lift + wobble * 0.11,
          lp.basePos.z + Math.cos(timeSec * 12 + lp.seed) * 0.045 * lp.lift
        );
        lp.mesh.rotation.set(
          lp.baseRot.x + Math.sin(timeSec * 3.1 + lp.seed) * 0.22 * lp.lift,
          lp.baseRot.y + timeSec * 1.35 * (lp.seed % 2 > 1 ? 1 : -1) * Math.min(1, lp.lift),
          lp.baseRot.z + Math.cos(timeSec * 2.8 + lp.seed) * 0.18 * lp.lift
        );
      } else {
        lp.mesh.position.copy(lp.basePos);
        lp.mesh.rotation.copy(lp.baseRot);
        lp.lift = 0;
      }
    }

    for (const [id, dv] of doorVisuals) {
      const target = openDoors.has(id) ? 1.0 : 0.0;
      dv.openAmount = THREE.MathUtils.lerp(dv.openAmount, target, Math.min(1, dt * 9));
      const dGhost = ghostPos
        ? Math.hypot(dv.def.x - ghostPos.x, dv.def.z - ghostPos.z) +
          Math.abs(dv.def.y - ghostPos.y) * 0.5
        : 999;
      const rattle =
        ghostAntiGrav && !openDoors.has(id) && dGhost < ANTIGRAV_AURA_RADIUS
          ? Math.sin(timeSec * 26 + dv.def.x) * 0.08
          : 0;
      const angle = dv.openAmount * 1.48 + rattle;
      dv.pivotA.rotation.y = angle;
      if (dv.pivotB) dv.pivotB.rotation.y = -angle;
    }

    for (const [id, vis] of hidingSpots) {
      vis.targetOpen = openedSpotId === id ? 1.0 : 0.0;
      vis.openAmount = THREE.MathUtils.lerp(vis.openAmount, vis.targetOpen, Math.min(1, dt * 8));

      const distToGhost = ghostPos
        ? Math.hypot(vis.spot.x - ghostPos.x, vis.spot.z - ghostPos.z) +
          Math.abs(vis.spot.y - ghostPos.y) * 0.5
        : 999;
      const rattledByAntiGrav =
        ghostAntiGrav && isGhostViewer && occupiedSpotIds.has(id) && distToGhost < 8.5;

      if (vis.doorPivot) {
        const rattle = rattledByAntiGrav ? Math.sin(timeSec * 28) * 0.11 : 0;
        vis.doorPivot.rotation.y = vis.openAmount * 1.45 + rattle;
      }
      if (vis.curtainGroup) {
        const sway = Math.sin(timeSec * 1.8 + vis.spot.x) * 0.03;
        const rattle = rattledByAntiGrav ? Math.sin(timeSec * 24) * 0.12 : 0;
        vis.curtainGroup.rotation.x = -vis.openAmount * 0.55 + sway + rattle;
      }
    }
  }

  // ---- 14. DYNAMIC SINGLE KEY, HIDDEN ESCAPE DOOR & ABILITY FX ----
  const keyMeshes = new Map<string, THREE.Group>();
  const goldKeyMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
  const keyGlowMat = new THREE.MeshBasicMaterial({ color: 0xfde68a, transparent: true, opacity: 0.25, side: THREE.DoubleSide });
  const keyShaftGeo = new THREE.BoxGeometry(0.08, 0.56, 0.08);
  const keyBowGeo = new THREE.TorusGeometry(0.14, 0.04, 6, 12);
  const keyBitGeo = new THREE.BoxGeometry(0.18, 0.09, 0.06);
  const keyRingGeo = new THREE.RingGeometry(0.32, 0.44, 16);

  function ensureKeyMesh(k: KeySnapshot): THREE.Group {
    let g = keyMeshes.get(k.id);
    if (!g) {
      g = new THREE.Group();
      const shaft = new THREE.Mesh(keyShaftGeo, goldKeyMat);
      const bow = new THREE.Mesh(keyBowGeo, goldKeyMat);
      bow.position.y = 0.28;
      const bit = new THREE.Mesh(keyBitGeo, goldKeyMat);
      bit.position.set(0.09, -0.2, 0);
      const ring = new THREE.Mesh(keyRingGeo, keyGlowMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = -0.82;
      g.add(shaft, bow, bit, ring);
      scene.add(g);
      keyMeshes.set(k.id, g);
    }
    return g;
  }

  const escapeDoorVisuals = new Map<
    string,
    {
      group: THREE.Group;
      panel: THREE.Mesh;
      shimmer: THREE.MeshBasicMaterial;
      portal: THREE.Mesh;
      light: THREE.PointLight;
      floorRing: THREE.Mesh;
      floorRingMat: THREE.MeshBasicMaterial;
      signMat: THREE.MeshBasicMaterial;
      signTex: THREE.CanvasTexture;
      lastSignUnlocked: boolean;
    }
  >();
  const escPanelGeo = new THREE.BoxGeometry(2.1, 2.7, 0.22);
  const escFrameGeo = new THREE.PlaneGeometry(2.38, 2.98);
  const escPortalGeo = new THREE.PlaneGeometry(1.9, 2.55);
  const escPortalMat = new THREE.MeshBasicMaterial({ color: 0x10b981, transparent: true, opacity: 0.8, side: THREE.DoubleSide });
  const escFloorRingGeo = new THREE.RingGeometry(0.95, 1.32, 32);
  const escSignGeo = new THREE.PlaneGeometry(1.55, 0.42);
  const escBorderGeoV = new THREE.BoxGeometry(0.12, 2.86, 0.14);
  const escBorderGeoH = new THREE.BoxGeometry(2.34, 0.12, 0.14);
  const escTrimMat = new THREE.MeshStandardMaterial({
    color: 0x0f766e,
    emissive: 0x10b981,
    emissiveIntensity: 0.9,
    roughness: 0.32,
    metalness: 0.45,
  });

  function drawExitSignTexture(tex: THREE.CanvasTexture, unlocked: boolean): void {
    const c = tex.image as HTMLCanvasElement;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = unlocked ? '#064e3b' : '#0b2220';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.strokeStyle = unlocked ? '#34d399' : '#2dd4bf';
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, c.width - 10, c.height - 10);
    ctx.font = '900 58px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = unlocked ? '#34d399' : '#14b8a6';
    ctx.shadowBlur = 18;
    ctx.fillStyle = unlocked ? '#d1fae5' : '#99f6e4';
    ctx.fillText(unlocked ? 'ESCAPE!' : 'EXIT', c.width / 2, c.height / 2 + 2);
    tex.needsUpdate = true;
  }

  function ensureEscapeDoorVisual(ed: EscapeDoorSnapshot) {
    let vis = escapeDoorVisuals.get(ed.id);
    if (!vis) {
      const g = new THREE.Group();
      g.position.set(ed.x, ed.y, ed.z);
      g.rotation.y = ed.yaw;
      // Concealed false wall panel covering a brightly lit emerald EXIT frame
      const panel = new THREE.Mesh(escPanelGeo, darkWoodMat);
      panel.position.set(0, 1.35, 0);
      g.add(panel);
      // Glowing emerald door casing border so the exit reads clearly down dark corridors
      const leftTrim = new THREE.Mesh(escBorderGeoV, escTrimMat);
      leftTrim.position.set(-1.11, 1.43, 0.11);
      const rightTrim = new THREE.Mesh(escBorderGeoV, escTrimMat);
      rightTrim.position.set(1.11, 1.43, 0.11);
      const topTrim = new THREE.Mesh(escBorderGeoH, escTrimMat);
      topTrim.position.set(0, 2.82, 0.11);
      g.add(leftTrim, rightTrim, topTrim);
      // Soft emerald halo plane
      const shimmer = new THREE.MeshBasicMaterial({
        color: 0x34d399,
        transparent: true,
        opacity: 0.2,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const frameGlow = new THREE.Mesh(escFrameGeo, shimmer);
      frameGlow.position.set(0, 1.42, 0.15);
      g.add(frameGlow);
      // Open escape portal
      const portal = new THREE.Mesh(escPortalGeo, escPortalMat);
      portal.position.set(0, 1.3, 0.04);
      portal.visible = false;
      g.add(portal);
      // Overhead glowing EXIT / ESCAPE! placard
      const signCanvas = document.createElement('canvas');
      signCanvas.width = 384;
      signCanvas.height = 104;
      const signTex = new THREE.CanvasTexture(signCanvas);
      signTex.colorSpace = THREE.SRGBColorSpace;
      drawExitSignTexture(signTex, Boolean(ed.unlocked));
      const signMat = new THREE.MeshBasicMaterial({
        map: signTex,
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
      });
      const sign = new THREE.Mesh(escSignGeo, signMat);
      sign.position.set(0, 3.16, 0.22);
      g.add(sign);
      // Pulsing emerald floor ring directly in front of the door
      const floorRingMat = new THREE.MeshBasicMaterial({
        color: 0x34d399,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const floorRing = new THREE.Mesh(escFloorRingGeo, floorRingMat);
      floorRing.rotation.x = -Math.PI / 2;
      floorRing.position.set(0, 0.05, 1.05);
      g.add(floorRing);
      // Emerald hallway beacon light spilling onto nearby walls & floor
      const light = new THREE.PointLight(0x10b981, 10, 16, 1.5);
      light.position.set(0, 2.3, 1.25);
      g.add(light);

      scene.add(g);
      vis = { group: g, panel, shimmer, portal, light, floorRing, floorRingMat, signMat, signTex, lastSignUnlocked: Boolean(ed.unlocked) };
      escapeDoorVisuals.set(ed.id, vis);
    }
    return vis;
  }

  // Pooled spectral projectile meshes + event FX meshes
  const projGroup = new THREE.Group();
  const projGeo = new THREE.SphereGeometry(0.18, 8, 8);
  const projMat = new THREE.MeshBasicMaterial({ color: 0xf43f5e });
  const projPool: THREE.Mesh[] = [];
  scene.add(projGroup);

  const fxGroup = new THREE.Group();
  scene.add(fxGroup);
  const fxMeshes = new Map<string, THREE.Object3D>();

  function updateGameObjects(
    timeSec: number,
    serverTime: number,
    viewerPos: THREE.Vector3,
    viewerHasKey: boolean,
    keys: KeySnapshot[],
    escapeDoors: EscapeDoorSnapshot[],
    projectiles: ProjectileSnapshot[],
    events: WorldEvent[]
  ): void {
    // Only show the active rolled key (including updated dropped coordinates!)
    const activeKeyIds = new Set<string>();
    for (const k of keys) {
      activeKeyIds.add(k.id);
      const m = ensureKeyMesh(k);
      m.visible = !k.pickedUpBy;
      if (m.visible) {
        m.position.set(k.x, k.y + 0.95 + Math.sin(timeSec * 3.0 + k.x) * 0.14, k.z);
        m.rotation.y = timeSec * 1.8;
      }
    }
    for (const [id, m] of keyMeshes) {
      if (!activeKeyIds.has(id)) {
        m.visible = false;
      }
    }

    // Only show the active rolled hidden escape door (ghost only receives it once unlocked!)
    const activeDoorIds = new Set<string>();
    for (const ed of escapeDoors) {
      activeDoorIds.add(ed.id);
      const vis = ensureEscapeDoorVisual(ed);
      vis.group.visible = true;
      vis.group.position.set(ed.x, ed.y, ed.z);
      vis.group.rotation.y = ed.yaw;
      if (vis.lastSignUnlocked !== Boolean(ed.unlocked)) {
        vis.lastSignUnlocked = Boolean(ed.unlocked);
        drawExitSignTexture(vis.signTex, vis.lastSignUnlocked);
      }
      const dist = Math.hypot(viewerPos.x - ed.x, viewerPos.z - ed.z) + Math.abs(viewerPos.y - ed.y) * 0.8;
      const pulse = 0.72 + Math.sin(timeSec * (ed.unlocked ? 6.5 : 3.8)) * 0.28;
      if (ed.unlocked) {
        vis.panel.position.x = THREE.MathUtils.lerp(vis.panel.position.x, -1.9, 0.12);
        vis.portal.visible = true;
        vis.shimmer.opacity = 0.34 * pulse;
        vis.light.intensity = 22 * (0.85 + 0.15 * pulse);
        vis.light.distance = 22;
        vis.floorRingMat.opacity = 0.72 * pulse;
        const rs = 1.0 + Math.sin(timeSec * 5.0) * 0.12;
        vis.floorRing.scale.set(rs, rs, 1);
        vis.signMat.opacity = 1.0;
      } else {
        vis.panel.position.x = 0;
        vis.portal.visible = false;
        const maxShow = viewerHasKey ? 28.0 : 16.0;
        const prox = dist < maxShow ? 1 - dist / maxShow : 0;
        vis.shimmer.opacity = (viewerHasKey ? 0.14 + prox * 0.36 : 0.08 + prox * 0.22) * pulse;
        vis.light.intensity = (viewerHasKey ? 15 : 8.5) * (0.75 + 0.25 * pulse);
        vis.light.distance = viewerHasKey ? 20 : 14;
        vis.floorRingMat.opacity = (viewerHasKey ? 0.56 : 0.32) * pulse;
        const rs = 0.94 + Math.sin(timeSec * 3.2) * (viewerHasKey ? 0.14 : 0.07);
        vis.floorRing.scale.set(rs, rs, 1);
        vis.signMat.opacity = viewerHasKey ? 1.0 : 0.88;
      }
    }
    for (const [id, vis] of escapeDoorVisuals) {
      if (!activeDoorIds.has(id)) {
        vis.group.visible = false;
      }
    }

    // Projectiles
    while (projPool.length < projectiles.length) {
      const m = new THREE.Mesh(projGeo, projMat);
      projGroup.add(m);
      projPool.push(m);
    }
    for (let i = 0; i < projPool.length; i++) {
      const p = projectiles[i];
      if (p) {
        projPool[i].visible = true;
        projPool[i].position.set(p.x, p.y, p.z);
      } else {
        projPool[i].visible = false;
      }
    }

    // World events (Medic heal pulse, Ghost teleport smoke column, hit sparks)
    const aliveIds = new Set<string>();
    for (const ev of events) {
      if (ev.until <= serverTime) continue;
      aliveIds.add(ev.id);
      let obj = fxMeshes.get(ev.id);
      if (!obj) {
        if (ev.kind === 'heal_pulse') {
          obj = new THREE.Mesh(
            new THREE.RingGeometry(0.4, ev.radius, 24),
            new THREE.MeshBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.42, side: THREE.DoubleSide, depthWrite: false })
          );
          obj.rotation.x = -Math.PI / 2;
        } else if (ev.kind === 'teleport_warn') {
          obj = new THREE.Mesh(
            new THREE.CylinderGeometry(0.85, 1.1, 3.2, 12, 1, true),
            new THREE.MeshBasicMaterial({ color: 0x7e22ce, transparent: true, opacity: 0.48, side: THREE.DoubleSide, depthWrite: false })
          );
        } else if (ev.kind === 'hit_spark') {
          obj = new THREE.Mesh(
            new THREE.SphereGeometry(0.32, 8, 8),
            new THREE.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.85 })
          );
        } else {
          continue;
        }
        obj.position.set(ev.x, ev.kind === 'teleport_warn' ? ev.y + 1.5 : ev.y, ev.z);
        fxGroup.add(obj);
        fxMeshes.set(ev.id, obj);
      }
      if (ev.kind === 'heal_pulse') {
        const pulse = 0.75 + Math.sin(timeSec * 12) * 0.12;
        obj.scale.set(pulse, pulse, 1);
      } else if (ev.kind === 'teleport_warn') {
        obj.rotation.y = timeSec * 5.0;
      } else if (ev.kind === 'hit_spark') {
        const shrink = Math.max(0.1, (ev.until - serverTime) * 2.5);
        obj.scale.setScalar(shrink);
      }
    }
    for (const [id, obj] of fxMeshes) {
      if (!aliveIds.has(id)) {
        fxGroup.remove(obj);
        fxMeshes.delete(id);
      }
    }
  }

  return {
    hidingSpots,
    doors: doorVisuals,
    flickerLights,
    looseProps,
    update,
    updateGameObjects,
    setAntiGravAura,
  };
}
