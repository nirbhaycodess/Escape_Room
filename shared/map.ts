export type FloorIndex = 0 | 1 | 2 | 3 | 4;

export interface WallBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  kind: 'outer' | 'interior' | 'railing' | 'under_stair';
  floor: FloorIndex;
}

export interface FloorSlab {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  bottomY: number;
  topY: number;
  floor: FloorIndex;
}

export interface StairRamp {
  id: string;
  minX: number;
  maxX: number;
  zStart: number;
  zEnd: number;
  yStart: number;
  yEnd: number;
  material: 'grand_wood' | 'rusted_metal';
  fromFloor: 0 | 1 | 2 | 3;
  toFloor: 1 | 2 | 3 | 4;
}

export interface Rect2D {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface OpeningDef extends Rect2D {
  id: string;
  kind: 'atrium' | 'stairwell' | 'hatch';
  floor: 1 | 2 | 3 | 4;
}

export interface DoorDef {
  id: string;
  x: number;
  y: number;
  z: number;
  axis: 'x' | 'z';
  width: number;
  height: number;
  floor: FloorIndex;
  isDouble: boolean;
  isMetal: boolean;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export type HidingSpotType = 'locker' | 'alcove' | 'under_bed';

export interface HidingSpot {
  id: string;
  type: HidingSpotType;
  label: string;
  floor: FloorIndex;
  x: number;
  y: number;
  z: number;
  yaw: number;
  insideX: number;
  insideY: number;
  insideZ: number;
  exitX: number;
  exitY: number;
  exitZ: number;
}

export interface SpawnPoint {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface LightFixtureDef {
  x: number;
  y: number;
  z: number;
  floor: FloorIndex;
  rotY: number;
  isBroken: boolean;
  tint: number;
}

export interface WindowDef {
  x: number;
  y: number;
  z: number;
  normalX: number;
  normalZ: number;
  width: number;
  height: number;
  floor: FloorIndex;
}

export const BUILDING_HALF_W = 20;
export const BUILDING_HALF_D = 16;
export const OUTER_THICK = 0.6;
export const INNER_THICK = 0.4;
export const FLOOR_HEIGHT = 4.0;
export const SLAB_THICKNESS = 0.35;
export const ROOF_Y = 20.0;
export const INTERIOR_MAX_X = BUILDING_HALF_W - OUTER_THICK / 2;
export const INTERIOR_MAX_Z = BUILDING_HALF_D - OUTER_THICK / 2;

export const PLAYER_HEIGHT = 2.0;
export const MIN_PLAYER_RADIUS = 0.32;
export const SURVIVOR_RADIUS = 0.32;
export const GHOST_RADIUS = 0.32;
export const SURVIVOR_EYE_HEIGHT = 1.65;
export const GHOST_EYE_HEIGHT = 1.85;
export const MAX_GHOST_Y = 17.65; // fits beneath Floor 4 roof underside (19.65)
export const STEP_UP_HEIGHT = 0.72;
export const GRAVITY = 22.0;
export const ANTIGRAV_COOLDOWN = 14.0;
export const ANTIGRAV_DURATION = 4.5;
export const ANTIGRAV_FLOAT_SPEED = 5.6;
export const ANTIGRAV_AURA_RADIUS = 7.0;
export const HIDE_INTERACT_RANGE = 2.35;
export const DOOR_INTERACT_RANGE = 2.55;
export const INSPECT_INTERACT_RANGE = 2.65;

export const SURVIVOR_BASE_SPEED = 5.0;
export const GHOST_BASE_SPEED = 7.5; // exact 1.5x Survivor speed!
export const KEY_INTERACT_RANGE = 2.6;
export const ESCAPE_INTERACT_RANGE = 2.85;

export interface KeySpawnDef {
  id: string;
  label: string;
  x: number;
  y: number;
  z: number;
  floor: FloorIndex;
}

export interface EscapeDoorDef {
  id: string;
  label: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  floor: FloorIndex;
}

// 12 concealed Antique Key candidate spots across all 5 floors (1 chosen randomly per match)
export const KEY_SPAWNS: KeySpawnDef[] = [
  { id: 'key_f0_foyer', label: 'Foyer Cabinet Key', x: -8.2, y: 0.0, z: 12.6, floor: 0 },
  { id: 'key_f0_kitchen', label: 'Kitchen Pantry Key', x: -13.2, y: 0.0, z: -11.8, floor: 0 },
  { id: 'key_f0_morgue', label: 'Morgue Drawer Key', x: 13.4, y: 0.0, z: -11.4, floor: 0 },
  { id: 'key_f1_library', label: 'Library Shelf Key', x: -12.8, y: 4.0, z: 12.6, floor: 1 },
  { id: 'key_f1_suite', label: 'East Suite Key', x: 12.4, y: 4.0, z: -12.0, floor: 1 },
  { id: 'key_f1_hall', label: 'West Alcove Key', x: -12.6, y: 4.0, z: -11.6, floor: 1 },
  { id: 'key_f2_or', label: 'Surgical Tray Key', x: 16.8, y: 8.0, z: -12.2, floor: 2 },
  { id: 'key_f2_ward', label: 'Ward Corner Key', x: -12.6, y: 8.0, z: -12.0, floor: 2 },
  { id: 'key_f3_lab', label: 'Attic Lab Key', x: -12.4, y: 12.0, z: 12.2, floor: 3 },
  { id: 'key_f3_archive', label: 'Archive Desk Key', x: 12.8, y: 12.0, z: 12.0, floor: 3 },
  { id: 'key_f4_sanctum', label: 'Sanctum Altar Key', x: -2.4, y: 16.0, z: -11.6, floor: 4 },
  { id: 'key_f4_belfry', label: 'Belfry Cell Key', x: 12.2, y: 16.0, z: -11.8, floor: 4 },
];

// 6 concealed Hidden Escape Door candidate panels across all 5 floors (1 chosen randomly per match)
export const ESCAPE_DOOR_DEFS: EscapeDoorDef[] = [
  { id: 'esc_f0_vault', label: 'Cold Vault False Wall', x: 3.4, y: 0.0, z: -15.35, yaw: 0, floor: 0 },
  { id: 'esc_f0_service', label: 'West Service Panel', x: -12.4, y: 0.0, z: -15.35, yaw: 0, floor: 0 },
  { id: 'esc_f1_panel', label: 'Gallery False Wall', x: 3.6, y: 4.0, z: -15.35, yaw: 0, floor: 1 },
  { id: 'esc_f2_shutter', label: 'Ward Shuttered Door', x: -3.6, y: 8.0, z: -15.35, yaw: 0, floor: 2 },
  { id: 'esc_f3_archive', label: 'Archive Secret Door', x: 3.6, y: 12.0, z: -15.35, yaw: 0, floor: 3 },
  { id: 'esc_f4_hatch', label: 'Belfry Sealed Door', x: -3.6, y: 16.0, z: -15.35, yaw: 0, floor: 4 },
];

export const SURVIVOR_SPAWNS: SpawnPoint[] = [
  { x: -3.2, y: 0, z: 12.2, yaw: 0 },
  { x: 3.2, y: 0, z: 12.2, yaw: 0 },
  { x: -12.6, y: 4.0, z: 12.4, yaw: 0 },
  { x: 10.2, y: 0, z: 12.0, yaw: 0 },
];

export const GHOST_SPAWN: SpawnPoint = { x: 0, y: 16.0, z: -12.2, yaw: Math.PI };

// 8 walkable sloped staircases (2 independent routes between EVERY floor 0↔1↔2↔3↔4!)
export const STAIRS: StairRamp[] = [
  { id: 'grand_0_1', minX: -1.8, maxX: 1.8, zStart: 6.0, zEnd: -2.0, yStart: 0.0, yEnd: 4.0, material: 'grand_wood', fromFloor: 0, toFloor: 1 },
  { id: 'west_0_1', minX: -18.6, maxX: -15.4, zStart: 6.0, zEnd: -2.0, yStart: 0.0, yEnd: 4.0, material: 'rusted_metal', fromFloor: 0, toFloor: 1 },
  { id: 'east_1_2', minX: 15.4, maxX: 18.6, zStart: 6.0, zEnd: -2.0, yStart: 4.0, yEnd: 8.0, material: 'rusted_metal', fromFloor: 1, toFloor: 2 },
  { id: 'mid_w_1_2', minX: -13.4, maxX: -10.2, zStart: 6.0, zEnd: -2.0, yStart: 4.0, yEnd: 8.0, material: 'grand_wood', fromFloor: 1, toFloor: 2 },
  { id: 'west_2_3', minX: -18.6, maxX: -15.4, zStart: 6.0, zEnd: -2.0, yStart: 8.0, yEnd: 12.0, material: 'rusted_metal', fromFloor: 2, toFloor: 3 },
  { id: 'east_2_3', minX: 10.6, maxX: 13.8, zStart: 6.0, zEnd: -2.0, yStart: 8.0, yEnd: 12.0, material: 'rusted_metal', fromFloor: 2, toFloor: 3 },
  { id: 'east_3_4', minX: 15.4, maxX: 18.6, zStart: 6.0, zEnd: -2.0, yStart: 12.0, yEnd: 16.0, material: 'rusted_metal', fromFloor: 3, toFloor: 4 },
  { id: 'mid_w_3_4', minX: -13.4, maxX: -10.2, zStart: 6.0, zEnd: -2.0, yStart: 12.0, yEnd: 16.0, material: 'grand_wood', fromFloor: 3, toFloor: 4 },
];

export const FLOOR_OPENINGS: OpeningDef[] = [
  // Floor 1
  { id: 'atrium_f1', kind: 'atrium', floor: 1, minX: -5.2, maxX: 5.2, minZ: -2.0, maxZ: 6.0 },
  { id: 'west_stair_f1', kind: 'stairwell', floor: 1, minX: -18.6, maxX: -15.4, minZ: -2.0, maxZ: 6.0 },
  // Floor 2
  { id: 'atrium_f2', kind: 'atrium', floor: 2, minX: -4.4, maxX: 4.4, minZ: -2.0, maxZ: 6.0 },
  { id: 'east_stair_f2', kind: 'stairwell', floor: 2, minX: 15.4, maxX: 18.6, minZ: -2.0, maxZ: 6.0 },
  { id: 'mid_w_stair_f2', kind: 'stairwell', floor: 2, minX: -13.4, maxX: -10.2, minZ: -2.0, maxZ: 6.0 },
  { id: 'hatch_f2_drop', kind: 'hatch', floor: 2, minX: 9.2, maxX: 12.0, minZ: 8.8, maxZ: 11.6 },
  // Floor 3
  { id: 'atrium_f3', kind: 'atrium', floor: 3, minX: -3.8, maxX: 3.8, minZ: -2.0, maxZ: 6.0 },
  { id: 'west_stair_f3', kind: 'stairwell', floor: 3, minX: -18.6, maxX: -15.4, minZ: -2.0, maxZ: 6.0 },
  { id: 'east_stair_f3', kind: 'stairwell', floor: 3, minX: 10.6, maxX: 13.8, minZ: -2.0, maxZ: 6.0 },
  { id: 'hatch_f3_drop', kind: 'hatch', floor: 3, minX: -18.2, maxX: -15.4, minZ: 11.4, maxZ: 14.2 },
  // Floor 4 (Belfry & Sanctum)
  { id: 'atrium_f4', kind: 'atrium', floor: 4, minX: -3.2, maxX: 3.2, minZ: -2.0, maxZ: 6.0 },
  { id: 'east_stair_f4', kind: 'stairwell', floor: 4, minX: 15.4, maxX: 18.6, minZ: -2.0, maxZ: 6.0 },
  { id: 'mid_w_stair_f4', kind: 'stairwell', floor: 4, minX: -13.4, maxX: -10.2, minZ: -2.0, maxZ: 6.0 },
  { id: 'hatch_f4_drop', kind: 'hatch', floor: 4, minX: 9.2, maxX: 12.0, minZ: 8.8, maxZ: 11.6 },
];

function buildSlabsForFloor(floor: FloorIndex): FloorSlab[] {
  const topY = floor * FLOOR_HEIGHT;
  const bottomY = topY - SLAB_THICKNESS;
  if (floor === 0) {
    return [{
      minX: -BUILDING_HALF_W,
      maxX: BUILDING_HALF_W,
      minZ: -BUILDING_HALF_D,
      maxZ: BUILDING_HALF_D,
      bottomY,
      topY,
      floor,
    }];
  }

  const openings = FLOOR_OPENINGS.filter((o) => o.floor === floor);
  const xsSet = new Set<number>([-BUILDING_HALF_W, BUILDING_HALF_W]);
  const zsSet = new Set<number>([-BUILDING_HALF_D, BUILDING_HALF_D]);
  for (const o of openings) {
    xsSet.add(o.minX);
    xsSet.add(o.maxX);
    zsSet.add(o.minZ);
    zsSet.add(o.maxZ);
  }
  const xs = [...xsSet].sort((a, b) => a - b);
  const zs = [...zsSet].sort((a, b) => a - b);

  const slabs: FloorSlab[] = [];
  for (let i = 0; i < xs.length - 1; i++) {
    for (let j = 0; j < zs.length - 1; j++) {
      const minX = xs[i];
      const maxX = xs[i + 1];
      const minZ = zs[j];
      const maxZ = zs[j + 1];
      const cx = (minX + maxX) * 0.5;
      const cz = (minZ + maxZ) * 0.5;
      const isHole = openings.some((o) => cx > o.minX && cx < o.maxX && cz > o.minZ && cz < o.maxZ);
      if (!isHole && maxX - minX > 0.01 && maxZ - minZ > 0.01) {
        slabs.push({ minX, maxX, minZ, maxZ, bottomY, topY, floor });
      }
    }
  }
  return slabs;
}

export const FLOOR_SLABS: FloorSlab[] = [
  ...buildSlabsForFloor(0),
  ...buildSlabsForFloor(1),
  ...buildSlabsForFloor(2),
  ...buildSlabsForFloor(3),
  ...buildSlabsForFloor(4),
];

function makeWall(
  x1: number,
  x2: number,
  z1: number,
  z2: number,
  floor: FloorIndex,
  kind: WallBox['kind'] = 'interior',
  minYOverride?: number,
  maxYOverride?: number
): WallBox {
  const base = floor * FLOOR_HEIGHT;
  return {
    minX: Math.min(x1, x2),
    maxX: Math.max(x1, x2),
    minZ: Math.min(z1, z2),
    maxZ: Math.max(z1, z2),
    minY: minYOverride ?? base,
    maxY: maxYOverride ?? (kind === 'railing' ? base + 1.15 : base + (FLOOR_HEIGHT - SLAB_THICKNESS)),
    kind,
    floor,
  };
}

let doorSeq = 0;
const walls: WallBox[] = [];
const doors: DoorDef[] = [];

function registerDoor(floor: FloorIndex, x: number, z: number, axis: 'x' | 'z', width: number): void {
  const y = floor * FLOOR_HEIGHT;
  const height = 2.65;
  const halfT = 0.14;
  doors.push({
    id: `d${floor}_${doorSeq++}`,
    x,
    y,
    z,
    axis,
    width,
    height,
    floor,
    isDouble: width >= 2.45,
    isMetal: floor === 2 || floor === 4 && Math.abs(x) > 7.5 || (floor === 3 && Math.abs(x) > 8),
    minX: axis === 'x' ? x - width / 2 : x - halfT,
    maxX: axis === 'x' ? x + width / 2 : x + halfT,
    minY: y,
    maxY: y + height,
    minZ: axis === 'z' ? z - width / 2 : z - halfT,
    maxZ: axis === 'z' ? z + width / 2 : z + halfT,
  });
}

function addWallLineX(floor: FloorIndex, zCenter: number, xStart: number, xEnd: number, gaps: Array<[number, number]>, thick = INNER_THICK): void {
  const sorted = [...gaps].sort((a, b) => a[0] - b[0]);
  let cursor = xStart;
  for (const [g1, g2] of sorted) {
    if (g1 > cursor + 0.05) walls.push(makeWall(cursor, g1, zCenter - thick / 2, zCenter + thick / 2, floor));
    registerDoor(floor, (g1 + g2) / 2, zCenter, 'x', g2 - g1);
    cursor = g2;
  }
  if (xEnd > cursor + 0.05) walls.push(makeWall(cursor, xEnd, zCenter - thick / 2, zCenter + thick / 2, floor));
}

function addWallLineZ(floor: FloorIndex, xCenter: number, zStart: number, zEnd: number, gaps: Array<[number, number]>, thick = INNER_THICK): void {
  const sorted = [...gaps].sort((a, b) => a[0] - b[0]);
  let cursor = zStart;
  for (const [g1, g2] of sorted) {
    if (g1 > cursor + 0.05) walls.push(makeWall(xCenter - thick / 2, xCenter + thick / 2, cursor, g1, floor));
    registerDoor(floor, xCenter, (g1 + g2) / 2, 'z', g2 - g1);
    cursor = g2;
  }
  if (zEnd > cursor + 0.05) walls.push(makeWall(xCenter - thick / 2, xCenter + thick / 2, cursor, zEnd, floor));
}

function addUnderStairBoxes(s: StairRamp): void {
  const floor = s.fromFloor;
  const base = s.yStart;
  const span = s.zStart - s.zEnd;
  const rise = s.yEnd - s.yStart;
  const bands: Array<[number, number]> = [[0.42, 0.62], [0.62, 0.82], [0.82, 1.0]];
  for (const [t0, t1] of bands) {
    const zNear = s.zStart - t0 * span;
    const zFar = s.zStart - t1 * span;
    // Keep at least 0.65m below the stair ramp so Ghost (0.52m radius) & Survivors never snag!
    const maxY = base + t0 * rise - 0.65;
    if (maxY > base + 0.35) walls.push(makeWall(s.minX, s.maxX, zFar, zNear, floor, 'under_stair', base, maxY));
  }
}

for (const floor of [0, 1, 2, 3, 4] as const) {
  const base = floor * FLOOR_HEIGHT;
  const top = floor === 4 ? ROOF_Y : (floor + 1) * FLOOR_HEIGHT;
  walls.push(
    makeWall(-BUILDING_HALF_W, BUILDING_HALF_W, -BUILDING_HALF_D - OUTER_THICK / 2, -BUILDING_HALF_D + OUTER_THICK / 2, floor, 'outer', base, top),
    makeWall(-BUILDING_HALF_W, BUILDING_HALF_W, BUILDING_HALF_D - OUTER_THICK / 2, BUILDING_HALF_D + OUTER_THICK / 2, floor, 'outer', base, top),
    makeWall(-BUILDING_HALF_W - OUTER_THICK / 2, -BUILDING_HALF_W + OUTER_THICK / 2, -BUILDING_HALF_D, BUILDING_HALF_D, floor, 'outer', base, top),
    makeWall(BUILDING_HALF_W - OUTER_THICK / 2, BUILDING_HALF_W + OUTER_THICK / 2, -BUILDING_HALF_D, BUILDING_HALF_D, floor, 'outer', base, top),
  );
}

for (const s of STAIRS) addUnderStairBoxes(s);

// ---- FLOOR 0: Grand Foyer, Kitchen, Pantry, Morgue, Infirmary, Security, Storage ----
addWallLineZ(0, -7.0, -15.7, 15.7, [[-12.6, -10.4], [7.4, 9.6]]);
addWallLineZ(0, 7.0, -15.7, 15.7, [[-12.6, -10.4], [7.4, 9.6]]);
addWallLineX(0, 0, -15.0, -7.0, [[-12.2, -10.0]]);
walls.push(makeWall(-15.2, -14.8, -2.0, 6.0, 0, 'interior'));
addWallLineX(0, 0, 7.0, 19.7, [[9.2, 11.4], [15.4, 17.6]]);
addWallLineZ(0, 13.6, 0.2, 15.7, [[6.8, 9.0]]);
addWallLineX(0, -8.4, -7.0, 7.0, [[-3.8, -1.0]]);
addWallLineZ(0, 0, -15.7, -8.6, [[-13.0, -10.8]]); // Splits Morgue & Cold Vault!

// ---- FLOOR 1: Atrium Balcony, Master Bed, Library, Dining, Guest Suite, Study, Linen ----
addWallLineZ(1, -7.4, -15.7, 15.7, [[-10.6, -8.4], [10.4, 12.6]]);
addWallLineZ(1, 7.4, -15.7, 15.7, [[-10.6, -8.4], [10.4, 12.6]]);
walls.push(makeWall(-15.0, -14.6, -2.0, 6.0, 1, 'interior'));
walls.push(makeWall(-10.0, -9.6, -2.0, 6.0, 1, 'interior'));
walls.push(makeWall(14.8, 15.2, -2.0, 6.0, 1, 'interior'));
addWallLineX(1, -8.0, -19.7, -7.4, [[-13.8, -11.6]]);
addWallLineZ(1, -13.6, -15.7, -8.2, [[-13.0, -10.8]]); // Splits Master Bed & Bath!
addWallLineX(1, 0, 7.4, 14.8, [[10.0, 12.2]]);
addWallLineX(1, 9.0, -7.4, 7.4, [[-1.4, 1.4]]);
addWallLineX(1, -7.8, -7.4, 7.4, [[-1.2, 1.2]]);
walls.push(
  makeWall(-5.25, -5.05, -2.0, 6.0, 1, 'railing'),
  makeWall(5.05, 5.25, -2.0, 6.0, 1, 'railing'),
  makeWall(-5.25, 5.25, 5.85, 6.05, 1, 'railing'),
  makeWall(-5.25, -1.9, -2.05, -1.85, 1, 'railing'),
  makeWall(1.9, 5.25, -2.05, -1.85, 1, 'railing'),
  makeWall(-15.45, -15.25, -2.0, 6.0, 1, 'railing'),
  makeWall(-18.65, -15.25, 5.85, 6.05, 1, 'railing'),
);

// ---- FLOOR 2: Asylum Wards A/B/C/D, Operating Room, Observation, Sedation ----
addWallLineZ(2, -7.2, -15.7, 15.7, [[-10.6, -8.4], [10.4, 12.6]]);
addWallLineZ(2, 7.2, -15.7, 15.7, [[-10.6, -8.4], [10.4, 12.6]]);
walls.push(makeWall(-15.2, -14.8, -2.0, 6.0, 2, 'interior'));
walls.push(makeWall(-10.0, -9.6, -2.0, 6.0, 2, 'interior'));
walls.push(makeWall(14.2, 14.6, -2.0, 6.0, 2, 'interior'));
walls.push(makeWall(10.0, 10.4, -2.0, 6.0, 2, 'interior'));
addWallLineX(2, -7.6, -7.2, 7.2, [[-3.8, -1.6]]);
addWallLineZ(2, 0, -15.7, -7.8, [[-12.8, -10.6]]);
addWallLineX(2, -7.4, 7.2, 19.7, [[11.4, 13.6]]);
addWallLineZ(2, 13.6, -15.7, -7.6, [[-13.0, -10.8]]); // Splits OR & Recovery!
addWallLineX(2, -7.4, -19.7, -7.2, [[-13.0, -10.8]]);
addWallLineX(2, 8.4, -7.2, 7.2, [[-1.2, 1.2]]);
walls.push(
  makeWall(-4.45, -4.25, -2.0, 6.0, 2, 'railing'),
  makeWall(4.25, 4.45, -2.0, 6.0, 2, 'railing'),
  makeWall(-4.45, 4.45, 5.85, 6.05, 2, 'railing'),
  makeWall(-4.45, 4.45, -2.05, -1.85, 2, 'railing'),
  makeWall(15.25, 15.45, -2.0, 6.0, 2, 'railing'),
  makeWall(15.25, 18.65, 5.85, 6.05, 2, 'railing'),
  makeWall(-10.25, -10.05, -2.0, 6.0, 2, 'railing'),
  makeWall(-13.45, -10.05, 5.85, 6.05, 2, 'railing'),
  makeWall(9.15, 12.05, 8.7, 8.85, 2, 'railing'),
  makeWall(11.95, 12.1, 8.7, 11.65, 2, 'railing'),
);

// ---- FLOOR 3: Attic Lab, Ritual Chamber, Boiler Loft, Clocktower, Archive ----
addWallLineZ(3, -7.2, -15.7, 15.7, [[-10.6, -8.4], [10.4, 12.6]]);
addWallLineZ(3, 7.2, -15.7, 15.7, [[-10.6, -8.4], [10.4, 12.6]]);
walls.push(makeWall(-15.2, -14.8, -2.0, 6.0, 3, 'interior'));
walls.push(makeWall(-10.0, -9.6, -2.0, 6.0, 3, 'interior'));
walls.push(makeWall(10.0, 10.4, -2.0, 6.0, 3, 'interior'));
walls.push(makeWall(14.8, 15.2, -2.0, 6.0, 3, 'interior'));
addWallLineX(3, -7.6, -19.7, -7.2, [[-12.4, -10.2]]);
addWallLineX(3, -7.6, 7.2, 19.7, [[12.0, 14.2]]);
addWallLineX(3, -7.6, -7.2, 7.2, [[-3.8, -1.0]]);
addWallLineX(3, 8.4, -7.2, 7.2, [[-1.2, 1.2]]);
addWallLineZ(3, 0, -15.7, -7.8, [[-13.0, -10.8]]); // Splits Ritual & Archive!
walls.push(
  makeWall(-3.85, -3.65, -2.0, 6.0, 3, 'railing'),
  makeWall(3.65, 3.85, -2.0, 6.0, 3, 'railing'),
  makeWall(-3.85, 3.85, 5.85, 6.05, 3, 'railing'),
  makeWall(-3.85, 3.85, -2.05, -1.85, 3, 'railing'),
  makeWall(-15.45, -15.25, -2.0, 6.0, 3, 'railing'),
  makeWall(-18.65, -15.25, 5.85, 6.05, 3, 'railing'),
  makeWall(13.75, 13.95, -2.0, 6.0, 3, 'railing'),
  makeWall(10.55, 13.95, 5.85, 6.05, 3, 'railing'),
  makeWall(-18.25, -15.35, 11.3, 11.45, 3, 'railing'),
  makeWall(-15.45, -15.3, 11.3, 14.25, 3, 'railing'),
);

// ---- FLOOR 4: Belfry, Isolation Cells, Forbidden Records, High Sanctum, Observatory ----
addWallLineZ(4, -7.2, -15.7, 15.7, [[-10.6, -8.4], [10.4, 12.6]]);
addWallLineZ(4, 7.2, -15.7, 15.7, [[-10.6, -8.4], [10.4, 12.6]]);
walls.push(makeWall(-15.0, -14.6, -2.0, 6.0, 4, 'interior'));
walls.push(makeWall(-10.0, -9.6, -2.0, 6.0, 4, 'interior'));
walls.push(makeWall(14.8, 15.2, -2.0, 6.0, 4, 'interior'));
addWallLineX(4, -7.6, -19.7, -7.2, [[-14.0, -11.8]]);
addWallLineX(4, 0, -19.7, -15.0, [[-18.4, -16.2]]); // Isolation Cell door!
addWallLineX(4, -7.6, 7.2, 19.7, [[11.2, 13.4]]);
addWallLineZ(4, 13.6, -15.7, -7.8, [[-13.0, -10.8]]); // Splits Records & Sanctum!
addWallLineX(4, 0, 7.2, 14.8, [[10.0, 12.2]]);
addWallLineX(4, -7.6, -7.2, 7.2, [[-1.4, 1.4]]);
addWallLineZ(4, 0, 8.6, 15.7, [[11.2, 13.4]]); // Splits Observatory & Belfry!
addWallLineX(4, 8.4, -7.2, 7.2, [[-3.8, -1.6], [1.6, 3.8]]); // Twin double gallery doors!
walls.push(
  makeWall(-3.25, -3.05, -2.0, 6.0, 4, 'railing'),
  makeWall(3.05, 3.25, -2.0, 6.0, 4, 'railing'),
  makeWall(-3.25, 3.25, 5.85, 6.05, 4, 'railing'),
  makeWall(-3.25, 3.25, -2.05, -1.85, 4, 'railing'),
  makeWall(15.25, 15.45, -2.0, 6.0, 4, 'railing'),
  makeWall(15.25, 18.65, 5.85, 6.05, 4, 'railing'),
  makeWall(-10.25, -10.05, -2.0, 6.0, 4, 'railing'),
  makeWall(-13.45, -10.05, 5.85, 6.05, 4, 'railing'),
  // Hatch F4 drop curb
  makeWall(9.15, 12.05, 8.7, 8.85, 4, 'railing'),
  makeWall(11.95, 12.1, 8.7, 11.65, 4, 'railing'),
);

export const WALL_BOXES: WallBox[] = walls;
export const DOORS: DoorDef[] = doors;

function makeSpot(id: string, type: HidingSpotType, label: string, floor: FloorIndex, x: number, z: number, yaw: number): HidingSpot {
  const y = floor * FLOOR_HEIGHT;
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const insideOffset = type === 'under_bed' ? 0.0 : 0.08;
  const exitDist = type === 'under_bed' ? 1.5 : 1.15;
  return {
    id, type, label, floor, x, y, z, yaw,
    insideX: x + fx * insideOffset, insideY: y, insideZ: z + fz * insideOffset,
    exitX: x + fx * exitDist, exitY: y, exitZ: z + fz * exitDist,
  };
}

// 28 hiding spots spread across ALL 5 floors!
export const HIDING_SPOTS: HidingSpot[] = [
  // Floor 0 (6)
  makeSpot('h0_foyer_wardrobe', 'locker', 'Foyer Wardrobe', 0, -5.85, 12.2, -Math.PI / 2),
  makeSpot('h0_kitchen_table', 'under_bed', 'Kitchen Table', 0, -11.4, 11.4, 0),
  makeSpot('h0_pantry_alcove', 'alcove', 'Pantry Alcove', 0, -18.2, -13.8, Math.PI),
  makeSpot('h0_morgue_locker', 'locker', 'Morgue Cabinet', 0, -4.8, -14.5, Math.PI),
  makeSpot('h0_vault_alcove', 'alcove', 'Cold Vault Alcove', 0, 5.2, -14.3, Math.PI),
  makeSpot('h0_security_locker', 'locker', 'Security Locker', 0, 18.4, 12.6, Math.PI / 2),

  // Floor 1 (5)
  makeSpot('h1_master_bed', 'under_bed', 'Master Bed', 1, -17.0, -12.6, -Math.PI / 2),
  makeSpot('h1_library_alcove', 'alcove', 'Library Alcove', 1, -9.2, 14.2, 0),
  makeSpot('h1_gallery_wardrobe', 'locker', 'Gallery Wardrobe', 1, 5.6, 14.2, 0),
  makeSpot('h1_guest_bed', 'under_bed', 'Guest Suite Bed', 1, 16.8, -12.6, Math.PI / 2),
  makeSpot('h1_study_closet', 'alcove', 'North Study Closet', 1, -5.0, -14.3, Math.PI),

  // Floor 2 (6)
  makeSpot('h2_ward_a_bed', 'under_bed', 'Ward A Bed', 2, -4.6, -12.6, -Math.PI / 2),
  makeSpot('h2_ward_b_bed', 'under_bed', 'Ward B Bed', 2, 4.6, -12.6, Math.PI / 2),
  makeSpot('h2_or_locker', 'locker', 'Operating Locker', 2, 18.3, -12.2, Math.PI / 2),
  makeSpot('h2_recovery_alcove', 'alcove', 'Recovery Alcove', 2, 9.2, -14.3, Math.PI),
  makeSpot('h2_west_alcove', 'alcove', 'West Asylum Alcove', 2, -17.6, -13.8, Math.PI),
  makeSpot('h2_obs_wardrobe', 'locker', 'Observation Locker', 2, 4.8, 14.2, 0),

  // Floor 3 (5)
  makeSpot('h3_ritual_alcove', 'alcove', 'Ritual Alcove', 3, -5.2, -14.2, Math.PI),
  makeSpot('h3_archive_locker', 'locker', 'Archive Cabinet', 3, 5.2, -14.2, Math.PI),
  makeSpot('h3_lab_locker', 'locker', 'Lab Bio-Cabinet', 3, 18.3, -12.4, Math.PI / 2),
  makeSpot('h3_boiler_alcove', 'alcove', 'Boiler Loft Alcove', 3, 18.3, 13.4, Math.PI / 2),
  makeSpot('h3_clock_locker', 'locker', 'Clocktower Closet', 3, 4.8, 14.2, 0),

  // Floor 4 (6)
  makeSpot('h4_cell_bed', 'under_bed', 'Isolation Cell Cot', 4, -17.6, 12.6, -Math.PI / 2),
  makeSpot('h4_west_alcove', 'alcove', 'Upper West Alcove', 4, -17.6, -13.8, Math.PI),
  makeSpot('h4_sanctum_locker', 'locker', 'Sanctum Wardrobe', 4, -5.2, -14.2, Math.PI),
  makeSpot('h4_records_locker', 'locker', 'Records Cabinet', 4, 18.3, -12.2, Math.PI / 2),
  makeSpot('h4_belfry_alcove', 'alcove', 'Belfry Alcove', 4, -5.2, 14.2, 0),
  makeSpot('h4_observatory_desk', 'under_bed', 'Observatory Desk', 4, 4.6, 13.4, Math.PI / 2),
];

export const LIGHT_FIXTURES: LightFixtureDef[] = [
  // Floor 0
  { x: 0, y: 3.55, z: 10.6, floor: 0, rotY: 0, isBroken: false, tint: 0xb9d0ea },
  { x: -12.2, y: 3.55, z: 8.6, floor: 0, rotY: Math.PI / 2, isBroken: false, tint: 0xb7cbb3 },
  { x: -12.2, y: 3.55, z: -9.5, floor: 0, rotY: 0, isBroken: true, tint: 0x9ab0ca },
  { x: 10.2, y: 3.55, z: 9.2, floor: 0, rotY: 0, isBroken: false, tint: 0xb4cec4 },
  { x: 16.5, y: 3.55, z: -8.6, floor: 0, rotY: Math.PI / 2, isBroken: true, tint: 0xaabcc6 },
  { x: -3.2, y: 3.55, z: -12.2, floor: 0, rotY: 0, isBroken: false, tint: 0xa6bcd8 },
  // Floor 1
  { x: 0, y: 7.55, z: 12.2, floor: 1, rotY: 0, isBroken: false, tint: 0xb6cae4 },
  { x: 0, y: 7.55, z: -11.4, floor: 1, rotY: 0, isBroken: true, tint: 0xb4cec4 },
  { x: -10.4, y: 7.55, z: -11.6, floor: 1, rotY: 0, isBroken: false, tint: 0xc2cfe0 },
  { x: 12.6, y: 7.55, z: -10.8, floor: 1, rotY: Math.PI / 2, isBroken: false, tint: 0xb8cae2 },
  { x: 12.6, y: 7.55, z: 9.4, floor: 1, rotY: 0, isBroken: true, tint: 0xb8cec4 },
  // Floor 2
  { x: -3.6, y: 11.55, z: -11.6, floor: 2, rotY: 0, isBroken: false, tint: 0xa4d0c8 },
  { x: 3.6, y: 11.55, z: -11.6, floor: 2, rotY: 0, isBroken: true, tint: 0xb4c7de },
  { x: 0, y: 11.55, z: 12.0, floor: 2, rotY: 0, isBroken: false, tint: 0xd4b6b6 },
  { x: 10.6, y: 11.55, z: -11.4, floor: 2, rotY: 0, isBroken: false, tint: 0x9fc9c2 },
  { x: -13.6, y: 11.55, z: 11.8, floor: 2, rotY: 0, isBroken: true, tint: 0xb5c4d6 },
  // Floor 3
  { x: -3.6, y: 15.55, z: -12.0, floor: 3, rotY: 0, isBroken: false, tint: 0xcaaee0 },
  { x: 16.4, y: 15.55, z: -11.2, floor: 3, rotY: Math.PI / 2, isBroken: false, tint: 0x9bd2c8 },
  { x: 16.4, y: 15.55, z: 9.6, floor: 3, rotY: 0, isBroken: true, tint: 0xe0a5a0 },
  { x: -12.4, y: 15.55, z: 9.6, floor: 3, rotY: 0, isBroken: false, tint: 0xaec2da },
  { x: 0, y: 15.55, z: 12.0, floor: 3, rotY: 0, isBroken: true, tint: 0xc2d0e6 },
  // Floor 4
  { x: 0, y: 19.55, z: -12.0, floor: 4, rotY: 0, isBroken: false, tint: 0xb2d8d0 },
  { x: -16.8, y: 19.55, z: 9.8, floor: 4, rotY: 0, isBroken: true, tint: 0x9ec4c2 },
  { x: -16.8, y: 19.55, z: -11.2, floor: 4, rotY: 0, isBroken: false, tint: 0xcaaee0 },
  { x: 16.4, y: 19.55, z: -11.4, floor: 4, rotY: Math.PI / 2, isBroken: false, tint: 0x9ec4c2 },
  { x: 3.4, y: 19.55, z: 12.4, floor: 4, rotY: 0, isBroken: true, tint: 0xcbdad6 },
];

export const WINDOWS: WindowDef[] = [
  { x: -19.65, y: 2.0, z: 9.0, normalX: 1, normalZ: 0, width: 2.4, height: 1.8, floor: 0 },
  { x: 19.65, y: 2.0, z: -8.0, normalX: -1, normalZ: 0, width: 2.4, height: 1.8, floor: 0 },
  { x: 0, y: 6.0, z: -15.65, normalX: 0, normalZ: 1, width: 3.2, height: 2.0, floor: 1 },
  { x: -19.65, y: 6.0, z: -11.0, normalX: 1, normalZ: 0, width: 2.6, height: 1.9, floor: 1 },
  { x: 19.65, y: 6.0, z: 10.0, normalX: -1, normalZ: 0, width: 2.6, height: 1.9, floor: 1 },
  { x: 0, y: 10.0, z: 15.65, normalX: 0, normalZ: -1, width: 3.2, height: 2.0, floor: 2 },
  { x: -19.65, y: 10.0, z: -10.0, normalX: 1, normalZ: 0, width: 2.6, height: 1.9, floor: 2 },
  { x: 0, y: 14.0, z: -15.65, normalX: 0, normalZ: 1, width: 3.4, height: 2.1, floor: 3 },
  { x: 19.65, y: 14.0, z: -10.0, normalX: -1, normalZ: 0, width: 2.6, height: 1.9, floor: 3 },
  { x: -19.65, y: 14.0, z: 10.0, normalX: 1, normalZ: 0, width: 2.6, height: 1.9, floor: 3 },
  { x: 0, y: 18.0, z: -15.65, normalX: 0, normalZ: 1, width: 3.6, height: 2.2, floor: 4 },
  { x: 19.65, y: 18.0, z: -10.0, normalX: -1, normalZ: 0, width: 2.6, height: 1.9, floor: 4 },
  { x: -19.65, y: 18.0, z: 9.0, normalX: 1, normalZ: 0, width: 2.6, height: 1.9, floor: 4 },
];

export function getStairElevation(s: StairRamp, x: number, z: number, pad = 0.08): number | null {
  if (x < s.minX - pad || x > s.maxX + pad) return null;
  const minZ = Math.min(s.zStart, s.zEnd);
  const maxZ = Math.max(s.zStart, s.zEnd);
  if (z < minZ - pad || z > maxZ + pad) return null;
  const t = Math.max(0, Math.min(1, (s.zStart - z) / (s.zStart - s.zEnd)));
  return s.yStart + t * (s.yEnd - s.yStart);
}

/**
 * Computes a gentle camera pitch offset (radians) aligned with the current
 * staircase gradient along the viewer's forward direction.
 * Positive when ascending, negative when descending, 0 off-stairs or sideways.
 */
export function getStairSlopePitch(
  x: number,
  y: number,
  z: number,
  forwardX: number,
  forwardZ: number
): number {
  const fLen = Math.hypot(forwardX, forwardZ);
  if (fLen < 1e-4) return 0;
  const nfZ = forwardZ / fLen;
  for (const stair of STAIRS) {
    const sy = getStairElevation(stair, x, z, 0.14);
    if (sy === null || Math.abs(y - sy) > 0.65) continue;
    const dz = stair.zEnd - stair.zStart;
    if (Math.abs(dz) < 0.01) continue;
    const dy = stair.yEnd - stair.yStart;
    const ascendDirZ = Math.sign(dz) * Math.sign(dy || 1);
    const alignment = nfZ * ascendDirZ;
    const slopeAngle = Math.atan(Math.abs(dy / dz));
    const rawPitch = alignment * slopeAngle * 0.45;
    return Math.max(-0.24, Math.min(0.24, rawPitch));
  }
  return 0;
}

export function getSupportHeight(x: number, z: number, currentY: number, radius = 0.35): number {
  let bestY = 0;
  for (const slab of FLOOR_SLABS) {
    if (
      x >= slab.minX - radius * 0.45 &&
      x <= slab.maxX + radius * 0.45 &&
      z >= slab.minZ - radius * 0.45 &&
      z <= slab.maxZ + radius * 0.45
    ) {
      if (slab.topY <= currentY + STEP_UP_HEIGHT && slab.topY > bestY) bestY = slab.topY;
    }
  }
  for (const stair of STAIRS) {
    const sy = getStairElevation(stair, x, z, 0.22);
    if (sy !== null && sy <= currentY + STEP_UP_HEIGHT && sy > bestY) bestY = sy;
  }
  return bestY;
}

function pushOutBox(
  pos: { x: number; y: number; z: number },
  radius: number,
  b: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number }
): void {
  if (pos.y >= b.maxY - 0.14 || pos.y + PLAYER_HEIGHT <= b.minY + 0.14) return;
  const closestX = Math.max(b.minX, Math.min(pos.x, b.maxX));
  const closestZ = Math.max(b.minZ, Math.min(pos.z, b.maxZ));
  const dx = pos.x - closestX;
  const dz = pos.z - closestZ;
  const distSq = dx * dx + dz * dz;
  if (distSq < radius * radius) {
    if (distSq < 1e-8) {
      const penLeft = Math.abs(pos.x - b.minX);
      const penRight = Math.abs(b.maxX - pos.x);
      const penBack = Math.abs(pos.z - b.minZ);
      const penFront = Math.abs(b.maxZ - pos.z);
      const m = Math.min(penLeft, penRight, penBack, penFront);
      if (m === penLeft) pos.x = b.minX - radius;
      else if (m === penRight) pos.x = b.maxX + radius;
      else if (m === penBack) pos.z = b.minZ - radius;
      else pos.z = b.maxZ + radius;
    } else {
      const dist = Math.sqrt(distSq);
      const overlap = radius - dist;
      pos.x += (dx / dist) * overlap;
      pos.z += (dz / dist) * overlap;
    }
  }
}

export function resolveWallCollisions(
  pos: { x: number; y: number; z: number },
  radius: number,
  openDoors?: Set<string>,
  wallPhase = false
): void {
  const clearR = Math.max(MIN_PLAYER_RADIUS, radius);
  // Always keep every player strictly inside the outer house perimeter!
  pos.x = Math.max(-INTERIOR_MAX_X + clearR, Math.min(INTERIOR_MAX_X - clearR, pos.x));
  pos.z = Math.max(-INTERIOR_MAX_Z + clearR, Math.min(INTERIOR_MAX_Z - clearR, pos.z));
  for (const b of WALL_BOXES) {
    if (wallPhase && b.kind !== 'outer') continue;
    // Never let an under-stair support box snag a player actively climbing/descending that staircase
    if (b.kind === 'under_stair') {
      let onStairAbove = false;
      for (const s of STAIRS) {
        if (s.fromFloor !== b.floor) continue;
        const sy = getStairElevation(s, pos.x, pos.z, clearR * 0.65);
        if (sy !== null && pos.y >= sy - 0.38) {
          onStairAbove = true;
          break;
        }
      }
      if (onStairAbove) continue;
    }
    pushOutBox(pos, clearR, b);
  }
  if (!wallPhase) {
    for (const d of DOORS) {
      if (openDoors && openDoors.has(d.id)) continue;
      pushOutBox(pos, clearR, d);
    }
  }
}

export interface MotionState {
  x: number;
  y: number;
  z: number;
  vy: number;
}

export function stepCharacterPhysics(
  state: MotionState,
  moveX: number,
  moveY: number,
  moveZ: number,
  speed: number,
  radius: number,
  dt: number,
  antiGravActive: boolean,
  openDoors?: Set<string>,
  wallPhase = false
): void {
  const clearR = Math.max(MIN_PLAYER_RADIUS, radius);
  const dxTotal = moveX * speed * dt;
  const dzTotal = moveZ * speed * dt;
  const distTotal = Math.hypot(dxTotal, dzTotal);
  // Sub-step horizontal motion (<= 0.14m/step) so sprints & lag spikes never snag or tunnel railings/walls
  const steps = Math.max(1, Math.min(10, Math.ceil(distTotal / 0.14)));
  const stepX = dxTotal / steps;
  const stepZ = dzTotal / steps;
  for (let s = 0; s < steps; s++) {
    state.x += stepX;
    state.z += stepZ;
    // Multi-pass circle-vs-AABB depenetration (3 passes) glides cleanly past doorway jambs & corners
    for (let pass = 0; pass < 3; pass++) {
      resolveWallCollisions(state, clearR, openDoors, wallPhase);
    }
  }

  const groundY = getSupportHeight(state.x, state.z, state.y, clearR);
  if (antiGravActive) {
    state.vy = 0;
    const prevY = state.y;
    let nextY = prevY + moveY * ANTIGRAV_FLOAT_SPEED * dt;
    // Clamp Anti-Gravity lift cleanly between current floor slab and ceiling slab clearance
    const headMargin = PLAYER_HEIGHT;
    const slabPad = Math.max(0.12, clearR * 0.4);
    if (nextY > prevY) {
      for (const slab of FLOOR_SLABS) {
        if (slab.floor === 0) continue;
        if (
          state.x > slab.minX + slabPad &&
          state.x < slab.maxX - slabPad &&
          state.z > slab.minZ + slabPad &&
          state.z < slab.maxZ - slabPad
        ) {
          if (slab.bottomY >= prevY + 0.35 && prevY + headMargin <= slab.bottomY + 0.35 && nextY + headMargin > slab.bottomY) {
            nextY = slab.bottomY - headMargin;
          }
        }
      }
    }
    state.y = Math.max(groundY, Math.min(MAX_GHOST_Y, nextY));
  } else {
    const isNearGround = state.y <= groundY + 0.09 && state.vy <= 0;
    const isSteppingDownRamp = state.y > groundY && state.y - groundY <= 0.55 && state.vy >= -2.8;
    if (isNearGround || isSteppingDownRamp) {
      state.y = Math.abs(state.y - groundY) <= 0.06
        ? groundY
        : state.y + (groundY - state.y) * Math.min(1, dt * 22);
      state.vy = 0;
    } else {
      state.vy -= GRAVITY * dt;
      state.y += state.vy * dt;
      if (state.y <= groundY) {
        state.y = groundY;
        state.vy = 0;
      }
      if (state.y > MAX_GHOST_Y) {
        state.y = MAX_GHOST_Y;
        state.vy = Math.min(0, state.vy);
      }
    }
  }
}

export function findNearestHidingSpot(x: number, y: number, z: number, maxDist: number, occupiedIds?: Set<string>): HidingSpot | null {
  let best: HidingSpot | null = null;
  let bestDist = maxDist;
  for (const s of HIDING_SPOTS) {
    if (occupiedIds && occupiedIds.has(s.id)) continue;
    if (Math.abs(y - s.y) > 1.65) continue;
    const d = Math.hypot(x - s.x, z - s.z);
    if (d < bestDist) {
      bestDist = d;
      best = s;
    }
  }
  return best;
}

export function findNearestDoor(x: number, y: number, z: number, maxDist = DOOR_INTERACT_RANGE): DoorDef | null {
  let best: DoorDef | null = null;
  let bestDist = maxDist;
  for (const d of DOORS) {
    if (Math.abs(y - d.y) > 1.65) continue;
    const dist = Math.hypot(x - d.x, z - d.z);
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  }
  return best;
}

/**
 * Anti-trap MTV unstick helper: if a door closes on top of a player or a state change
 * places a player overlapping a wall/doorframe, push them along the minimum translation
 * vector toward the nearest open floor cell rather than freezing them in place.
 */
export function unstickEntityFromDoorAndWalls(
  pos: { x: number; y: number; z: number },
  radius: number,
  openDoors?: Set<string>,
  closedDoor?: DoorDef | null
): void {
  const clearR = Math.max(MIN_PLAYER_RADIUS, radius);
  if (closedDoor && Math.abs(pos.y - closedDoor.y) < 1.8) {
    const inX = pos.x >= closedDoor.minX - clearR && pos.x <= closedDoor.maxX + clearR;
    const inZ = pos.z >= closedDoor.minZ - clearR && pos.z <= closedDoor.maxZ + clearR;
    if (inX && inZ) {
      const margin = 0.22 + clearR;
      if (closedDoor.axis === 'x') {
        pos.z = pos.z >= closedDoor.z ? closedDoor.maxZ + margin : closedDoor.minZ - margin;
      } else {
        pos.x = pos.x >= closedDoor.x ? closedDoor.maxX + margin : closedDoor.minX - margin;
      }
    }
  }
  for (let pass = 0; pass < 4; pass++) {
    resolveWallCollisions(pos, clearR, openDoors, false);
  }
}

export function getFloorFromY(y: number): FloorIndex {
  if (y >= 14.4) return 4;
  if (y >= 10.4) return 3;
  if (y >= 6.4) return 2;
  if (y >= 2.6) return 1;
  return 0;
}

export function isPointBlockedBySolid(
  x: number,
  y: number,
  z: number,
  openDoors?: Set<string>
): boolean {
  if (Math.abs(x) >= INTERIOR_MAX_X || Math.abs(z) >= INTERIOR_MAX_Z || y < 0 || y >= ROOF_Y - 0.1) {
    return true;
  }
  for (const b of WALL_BOXES) {
    if (b.kind === 'railing') continue;
    if (x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY && z >= b.minZ && z <= b.maxZ) {
      return true;
    }
  }
  for (const d of DOORS) {
    if (openDoors && openDoors.has(d.id)) continue;
    if (x >= d.minX && x <= d.maxX && y >= d.minY && y <= d.maxY && z >= d.minZ && z <= d.maxZ) {
      return true;
    }
  }
  for (const slab of FLOOR_SLABS) {
    if (slab.floor === 0) continue;
    if (x >= slab.minX && x <= slab.maxX && y >= slab.bottomY && y <= slab.topY && z >= slab.minZ && z <= slab.maxZ) {
      return true;
    }
  }
  return false;
}

/**
 * Direct line-of-sight check across walls, closed doors, and solid floor slabs.
 * Used authoritatively for Warden Ghost Freeze, Hypnotize gaze, and projectile rays.
 */
export function hasLineOfSight(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  openDoors?: Set<string>
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 0.2) return true;
  const steps = Math.ceil(dist / 0.4);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (isPointBlockedBySolid(ax + dx * t, ay + dy * t, az + dz * t, openDoors)) {
      return false;
    }
  }
  return true;
}

/**
 * Finds the first solid impact point along a ray (used for Ghost Lure sound placement).
 */
export function raycastSolid(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
  openDoors?: Set<string>
): { x: number; y: number; z: number } {
  const step = 0.45;
  let lastX = ox;
  let lastY = oy;
  let lastZ = oz;
  for (let d = step; d <= maxDist; d += step) {
    const px = ox + dx * d;
    const py = oy + dy * d;
    const pz = oz + dz * d;
    if (isPointBlockedBySolid(px, py, pz, openDoors)) {
      return { x: lastX, y: Math.max(0.2, lastY), z: lastZ };
    }
    lastX = px;
    lastY = py;
    lastZ = pz;
  }
  return { x: lastX, y: Math.max(0.2, lastY), z: lastZ };
}
