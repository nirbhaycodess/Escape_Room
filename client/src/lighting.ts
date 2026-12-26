import * as THREE from 'three';

export const FLOOR_HEIGHT = 3.6;

export type GraphicsQualityTier = 'low' | 'med' | 'high';

export interface FloorVisualPreset {
  floor: 0 | 1 | 2 | 3 | 4;
  name: string;
  fogColor: number;
  fogDensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  accentColor: number;
  accentIntensity: number;
  exposure: number;
  wallRoughness: number;
  floorRoughness: number;
  trimRoughness: number;
}

export const FLOOR_VISUAL_PRESETS: readonly FloorVisualPreset[] = [
  {
    floor: 0,
    name: 'Lobby & Cellar',
    fogColor: 0x12151a,
    fogDensity: 0.052,
    hemiSky: 0x5a687a,
    hemiGround: 0x1b1817,
    hemiIntensity: 0.62,
    accentColor: 0x9bb4d6,
    accentIntensity: 0.45,
    exposure: 1.08,
    wallRoughness: 0.90,
    floorRoughness: 0.52,
    trimRoughness: 0.62,
  },
  {
    floor: 1,
    name: 'Dining, Kitchen & Parlor',
    fogColor: 0x1c1510,
    fogDensity: 0.046,
    hemiSky: 0x8a6b4e,
    hemiGround: 0x241912,
    hemiIntensity: 0.68,
    accentColor: 0xffaa5e,
    accentIntensity: 0.55,
    exposure: 1.14,
    wallRoughness: 0.88,
    floorRoughness: 0.44,
    trimRoughness: 0.55,
  },
  {
    floor: 2,
    name: 'Library & Guest Wing',
    fogColor: 0x17161c,
    fogDensity: 0.048,
    hemiSky: 0x746b82,
    hemiGround: 0x1f1b24,
    hemiIntensity: 0.64,
    accentColor: 0xc7a982,
    accentIntensity: 0.48,
    exposure: 1.10,
    wallRoughness: 0.92,
    floorRoughness: 0.48,
    trimRoughness: 0.58,
  },
  {
    floor: 3,
    name: 'Asylum Ward & Gallery',
    fogColor: 0x101918,
    fogDensity: 0.055,
    hemiSky: 0x567a75,
    hemiGround: 0x141d1c,
    hemiIntensity: 0.60,
    accentColor: 0x6fd1c2,
    accentIntensity: 0.42,
    exposure: 1.06,
    wallRoughness: 0.84,
    floorRoughness: 0.34,
    trimRoughness: 0.66,
  },
  {
    floor: 4,
    name: 'Attic, Loft & Lab',
    fogColor: 0x151318,
    fogDensity: 0.058,
    hemiSky: 0x6b6273,
    hemiGround: 0x19151c,
    hemiIntensity: 0.58,
    accentColor: 0xd98a7c,
    accentIntensity: 0.40,
    exposure: 1.12,
    wallRoughness: 0.95,
    floorRoughness: 0.64,
    trimRoughness: 0.72,
  },
] as const;

export interface FloorLightingRig {
  renderer: THREE.WebGLRenderer;
  fog: THREE.FogExp2;
  hemiLight: THREE.HemisphereLight;
  accentLight?: THREE.Light;
  quality: GraphicsQualityTier;
}

export interface FloorTransitionState {
  currentFloor: number;
  targetFloor: number;
  blendFactor: number;
  currentFogColor: THREE.Color;
  currentHemiSky: THREE.Color;
  currentHemiGround: THREE.Color;
  currentAccentColor: THREE.Color;
  currentFogDensity: number;
  currentHemiIntensity: number;
  currentAccentIntensity: number;
  currentExposure: number;
}

export function getQualityExposureOffset(quality: GraphicsQualityTier): number {
  switch (quality) {
    case 'low':
      return 0.05;
    case 'med':
      return 0;
    case 'high':
      return -0.06;
  }
}

export function createFloorTransitionState(initialFloor = 0): FloorTransitionState {
  const clamped = Math.max(0, Math.min(FLOOR_VISUAL_PRESETS.length - 1, Math.round(initialFloor)));
  const preset = FLOOR_VISUAL_PRESETS[clamped];
  return {
    currentFloor: clamped,
    targetFloor: clamped,
    blendFactor: 1,
    currentFogColor: new THREE.Color(preset.fogColor),
    currentHemiSky: new THREE.Color(preset.hemiSky),
    currentHemiGround: new THREE.Color(preset.hemiGround),
    currentAccentColor: new THREE.Color(preset.accentColor),
    currentFogDensity: preset.fogDensity,
    currentHemiIntensity: preset.hemiIntensity,
    currentAccentIntensity: preset.accentIntensity,
    currentExposure: preset.exposure,
  };
}

const tmpFogColor = new THREE.Color();
const tmpFogColorB = new THREE.Color();
const tmpHemiSky = new THREE.Color();
const tmpHemiSkyB = new THREE.Color();
const tmpHemiGround = new THREE.Color();
const tmpHemiGroundB = new THREE.Color();
const tmpAccent = new THREE.Color();
const tmpAccentB = new THREE.Color();

/**
 * Smoothly blends FogExp2, HemisphereLight, optional accent light, and
 * ACESFilmicToneMapping exposure across Floors 0–4 based on the active
 * camera/spectate Y height (including Anti-Gravity hover and death spectate).
 */
export function updateFloorLightingTransition(
  rig: FloorLightingRig,
  state: FloorTransitionState,
  cameraY: number,
  dt: number
): FloorVisualPreset {
  const maxFloor = FLOOR_VISUAL_PRESETS.length - 1;
  const continuousFloor = THREE.MathUtils.clamp(cameraY / FLOOR_HEIGHT, 0, maxFloor);
  const fLow = Math.floor(continuousFloor);
  const fHigh = Math.min(maxFloor, fLow + 1);
  const frac = continuousFloor - fLow;

  const pA = FLOOR_VISUAL_PRESETS[fLow];
  const pB = FLOOR_VISUAL_PRESETS[fHigh];

  const targetFloor = Math.round(continuousFloor);
  if (targetFloor !== state.targetFloor) {
    state.targetFloor = targetFloor;
    state.blendFactor = 0;
  }

  const safeDt = Math.max(0.001, Math.min(0.1, dt));
  const alpha = 1 - Math.exp(-4.5 * safeDt);
  state.blendFactor = Math.min(1, state.blendFactor + alpha * (1 - state.blendFactor) + safeDt * 0.25);

  tmpFogColor.setHex(pA.fogColor).lerp(tmpFogColorB.setHex(pB.fogColor), frac);
  tmpHemiSky.setHex(pA.hemiSky).lerp(tmpHemiSkyB.setHex(pB.hemiSky), frac);
  tmpHemiGround.setHex(pA.hemiGround).lerp(tmpHemiGroundB.setHex(pB.hemiGround), frac);
  tmpAccent.setHex(pA.accentColor).lerp(tmpAccentB.setHex(pB.accentColor), frac);

  const targetFogDensity = THREE.MathUtils.lerp(pA.fogDensity, pB.fogDensity, frac);
  const targetHemiIntensity = THREE.MathUtils.lerp(pA.hemiIntensity, pB.hemiIntensity, frac);
  const targetAccentIntensity = THREE.MathUtils.lerp(pA.accentIntensity, pB.accentIntensity, frac);
  const targetExposure =
    THREE.MathUtils.lerp(pA.exposure, pB.exposure, frac) + getQualityExposureOffset(rig.quality);

  state.currentFogColor.lerp(tmpFogColor, alpha);
  state.currentHemiSky.lerp(tmpHemiSky, alpha);
  state.currentHemiGround.lerp(tmpHemiGround, alpha);
  state.currentAccentColor.lerp(tmpAccent, alpha);

  state.currentFogDensity = THREE.MathUtils.lerp(state.currentFogDensity, targetFogDensity, alpha);
  state.currentHemiIntensity = THREE.MathUtils.lerp(state.currentHemiIntensity, targetHemiIntensity, alpha);
  state.currentAccentIntensity = THREE.MathUtils.lerp(state.currentAccentIntensity, targetAccentIntensity, alpha);
  state.currentExposure = THREE.MathUtils.lerp(state.currentExposure, targetExposure, alpha);
  state.currentFloor = continuousFloor;

  rig.fog.color.copy(state.currentFogColor);
  rig.fog.density = state.currentFogDensity;

  rig.hemiLight.color.copy(state.currentHemiSky);
  rig.hemiLight.groundColor.copy(state.currentHemiGround);
  rig.hemiLight.intensity = state.currentHemiIntensity;

  if (rig.accentLight) {
    rig.accentLight.color.copy(state.currentAccentColor);
    rig.accentLight.intensity = state.currentAccentIntensity;
  }

  rig.renderer.toneMapping = THREE.ACESFilmicToneMapping;
  rig.renderer.toneMappingExposure = state.currentExposure;

  return FLOOR_VISUAL_PRESETS[targetFloor];
}

