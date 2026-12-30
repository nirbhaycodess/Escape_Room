import * as THREE from 'three';
import './game.css';
import { buildArena, createBloodPoolPBR } from './arena';
import {
  FLOOR_VISUAL_PRESETS,
  createFloorTransitionState,
  getQualityExposureOffset,
  updateFloorLightingTransition,
  type FloorLightingRig,
  type GraphicsQualityTier,
} from './lighting';
import { applyCorpsePose, applyReplicaVisual, createMedicAngelRig, createNunGhostRig, createRelicCrossWeapon, createTrackerPirateRig, createVeilShinobiRig, createWardenGojoRig, lerpAngle, setCharacterAnisotropyTier, updateReplicaShaderTime, yawToModelRotationY, type CharacterRig } from './characters';
import { MatchClient } from './net';
import type { DecoyReplica, DeathRemains, GhostId, HighPriorityEvent, RoomSnapshot, SurvivorClass, WorldEvent } from '../../shared/protocol';

const GHOST_ID: GhostId = 'nun_phantom';
const GHOST_LABEL = 'The Pale Nun';
const SURVIVOR_LABELS: Record<SurvivorClass, string> = {
  tracker: 'Tracker (Pirate)',
  medic: 'Medic (Healer Angel)',
  veil: 'Veil (Shinobi)',
  warden: 'Gojo (Freeze)',
};
const getSurvivorClassLabel = (cls: SurvivorClass): string => (cls === 'warden' ? 'GOJO' : cls.toUpperCase());
import {
  DOOR_INTERACT_RANGE,
  ESCAPE_DOOR_DEFS,
  ESCAPE_INTERACT_RANGE,
  GHOST_BASE_SPEED,
  GHOST_EYE_HEIGHT,
  GHOST_RADIUS,
  HIDING_SPOTS,
  HIDE_INTERACT_RANGE,
  INSPECT_INTERACT_RANGE,
  KEY_INTERACT_RANGE,
  KEY_SPAWNS,
  SURVIVOR_BASE_SPEED,
  SURVIVOR_EYE_HEIGHT,
  SURVIVOR_RADIUS,
  SURVIVOR_SPAWNS,
  findNearestDoor,
  findNearestHidingSpot,
  getFloorFromY,
  getStairSlopePitch,
  stepCharacterPhysics,
  type FloorIndex,
  type HidingSpot,
  type MotionState,
} from '../../shared/map';

// ---- Scene & Renderer (misty greenish-teal haunted mansion aesthetic) ----
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x091110);
scene.fog = new THREE.FogExp2(0x0b1514, 0.046);

// ---- Adaptive Graphics Quality Tier (Low / Med / High for Mobile, Tablet & Desktop) ----
type GraphicsTier = GraphicsQualityTier;
const isCoarsePointer = (): boolean =>
  Boolean(window.matchMedia?.('(pointer: coarse)').matches || navigator.maxTouchPoints > 0);
const detectDefaultGfxTier = (): GraphicsTier => {
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const w = Math.min(window.innerWidth, window.innerHeight);
  if ((mem && mem <= 3) || (isCoarsePointer() && w < 440)) return 'low';
  if (isCoarsePointer() || window.innerWidth <= 1280) return 'med';
  return 'high';
};
let gfxTier: GraphicsTier = detectDefaultGfxTier();
let touchControlsEnabled = isCoarsePointer();

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = false;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
document.body.appendChild(renderer.domElement);

const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.12, 140);

function applyGraphicsTier(tier: GraphicsTier): void {
  gfxTier = tier;
  setCharacterAnisotropyTier(tier);
  if (floorLightingRig) floorLightingRig.quality = tier;
  const dpr = window.devicePixelRatio || 1;
  const maxRatio = tier === 'low' ? 1.0 : tier === 'med' ? 1.25 : 1.5;
  renderer.setPixelRatio(Math.min(dpr, maxRatio));
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.near = 0.12;
  camera.far = 140;
  camera.updateProjectionMatrix();
  const shadowsOn = tier !== 'low';
  renderer.shadowMap.enabled = shadowsOn;
  const shadowSize = isCoarsePointer() ? 1024 : tier === 'high' ? 2048 : 1024;
  flashlight.castShadow = shadowsOn;
  flashlight.shadow.mapSize.set(shadowSize, shadowSize);
  flashlight.shadow.camera.near = 0.2;
  flashlight.shadow.camera.far = 36;
  flashlight.shadow.bias = -0.0005;
  flashlight.shadow.normalBias = 0.025;
  if (flashlight.shadow.map) {
    flashlight.shadow.map.dispose();
    flashlight.shadow.map = null;
  }
}
camera.rotation.order = 'YXZ';
scene.add(camera);

const ambient = new THREE.AmbientLight(0x1f302e, 0.25);
scene.add(ambient);
const hemi = new THREE.HemisphereLight(
  FLOOR_VISUAL_PRESETS[0].hemiSky,
  FLOOR_VISUAL_PRESETS[0].hemiGround,
  FLOOR_VISUAL_PRESETS[0].hemiIntensity
);
scene.add(hemi);
const moonDir = new THREE.DirectionalLight(
  FLOOR_VISUAL_PRESETS[0].accentColor,
  FLOOR_VISUAL_PRESETS[0].accentIntensity
);
moonDir.position.set(-14, 26, -16);
scene.add(moonDir);
const ghostFog = scene.fog as THREE.FogExp2;
ghostFog.color.setHex(FLOOR_VISUAL_PRESETS[0].fogColor);
ghostFog.density = FLOOR_VISUAL_PRESETS[0].fogDensity;

const floorLightingRig: FloorLightingRig = {
  renderer,
  fog: ghostFog,
  hemiLight: hemi,
  accentLight: moonDir,
  quality: gfxTier,
};
const floorTransitionState = createFloorTransitionState(0);

const arena = buildArena(scene);

// ---- First-Person Ghost Gothic Flared-Tip Relic Cross Viewmodel (attached to camera!) ----
const weaponGroup = new THREE.Group();
const fpRelicCross = createRelicCrossWeapon(0.68);
fpRelicCross.group.traverse((obj) => {
  const m = obj as THREE.Mesh;
  if (!m.isMesh) return;
  m.castShadow = false;
  m.receiveShadow = false;
  const mats = Array.isArray(m.material) ? m.material : [m.material];
  for (const mat of mats) {
    mat.depthTest = true;
    mat.depthWrite = true;
  }
});
// Tilt subtly forward-left so the pointed bloodied bottom arm aims menacingly downrange
fpRelicCross.group.rotation.set(-0.24, -0.34, 0.08);

const slashArcGeo = new THREE.RingGeometry(0.32, 0.40, 36, 1, -0.95, 1.9);
const slashArcMat = new THREE.MeshBasicMaterial({
  color: 0xfb7185,
  transparent: true,
  opacity: 0.72,
  side: THREE.DoubleSide,
  depthWrite: false,
});
const slashArc = new THREE.Mesh(slashArcGeo, slashArcMat);
slashArc.position.set(-0.08, -0.02, -0.44);
slashArc.rotation.set(0.28, -0.32, -0.95);
slashArc.visible = false;

weaponGroup.add(fpRelicCross.group, slashArc);
weaponGroup.position.set(0.36, -0.22, -0.58);
weaponGroup.visible = false;
camera.add(weaponGroup);

let weaponSwingTimer = 0;
let weaponCastPulseTimer = 0;
window.addEventListener('beforeunload', () => {
  fpRelicCross.dispose();
  slashArcGeo.dispose();
  slashArcMat.dispose();
});

// ---- Web Audio Engine (Anti-Grav hum, door creaks, spatial Lure sounds, pings) ----
class HorrorAudio {
  private ctx: AudioContext | null = null;
  private humGain: GainNode | null = null;
  private humOscA: OscillatorNode | null = null;
  private humOscB: OscillatorNode | null = null;
  private humFilter: BiquadFilterNode | null = null;
  private bgMusic: HTMLAudioElement;
  private ghostNearAudio: HTMLAudioElement;
  private ghostNearActive = false;
  private ghostNearDucking = false;
  private lastGhostNearAt = -999;
  private bgMuted = false;
  private bgTargetVol = 0.34;
  private unlocked = false;

  constructor() {
    this.bgMusic = new Audio('/audio/bg_horror.mp3');
    this.bgMusic.loop = true;
    this.bgMusic.preload = 'auto';
    this.bgMusic.volume = 0.34;

    this.ghostNearAudio = new Audio('/audio/ghost_near.mp3');
    this.ghostNearAudio.preload = 'auto';
    this.ghostNearAudio.volume = 0.65;
  }

  get isBgMuted(): boolean {
    return this.bgMuted;
  }

  toggleBgMusic(): boolean {
    this.bgMuted = !this.bgMuted;
    if (this.bgMuted) {
      this.bgMusic.pause();
      this.ghostNearAudio.pause();
    } else {
      this.bgMusic.volume = this.getEffectiveBgVolume();
      void this.bgMusic.play().catch(() => { /* wait for next gesture */ });
    }
    return this.bgMuted;
  }

  /**
   * Plays the chilling ghost-proximity stinger for living/hidden Survivors
   * when the Ghost closes within 14m, with proximity volume scaling and
   * hysteresis cooldown so it stays tense without spamming.
   */
  updateGhostProximity(dist: number, isActiveSurvivor: boolean, timeSec: number): void {
    if (!isActiveSurvivor || this.bgMuted) {
      this.ghostNearActive = false;
      this.setGhostNearDucking(false);
      if (!this.ghostNearAudio.paused && !isActiveSurvivor) {
        this.ghostNearAudio.pause();
        this.ghostNearAudio.currentTime = 0;
      }
      return;
    }

    const ENTER_DIST = 14.0;
    const EXIT_DIST = 17.5;
    const RETRIGGER_CD = 6.5;

    if (dist > EXIT_DIST) {
      this.ghostNearActive = false;
      this.setGhostNearDucking(false);
      return;
    }

    // Keep the duck active through the hysteresis band, then restore the BGM
    // only after the Ghost has clearly moved away from the Survivor.
    this.setGhostNearDucking(dist <= ENTER_DIST || this.ghostNearDucking);

    // Scale volume smoothly as Ghost closes in (0.32 at 14m -> 0.85 at <=3m)
    const closeness = Math.max(0, Math.min(1, 1 - (dist - 3) / 11));
    const vol = 0.32 + closeness * 0.53;
    this.ghostNearAudio.volume = vol;

    const shouldTrigger =
      dist <= ENTER_DIST &&
      (!this.ghostNearActive || timeSec - this.lastGhostNearAt >= RETRIGGER_CD) &&
      this.ghostNearAudio.paused;

    if (shouldTrigger) {
      this.ghostNearActive = true;
      this.lastGhostNearAt = timeSec;
      this.ghostNearAudio.currentTime = 0;
      void this.ghostNearAudio.play().catch(() => { /* autoplay blocked until gesture */ });
    }
  }

  setBgVolume(vol: number): void {
    const clamped = Math.max(0, Math.min(1, vol));
    this.bgTargetVol = clamped;
    this.applyBgVolume();
  }

  private getEffectiveBgVolume(): number {
    // Ghost proximity ducks the normal BGM target to 10% (a 90% reduction).
    return this.ghostNearDucking ? this.bgTargetVol * 0.1 : this.bgTargetVol;
  }

  private applyBgVolume(): void {
    if (this.bgMuted) return;
    const target = this.getEffectiveBgVolume();
    this.bgMusic.volume += (target - this.bgMusic.volume) * 0.25;
    if (Math.abs(this.bgMusic.volume - target) < 0.01) this.bgMusic.volume = target;
  }

  private setGhostNearDucking(active: boolean): void {
    this.ghostNearDucking = active;
    this.applyBgVolume();
  }

  unlock(): void {
    // Always try starting looping horror background soundtrack on user gesture
    if (!this.bgMuted && this.bgMusic.paused) {
      this.bgMusic.volume = this.getEffectiveBgVolume();
      void this.bgMusic.play().catch(() => { /* autoplay blocked until gesture */ });
    }
    if (this.unlocked) {
      if (this.ctx?.state === 'suspended') void this.ctx.resume();
      return;
    }
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AC();
      this.ctx = ctx;

      const oscA = ctx.createOscillator();
      const oscB = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      oscA.type = 'sawtooth';
      oscB.type = 'sine';
      oscA.frequency.value = 46;
      oscB.frequency.value = 69;
      filter.type = 'lowpass';
      filter.frequency.value = 180;
      gain.gain.value = 0;

      oscA.connect(filter);
      oscB.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      oscA.start();
      oscB.start();

      this.humOscA = oscA;
      this.humOscB = oscB;
      this.humFilter = filter;
      this.humGain = gain;
      this.unlocked = true;
    } catch {
      // Ignore audio errors on restricted contexts
    }
  }

  setAntiGravHum(intensity: number, timeSec: number): void {
    if (!this.ctx || !this.humGain || !this.humOscA || !this.humOscB || !this.humFilter) return;
    const clamped = Math.max(0, Math.min(1, intensity));
    this.humGain.gain.setTargetAtTime(clamped * 0.22, this.ctx.currentTime, 0.08);
    if (clamped > 0.01) {
      this.humOscA.frequency.setTargetAtTime(44 + Math.sin(timeSec * 5.2) * 6, this.ctx.currentTime, 0.05);
      this.humOscB.frequency.setTargetAtTime(66 + Math.cos(timeSec * 7.8) * 10, this.ctx.currentTime, 0.05);
      this.humFilter.frequency.setTargetAtTime(140 + clamped * 260, this.ctx.currentTime, 0.08);
    }
  }

  playLockerSfx(opening: boolean): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(opening ? 95 : 150, now);
    osc.frequency.exponentialRampToValueAtTime(opening ? 175 : 58, now + 0.16);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.14, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.26);
  }

  playDoorSfx(opening: boolean): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(opening ? 112 : 168, now);
    osc.frequency.exponentialRampToValueAtTime(opening ? 225 : 64, now + 0.26);
    filter.type = 'bandpass';
    filter.frequency.value = 420;
    filter.Q.value = 3.5;
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.12, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.32);
  }

  playFireSfx(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(95, now + 0.22);
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.25);
  }

  playRadarPing(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, now);
    gain.gain.setValueAtTime(0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  playSpatialLure(sound: 'footsteps' | 'door' | 'whisper', pan: number, vol: number): void {
    if (!this.ctx || vol < 0.02) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));

    if (sound === 'footsteps') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(110, now);
      osc.frequency.exponentialRampToValueAtTime(42, now + 0.12);
      gain.gain.setValueAtTime(vol * 0.24, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    } else if (sound === 'door') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(135, now);
      osc.frequency.exponentialRampToValueAtTime(240, now + 0.35);
      gain.gain.setValueAtTime(vol * 0.15, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
    } else {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(340, now);
      osc.frequency.exponentialRampToValueAtTime(220, now + 0.55);
      gain.gain.setValueAtTime(vol * 0.12, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
    }
    osc.connect(gain);
    gain.connect(panner);
    panner.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.62);
  }
}

const horrorAudio = new HorrorAudio();

// ---- Characters & Lights (NO hardcoded online rigs — driven solely by room.players!) ----
let soloSurvivorRigKind: SurvivorClass = 'warden';
let soloSurvivorRig: CharacterRig | null = null;
let soloGhostRig: CharacterRig | null = null;
const sState: MotionState = { x: SURVIVOR_SPAWNS[0].x, y: SURVIVOR_SPAWNS[0].y, z: SURVIVOR_SPAWNS[0].z, vy: 0 };
const gState: MotionState = { x: 2.1, y: 0, z: 10.6, vy: 0 };
let soloSurvivorYaw = SURVIVOR_SPAWNS[0].yaw;
let soloGhostYaw = Math.PI * 0.88;
type ExploreCamMode = '1p' | '3p' | 'front';
let exploreCamMode: ExploreCamMode = '1p';
let exploreOrbitAngle = 0;
let exploreAbilityPreviewUntil = 0;
let exploreGhostSwingUntil = 0;

const EXPLORE_FLOOR_SPOTS: Record<FloorIndex, { x: number; y: number; z: number; yaw: number }> = {
  0: { x: 0, y: 0, z: 12.2, yaw: 0 },
  1: { x: 0, y: 4, z: 11.2, yaw: 0 },
  2: { x: 0, y: 8, z: 11.2, yaw: 0 },
  3: { x: 0, y: 12, z: 11.2, yaw: 0 },
  4: { x: 0, y: 16, z: -8.5, yaw: 0 },
};

// Optional spawn-slot inspection beacons for pure offline MAP_EXPLORE (off by default)
const exploreSpawnMarkersGroup = new THREE.Group();
exploreSpawnMarkersGroup.visible = false;
scene.add(exploreSpawnMarkersGroup);
let exploreSpawnMarkersBuilt = false;

function makeExploreTagSprite(text: string, color: string): THREE.Sprite {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 96;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.font = '700 32px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(4, 10, 10, 0.85)';
  ctx.fillRect(10, 12, 492, 72);
  ctx.strokeStyle = color;
  ctx.lineWidth = 4;
  ctx.strokeRect(10, 12, 492, 72);
  ctx.fillStyle = color;
  ctx.fillText(text, 256, 48);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
  const sp = new THREE.Sprite(mat);
  sp.scale.set(2.8, 0.52, 1);
  sp.renderOrder = 30;
  return sp;
}

function buildExploreSpawnMarkers(): void {
  if (exploreSpawnMarkersBuilt) return;
  exploreSpawnMarkersBuilt = true;
  const keyGeo = new THREE.OctahedronGeometry(0.26, 0);
  const keyMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.9, depthTest: false });
  const keyPoleGeo = new THREE.CylinderGeometry(0.025, 0.025, 1.5, 6);
  const keyPoleMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.45 });
  for (const k of KEY_SPAWNS) {
    const m = new THREE.Mesh(keyGeo, keyMat);
    m.position.set(k.x, k.y + 1.2, k.z);
    m.renderOrder = 25;
    const pole = new THREE.Mesh(keyPoleGeo, keyPoleMat);
    pole.position.set(k.x, k.y + 0.75, k.z);
    const sp = makeExploreTagSprite(`KEY F${k.floor}: ${k.label.replace(' Key', '')}`, '#fbbf24');
    sp.position.set(k.x, k.y + 2.0, k.z);
    exploreSpawnMarkersGroup.add(m, pole, sp);
  }
  const doorGeo = new THREE.BoxGeometry(1.15, 2.15, 0.14);
  const doorMat = new THREE.MeshBasicMaterial({ color: 0x2dd4bf, wireframe: true, transparent: true, opacity: 0.85, depthTest: false });
  for (const d of ESCAPE_DOOR_DEFS) {
    const box = new THREE.Mesh(doorGeo, doorMat);
    box.position.set(d.x, d.y + 1.1, d.z);
    box.rotation.y = d.yaw;
    box.renderOrder = 25;
    const sp = makeExploreTagSprite(`DOOR F${d.floor}: ${d.label}`, '#5eead4');
    sp.position.set(d.x, d.y + 2.55, d.z);
    exploreSpawnMarkersGroup.add(box, sp);
  }
}

function setExploreSpawnMarkersVisible(show: boolean): void {
  if (show) buildExploreSpawnMarkers();
  exploreSpawnMarkersGroup.visible = show;
}

function createRigForSurvivorClass(kind: SurvivorClass): CharacterRig {
  return kind === 'warden'
    ? createWardenGojoRig()
    : kind === 'veil'
      ? createVeilShinobiRig()
      : kind === 'tracker'
        ? createTrackerPirateRig()
        : createMedicAngelRig();
}

function disposeRigEntry(rig: CharacterRig): void {
  scene.remove(rig.group);
  rig.dispose?.();
}

function createNameplate(name: string, role: 'survivor' | 'ghost'): THREE.Sprite {
  const safeName = name.trim().slice(0, 16) || 'Player';
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = '700 48px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.95)';
  ctx.shadowBlur = 8;
  ctx.lineWidth = 10;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.82)';
  ctx.strokeText(safeName, 256, 64);
  ctx.fillStyle = role === 'ghost' ? '#ff3344' : '#4da6ff';
  ctx.fillText(safeName, 256, 64);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: true,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(2.5, 0.625, 1);
  sprite.renderOrder = 20;
  scene.add(sprite);
  return sprite;
}

function ensureSoloRigs(): void {
  if (!soloSurvivorRig) {
    soloSurvivorRig = createRigForSurvivorClass(soloSurvivorRigKind);
    soloSurvivorRig.group.position.set(sState.x, sState.y, sState.z);
    scene.add(soloSurvivorRig.group);
  }
  if (!soloGhostRig) {
    soloGhostRig = createNunGhostRig();
    soloGhostRig.group.position.set(gState.x, gState.y, gState.z);
    scene.add(soloGhostRig.group);
  }
}

function setSoloSurvivorRig(kind: SurvivorClass): void {
  soloSurvivorRigKind = kind;
  if (soloSurvivorRig) {
    disposeRigEntry(soloSurvivorRig);
    soloSurvivorRig = null;
  }
  if (appMode === 'MAP_EXPLORE') {
    soloSurvivorRig = createRigForSurvivorClass(kind);
    soloSurvivorRig.group.position.set(sState.x, sState.y, sState.z);
    scene.add(soloSurvivorRig.group);
  }
}

function clearSoloRigs(): void {
  if (soloSurvivorRig) {
    disposeRigEntry(soloSurvivorRig);
    soloSurvivorRig = null;
  }
  if (soloGhostRig) {
    disposeRigEntry(soloGhostRig);
    soloGhostRig = null;
  }
  clearReplicaRigs();
  updateHealedAuraFor('solo_medic', false, 0, 0, 0, 0);
}

// Shared rising emerald heal aura pool for ANY Survivor inside Medic's heal radius
const healedAuraGroup = new THREE.Group();
scene.add(healedAuraGroup);
const healedAuraPool = new Map<string, { ring: THREE.Mesh; motes: THREE.Points; geo: THREE.BufferGeometry; seeds: Float32Array }>();
function updateHealedAuraFor(id: string, active: boolean, x: number, y: number, z: number, timeSec: number): void {
  let fx = healedAuraPool.get(id);
  if (!active) {
    if (fx) { fx.ring.visible = false; fx.motes.visible = false; }
    return;
  }
  if (!fx) {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.62, 24),
      new THREE.MeshBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false })
    );
    ring.rotation.x = -Math.PI / 2;
    const count = 16;
    const pos = new Float32Array(count * 3);
    const seeds = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      seeds[i] = i / count;
      const a = (i / count) * Math.PI * 2;
      pos[i * 3] = Math.cos(a) * 0.72;
      pos[i * 3 + 1] = seeds[i] * 2.0;
      pos[i * 3 + 2] = Math.sin(a) * 0.72;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const motes = new THREE.Points(
      geo,
      new THREE.PointsMaterial({ color: 0x6ee7b7, size: 0.16, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending })
    );
    healedAuraGroup.add(ring, motes);
    fx = { ring, motes, geo, seeds };
    healedAuraPool.set(id, fx);
  }
  fx.ring.visible = true;
  fx.motes.visible = true;
  const cycle = (timeSec * 1.1) % 1.0;
  fx.ring.position.set(x, y + 0.08, z);
  fx.ring.scale.set(0.9 + cycle * 2.2, 0.9 + cycle * 2.2, 1);
  (fx.ring.material as THREE.MeshBasicMaterial).opacity = (1 - cycle) * 0.6;
  fx.motes.position.set(x, y, z);
  const arr = fx.geo.attributes.position.array as Float32Array;
  for (let i = 0; i < fx.seeds.length; i++) {
    arr[i * 3 + 1] = 0.08 + ((timeSec * 1.0 + fx.seeds[i]) % 1.0) * 2.05;
  }
  fx.geo.attributes.position.needsUpdate = true;
}

const playerGlow = new THREE.PointLight(0x9ec4be, 3.2, 5.2, 1.9);
scene.add(playerGlow);

// First-person flashlight parented directly to the camera so it aims naturally with your gaze
// Physically scaled candela intensity for Three.js r155+ (decay=1.35 gives clear hallway & close-wall visibility)
const flashlight = new THREE.SpotLight(0xfff1d8, isCoarsePointer() ? 200 : 175, 40, 0.62, 0.58, 1.35);
flashlight.castShadow = false;
flashlight.position.set(0.14, -0.1, 0.06);
flashlight.target.position.set(0, -0.06, -12);
camera.add(flashlight);
camera.add(flashlight.target);

type PlayerRigEntry = { rig: CharacterRig; role: 'survivor' | 'ghost'; key: string; nameplate: THREE.Sprite };
const playerRigs = new Map<string, PlayerRigEntry>();
type ReplicaRigEntry = { rig: CharacterRig; fadeUntil: number };
const replicaRigs = new Map<string, ReplicaRigEntry>();
let latestRoom: RoomSnapshot | null = null;
const localSmoothPos = new THREE.Vector3(SURVIVOR_SPAWNS[0].x, SURVIVOR_SPAWNS[0].y, SURVIVOR_SPAWNS[0].z);
const localPredState: MotionState = { x: SURVIVOR_SPAWNS[0].x, y: SURVIVOR_SPAWNS[0].y, z: SURVIVOR_SPAWNS[0].z, vy: 0 };
let localSmoothInitialized = false;
type InterpSample = { t: number; x: number; y: number; z: number; yaw: number };
const remoteBuffers = new Map<string, InterpSample[]>();
const INTERP_DELAY_MS = 70;

function pushRemoteSample(id: string, sample: InterpSample): void {
  let buf = remoteBuffers.get(id);
  if (!buf) {
    buf = [];
    remoteBuffers.set(id, buf);
  }
  const prev = buf[buf.length - 1];
  if (prev && sample.t - prev.t < 8) return;
  buf.push(sample);
  if (buf.length > 10) buf.shift();
}

function sampleRemoteInterpolated(id: string, renderTime: number): InterpSample | null {
  const buf = remoteBuffers.get(id);
  if (!buf || buf.length === 0) return null;
  if (buf.length === 1 || renderTime <= buf[0].t) return buf[0];
  for (let i = 0; i < buf.length - 1; i++) {
    const a = buf[i];
    const b = buf[i + 1];
    if (renderTime >= a.t && renderTime <= b.t) {
      const span = Math.max(1, b.t - a.t);
      const k = (renderTime - a.t) / span;
      return {
        t: renderTime,
        x: a.x + (b.x - a.x) * k,
        y: a.y + (b.y - a.y) * k,
        z: a.z + (b.z - a.z) * k,
        yaw: lerpAngle(a.yaw, b.yaw, k),
      };
    }
  }
  return buf[buf.length - 1];
}

function clearPlayerRigs(): void {
  for (const [id, entry] of playerRigs) {
    disposeRigEntry(entry.rig);
    entry.nameplate.material.map?.dispose();
    entry.nameplate.material.dispose();
    scene.remove(entry.nameplate);
    updateHealedAuraFor(id, false, 0, 0, 0, 0);
  }
  playerRigs.clear();
  remoteBuffers.clear();
  clearReplicaRigs();
  clearRemainsAndBlood();
  localSmoothInitialized = false;
}

function setReplicaOpacity(rig: CharacterRig, opacity: number): void {
  const clamped = Math.max(0, Math.min(0.7, opacity));
  rig.group.traverse((obj) => {
    if (obj.userData?.isVfx) {
      obj.visible = false;
      return;
    }
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      material.transparent = true;
      material.opacity = clamped;
    }
  });
}

function disposeReplicaEntry(entry: ReplicaRigEntry): void {
  scene.remove(entry.rig.group);
  const disposedMats = new Set<THREE.Material>();
  entry.rig.group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    // Never dispose shared GLTF asset geometries cached by getMedicAngelAsset()!
    if (!mesh.userData?.isSharedAsset) {
      mesh.geometry.dispose();
    }
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      if (!disposedMats.has(material)) {
        disposedMats.add(material);
        material.dispose();
      }
    }
  });
  const trackedClones = entry.rig.group.userData?.replicaClonedMats as THREE.Material[] | undefined;
  if (trackedClones) {
    for (const m of trackedClones) {
      if (!disposedMats.has(m)) {
        disposedMats.add(m);
        m.dispose();
      }
    }
    trackedClones.length = 0;
  }
  entry.rig.dispose?.();
}

function clearReplicaRigs(): void {
  for (const entry of replicaRigs.values()) disposeReplicaEntry(entry);
  replicaRigs.clear();
}

function syncReplicaRigs(replicas: DecoyReplica[], phase: RoomSnapshot['phase'], serverTime: number, timeSec: number): void {
  if (phase !== 'IN_MATCH') {
    clearReplicaRigs();
    return;
  }

  updateReplicaShaderTime(timeSec);
  const seen = new Set<string>();
  for (const replica of replicas) {
    seen.add(replica.id);
    let entry = replicaRigs.get(replica.id);
    if (!entry) {
      const rig = createRigForSurvivorClass(replica.survivorClass);
      applyReplicaVisual(rig);
      scene.add(rig.group);
      entry = { rig, fadeUntil: 0 };
      replicaRigs.set(replica.id, entry);
    }
    entry.fadeUntil = 0;
    entry.rig.group.visible = true;
    entry.rig.group.position.set(replica.x, replica.y, replica.z);
    entry.rig.group.rotation.y = yawToModelRotationY(replica.yaw);
    // Gentle stationary idle hover/breathing (speed strictly 0)
    entry.rig.group.scale.setScalar(1 + Math.sin(timeSec * 2.2 + replica.id.length) * 0.01);
    entry.rig.updateAnimation(0, timeSec, { targetPos: null, healActive: false });
    const secondsLeft = Math.max(0, replica.expiresAt / 1000 - serverTime);
    const pulse = 0.88 + Math.sin(timeSec * 6.5 + replica.x) * 0.08;
    setReplicaOpacity(entry.rig, 0.62 * pulse * (secondsLeft < 1 ? secondsLeft : 1));
  }

  for (const [id, entry] of replicaRigs) {
    if (seen.has(id)) continue;
    if (entry.fadeUntil <= 0) entry.fadeUntil = timeSec + 0.7;
    const remaining = Math.max(0, entry.fadeUntil - timeSec);
    setReplicaOpacity(entry.rig, 0.62 * (remaining / 0.7));
    entry.rig.group.scale.setScalar(1 + (1 - remaining / 0.7) * 0.18);
    if (remaining <= 0) {
      disposeReplicaEntry(entry);
      replicaRigs.delete(id);
    }
  }
}

// ---- Persistent Horror Corpses, Expanding Blood Pools & Blood-Spatter Bursts ----
function setRigCastShadow(group: THREE.Object3D, cast: boolean): void {
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.castShadow = cast;
      mesh.receiveShadow = true;
    }
  });
}

const bloodPoolPBR = createBloodPoolPBR();
const bloodPoolMat = new THREE.MeshStandardMaterial({
  map: bloodPoolPBR.map,
  roughnessMap: bloodPoolPBR.roughnessMap,
  bumpMap: bloodPoolPBR.bumpMap,
  bumpScale: 0.045,
  color: 0xffffff,
  roughness: 0.18,
  metalness: 0.05,
  transparent: true,
  opacity: 0.96,
  polygonOffset: true,
  polygonOffsetFactor: -2,
  polygonOffsetUnits: -2,
});
const bloodPoolGeo = new THREE.CircleGeometry(1, 24);
type RemainsEntry = { group: THREE.Group; rig: CharacterRig; pool: THREE.Mesh; diedAt: number; targetRadius: number };
const remainsMeshes = new Map<string, RemainsEntry>();

type BloodBurstEntry = {
  points: THREE.Points;
  geo: THREE.BufferGeometry;
  mat: THREE.PointsMaterial;
  vels: Float32Array;
  age: number;
  maxAge: number;
};
const bloodBursts: BloodBurstEntry[] = [];
const seenBloodIds = new Set<string>();

function spawnBloodBurst(x: number, y: number, z: number, lethal: boolean): void {
  const count = lethal ? 36 : 16;
  const pos = new Float32Array(count * 3);
  const vels = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const spd = (lethal ? 2.8 : 1.8) * (0.35 + Math.random() * 0.85);
    pos[i * 3] = x + (Math.random() - 0.5) * 0.25;
    pos[i * 3 + 1] = y + (Math.random() - 0.5) * 0.3;
    pos[i * 3 + 2] = z + (Math.random() - 0.5) * 0.25;
    vels[i * 3] = Math.cos(a) * spd;
    vels[i * 3 + 1] = (lethal ? 2.2 : 1.4) + Math.random() * 1.8;
    vels[i * 3 + 2] = Math.sin(a) * spd;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({
    color: lethal ? 0x8b0816 : 0xb91c1c,
    size: lethal ? 0.14 : 0.1,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
  });
  const points = new THREE.Points(geo, mat);
  scene.add(points);
  bloodBursts.push({ points, geo, mat, vels, age: 0, maxAge: lethal ? 0.78 : 0.52 });
}

function spawnReplicaShatter(x: number, y: number, z: number): void {
  const count = 24;
  const pos = new Float32Array(count * 3);
  const vels = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const speed = 1.1 + Math.random() * 1.4;
    pos[i * 3] = x;
    pos[i * 3 + 1] = y;
    pos[i * 3 + 2] = z;
    vels[i * 3] = Math.cos(a) * speed;
    vels[i * 3 + 1] = 0.45 + Math.random() * 1.4;
    vels[i * 3 + 2] = Math.sin(a) * speed;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({ color: 0x8ffcff, size: 0.085, transparent: true, opacity: 0.9, depthWrite: false });
  const points = new THREE.Points(geo, mat);
  scene.add(points);
  bloodBursts.push({ points, geo, mat, vels, age: 0, maxAge: 0.7 });
}

function updateBloodBursts(dt: number): void {
  for (let i = bloodBursts.length - 1; i >= 0; i--) {
    const b = bloodBursts[i];
    b.age += dt;
    if (b.age >= b.maxAge) {
      scene.remove(b.points);
      b.geo.dispose();
      b.mat.dispose();
      bloodBursts.splice(i, 1);
      continue;
    }
    const arr = b.geo.attributes.position.array as Float32Array;
    const count = arr.length / 3;
    for (let j = 0; j < count; j++) {
      const idx = j * 3;
      b.vels[idx + 1] -= 9.8 * dt;
      arr[idx] += b.vels[idx] * dt;
      arr[idx + 1] += b.vels[idx + 1] * dt;
      arr[idx + 2] += b.vels[idx + 2] * dt;
    }
    b.geo.attributes.position.needsUpdate = true;
    b.mat.opacity = Math.max(0, 1 - b.age / b.maxAge);
  }
}

function syncRemains(remains: DeathRemains[], serverTime: number): void {
  const seen = new Set<string>();
  for (const rem of remains) {
    seen.add(rem.id);
    let entry = remainsMeshes.get(rem.id);
    if (!entry) {
      const floorY = Number.isFinite(rem.floorY) ? rem.floorY : rem.y;
      const group = new THREE.Group();
      group.position.set(rem.x, floorY, rem.z);
      group.visible = true;

      // Glossy dark-red blood pool decal directly beneath corpse at floorY + 0.015
      const pool = new THREE.Mesh(bloodPoolGeo, bloodPoolMat);
      pool.rotation.x = -Math.PI / 2;
      pool.position.y = 0.015;
      pool.scale.setScalar(0.25);
      pool.receiveShadow = true;
      pool.castShadow = false;
      group.add(pool);

      // Fallen/collapsed victim rig laid flat on floorY + 0.14 with glows/halos/particles hidden
      const rig = createRigForSurvivorClass(rem.survivorClass);
      applyCorpsePose(rig.group, rem.yaw);
      setRigCastShadow(rig.group, true);
      group.add(rig.group);

      scene.add(group);
      entry = { group, rig, pool, diedAt: rem.diedAt, targetRadius: rem.bloodRadius || 1.15 };
      remainsMeshes.set(rem.id, entry);
    }
    entry.group.visible = true;
    // Smoothly expand blood pool from 0.25m to 1.15m over the first 3 seconds after death
    const grow = Math.min(1, Math.max(0, (serverTime - entry.diedAt) / 3.0));
    const rad = 0.25 + grow * (entry.targetRadius - 0.25);
    entry.pool.scale.set(rad, rad * 0.92, 1);
  }
  for (const [id, entry] of remainsMeshes) {
    if (!seen.has(id)) {
      scene.remove(entry.group);
      entry.rig.dispose?.();
      remainsMeshes.delete(id);
    }
  }
}

function clearRemainsAndBlood(): void {
  for (const [, entry] of remainsMeshes) {
    scene.remove(entry.group);
    entry.rig.dispose?.();
  }
  remainsMeshes.clear();
  deathAnchor = null;
  lastDeathBannerText = '';
  deathBanner.style.display = 'none';
  for (const b of bloodBursts) {
    scene.remove(b.points);
    b.geo.dispose();
    b.mat.dispose();
  }
  bloodBursts.length = 0;
  seenBloodIds.clear();
}

// ---- Pointer Lock & First-Person Eye Camera ----
let yaw = 0;
let pitch = 0;
let smoothedStairPitch = 0;
let walkBobPhase = 0;
const sensitivity = 0.0024;
let hiddenYawOffset = 0;
let localFlashlightToggle = true;
let touchSprintToggle = false;
let touchRiseHeld = false;
let touchDescendHeld = false;
let joyX = 0;
let joyY = 0;
let joySprint = false;

// Persisted smartphone/tablet control preferences ("Sensi", left-handed swap, joystick mode)
type JoyMode = 'fixed' | 'floating';
type MobilePrefs = { sensX: number; sensY: number; leftHanded: boolean; joyMode: JoyMode };
const MOBILE_PREFS_KEY = 'escape_room_mobile_prefs_v1';
const clampSens = (v: number): number => Math.max(0.4, Math.min(2.2, Number.isFinite(v) ? v : 1.0));
function loadMobilePrefs(): MobilePrefs {
  const fallback: MobilePrefs = { sensX: 1.0, sensY: 0.85, leftHanded: false, joyMode: 'fixed' };
  try {
    const raw = window.localStorage.getItem(MOBILE_PREFS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<MobilePrefs>;
    return {
      sensX: clampSens(parsed.sensX ?? fallback.sensX),
      sensY: clampSens(parsed.sensY ?? fallback.sensY),
      leftHanded: Boolean(parsed.leftHanded),
      joyMode: parsed.joyMode === 'floating' ? 'floating' : 'fixed',
    };
  } catch {
    return fallback;
  }
}
let mobilePrefs: MobilePrefs = loadMobilePrefs();
function saveMobilePrefs(): void {
  try {
    window.localStorage.setItem(MOBILE_PREFS_KEY, JSON.stringify(mobilePrefs));
  } catch { /* storage blocked in private WebView */ }
}
// Right-thumb exponential look smoothing accumulators (micro-aim stability for Relic Cross & Hypnotize)
let lookTargetYawDelta = 0;
let lookTargetPitchDelta = 0;
let lookSmoothedYawVel = 0;
let lookSmoothedPitchVel = 0;
const TOUCH_BASE_LOOK_SENS_PHONE = 0.0056;
const TOUCH_BASE_LOOK_SENS_TABLET = 0.0044;
const TOUCH_LOOK_DEADZONE_PX = 0.6;

applyGraphicsTier(gfxTier);

renderer.domElement.addEventListener('click', () => {
  horrorAudio.unlock();
  if (touchControlsEnabled) return;
  try {
    const req = renderer.domElement.requestPointerLock as unknown as (() => Promise<void> | void) | undefined;
    const res = req?.call(renderer.domElement);
    if (res && typeof (res as Promise<void>).catch === 'function') {
      (res as Promise<void>).catch(() => { /* safe fallback on mobile/tablet */ });
    }
  } catch {
    // Pointer Lock unsupported or rejected — drag/keyboard fallback stays active
  }
});
renderer.domElement.addEventListener('contextmenu', (e) => e.preventDefault());

window.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement === renderer.domElement) {
    if (getCurrentHiddenSpot()) {
      hiddenYawOffset = Math.max(-0.42, Math.min(0.42, hiddenYawOffset - e.movementX * sensitivity));
      pitch = Math.max(-0.28, Math.min(0.28, pitch - e.movementY * sensitivity));
    } else {
      yaw -= e.movementX * sensitivity;
      pitch = Math.max(-1.25, Math.min(1.25, pitch - e.movementY * sensitivity));
    }
  }
});

// ---- Input ----
const keys = new Set<string>();
let queuedAbility: 0 | 1 | null = null;
let queuedReplica = false;
let queuedInteract = false;
let queuedFire = false;

const rotateOverlay = document.createElement('div');
rotateOverlay.className = 'er-rotate-lock';
rotateOverlay.setAttribute('role', 'alert');
rotateOverlay.innerHTML = `
  <div class="er-rotate-icon" aria-hidden="true"></div>
  <strong style="font-size:17px;letter-spacing:.08em;color:#5eead4">ROTATE TO LANDSCAPE</strong>
  <small style="max-width:260px;color:#9cb8b2">Escape Room runs in landscape mode only on mobile phones and tablets.</small>`;
document.body.appendChild(rotateOverlay);

const tryLockLandscape = (): void => {
  if (!isCoarsePointer()) return;
  try {
    const orient = screen.orientation as ScreenOrientation & { lock?: (mode: string) => Promise<void> };
    const res = orient?.lock?.('landscape');
    if (res && typeof res.catch === 'function') res.catch(() => { /* ignored on iOS Safari / non-fullscreen */ });
  } catch {
    // Unsupported browser — rotateOverlay enforces landscape visually
  }
};

const syncOrientationLock = (): void => {
  const mustRotate = isCoarsePointer() && window.innerHeight > window.innerWidth;
  rotateOverlay.classList.toggle('show', mustRotate);
  if (!mustRotate) tryLockLandscape();
};
window.addEventListener('orientationchange', syncOrientationLock);
window.addEventListener('resize', syncOrientationLock);
syncOrientationLock();

// Unlock looping background horror audio on first pointer interaction (incl. lobby buttons)
window.addEventListener('pointerdown', () => {
  horrorAudio.unlock();
  tryLockLandscape();
}, { once: true, passive: true });
window.addEventListener('keydown', (e) => {
  horrorAudio.unlock();
  if (e.code === 'Tab' || e.code === 'Space') e.preventDefault();
  if (!e.repeat) {
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    if (!typing && e.code === 'KeyF') queuedInteract = true;
    if (!typing && e.code === 'KeyT' && getActiveRole() === 'survivor') {
      toggleTorch();
    }
    if (!typing && e.code === 'KeyE' && inOnlineMatch() && getActiveRole() === 'survivor') queuedAbility = 0;
    if (!typing && e.code === 'KeyE' && getActiveRole() === 'survivor') {
      if (appMode === 'MAP_EXPLORE') {
        exploreAbilityPreviewUntil = soloClock + 2.6;
        pushSoloNotice(`Previewing ${getSurvivorClassLabel(soloSurvivorRigKind)} ability VFX`, 2.0);
      } else if (inOnlineMatch()) {
        queuedAbility = 0;
      }
    }
    if (!typing && e.code === 'KeyV' && appMode === 'MAP_EXPLORE') {
      const modes: ExploreCamMode[] = ['1p', '3p', 'front'];
      exploreCamMode = modes[(modes.indexOf(exploreCamMode) + 1) % modes.length];
      syncExplorePanelUI();
      pushSoloNotice(`Camera: ${exploreCamMode === '1p' ? 'First-Person' : exploreCamMode === '3p' ? 'Third-Person' : 'Front Inspect'} [V]`, 1.8);
    }
    if (!typing && (e.code === 'Digit3' || e.code === 'Numpad3' || e.code === 'KeyR') && getActiveRole() === 'survivor') queuedReplica = true;
    if (inOnlineMatch() && getActiveRole() === 'ghost') {
      if (e.code === 'Digit1' || e.code === 'Numpad1' || e.key === '1') {
        queuedAbility = 0; // Survivor Teleport
        weaponCastPulseTimer = 0.72;
      }
      if (e.code === 'Digit2' || e.code === 'Numpad2' || e.key === '2') {
        queuedAbility = 1; // Hypnotize Survivor
        weaponCastPulseTimer = 0.85;
      }
    }
  }
  keys.add(e.code);
});

window.addEventListener('keyup', (e) => keys.delete(e.code));

renderer.domElement.addEventListener('mousedown', (e) => {
  horrorAudio.unlock();
  if (e.button === 0) {
    if (inOnlineMatch() && getActiveRole() === 'ghost') {
      queuedFire = true;
    if (getActiveRole() === 'ghost') {
      if (inOnlineMatch()) {
        queuedFire = true;
      } else if (appMode === 'MAP_EXPLORE') {
        exploreGhostSwingUntil = soloClock + 0.42;
      }
      weaponSwingTimer = 0.28;
      horrorAudio.playFireSfx();
    }
  }
});

// ---- Live 3D Lobby Atmosphere (drifting dust motes + flickering foyer sconce) ----
const lobbyDustCount = 90;
const lobbyDustGeo = new THREE.BufferGeometry();
const lobbyDustPos = new Float32Array(lobbyDustCount * 3);
const lobbyDustBase = new Float32Array(lobbyDustCount * 3);
for (let i = 0; i < lobbyDustCount; i++) {
  const bx = (Math.random() - 0.5) * 14;
  const by = 0.6 + Math.random() * 4.2;
  const bz = -4 + Math.random() * 18;
  lobbyDustBase[i * 3] = bx;
  lobbyDustBase[i * 3 + 1] = by;
  lobbyDustBase[i * 3 + 2] = bz;
  lobbyDustPos[i * 3] = bx;
  lobbyDustPos[i * 3 + 1] = by;
  lobbyDustPos[i * 3 + 2] = bz;
}
lobbyDustGeo.setAttribute('position', new THREE.BufferAttribute(lobbyDustPos, 3));
const lobbyDustMat = new THREE.PointsMaterial({
  color: 0xd8d0c4,
  size: 0.06,
  transparent: true,
  opacity: 0.48,
  depthWrite: false,
});
const lobbyDust = new THREE.Points(lobbyDustGeo, lobbyDustMat);
scene.add(lobbyDust);

const lobbySconce = new THREE.PointLight(0xffa45b, 16, 22, 1.45);
lobbySconce.position.set(2.8, 2.7, 7.6);
scene.add(lobbySconce);

// ---- Shared Tabbed Codex (Win Conditions | Ghost Kit | Survivor Kits) ----
const buildCodexHTML = (prefix: string) => `
  <div class="er-codex-tabs" role="tablist">
    <button type="button" role="tab" class="er-codex-tab active" data-tab="win" aria-controls="${prefix}-win">Win Rules</button>
    <button type="button" role="tab" class="er-codex-tab" data-tab="ghost" aria-controls="${prefix}-ghost">Ghost Kit</button>
    <button type="button" role="tab" class="er-codex-tab" data-tab="surv" aria-controls="${prefix}-surv">Survivors</button>
  </div>
  <div id="${prefix}-win" class="er-codex-pane active" role="tabpanel">
    <div class="er-guide-grid two">
      <div class="er-guide-box ghost">
        <h4>The Pale Nun (nun_phantom)</h4>
        <ul class="er-guide-list">
          <li>Eliminate all <strong>4 Survivors</strong> (<strong>0</strong> alive, <strong>0</strong> escaped).</li>
          <li><strong>25 HP</strong> per Relic Cross hit (<strong>4 hits</strong> = kill).</li>
          <li><strong>1.5&times; speed</strong>, strictly <strong>no mini-map</strong> or radar.</li>
        </ul>
      </div>
      <div class="er-guide-box surv">
        <h4>Survivors (4v1 Escape)</h4>
        <ul class="er-guide-list">
          <li>Find the <strong>1 randomized hidden key</strong> across Floors <strong>0–4</strong>.</li>
          <li>Unlock the <strong>1 randomized hidden escape door</strong> and escape together.</li>
          <li><strong>&ge; 1</strong> escaper with no unescaped living Survivors left (or exit timer ends with <strong>&ge; 1</strong> escaper) wins.</li>
        </ul>
      </div>
    </div>
  </div>
  <div id="${prefix}-ghost" class="er-codex-pane" role="tabpanel">
    <div class="er-guide-box ghost">
      <h4>The Pale Nun — Gothic Relic Cross Kit</h4>
      <ul class="er-guide-list">
        <li><strong>Relic Cross Strike</strong> (<span class="er-keycap">LMB</span>): Heavy Gothic flared-tip cross melee (<strong>25 HP</strong> damage; <strong>0 HP</strong> vs. Decoy Replicas).</li>
        <li><strong>Survivor Teleport</strong> (<span class="er-keycap">1</span>): Strictly <strong>2/2 charges per match</strong> (no recharge). Instant warp near a living Survivor.</li>
        <li><strong>Hypnotize Survivor</strong> (<span class="er-keycap">2</span>): Strictly <strong>2/2 charges per match</strong> (no recharge). Trance lock on a visible living Survivor (10s).</li>
        <li><strong>Doors / Lockers</strong> (<span class="er-keycap">F</span>): Open doors or inspect hiding spots.</li>
      </ul>
    </div>
  </div>
  <div id="${prefix}-surv" class="er-codex-pane" role="tabpanel">
    <div class="er-guide-box surv">
      <h4>Decoy Replica &amp; Controls</h4>
      <ul class="er-guide-list">
        <li><strong>Decoy Replica</strong> (<span class="er-keycap">3</span> / <span class="er-keycap">R</span>): Spawns an exact hologram clone of your rig at your spot for <strong>2:00 (120s)</strong> to fool The Pale Nun.</li>
        <li><strong>Hide / Key / Door</strong> (<span class="er-keycap">F</span>) &bull; <strong>Flashlight</strong> (<span class="er-keycap">T</span>) &bull; <strong>Sprint</strong> (<span class="er-keycap">Shift</span>).</li>
      </ul>
    </div>
    <div class="er-guide-grid two">
      <div class="er-guide-box surv">
        <h4>Active Class Kits (E)</h4>
        <ul class="er-guide-list">
          <li><strong>Medic:</strong> +35 HP aura heal (50 &le; HP &lt; 100).</li>
          <li><strong>Veil:</strong> 10s invisibility (3 uses, 30s cd, Ghost nearby).</li>
          <li><strong>Gojo (Freeze):</strong> 10s Ghost freeze in sightline (3 uses, 30s cd).</li>
        </ul>
      </div>
      <div class="er-guide-box">
        <h4>Passive &amp; Vertical</h4>
        <ul class="er-guide-list">
          <li><strong>Tracker:</strong> Always-on Ghost marker &amp; floor cue (<strong>F0–F4</strong>) on Survivor radar.</li>
          <li><strong>Anti-Gravity:</strong> Smooth vertical hover/flight phases (<span class="er-keycap">Space</span> / <span class="er-keycap">C</span> in Explore Noclip).</li>
        </ul>
      </div>
    </div>
  </div>`;

const wireCodexTabs = (root: HTMLElement) => {
  root.addEventListener('click', (e) => {
    const tab = (e.target as HTMLElement).closest('button.er-codex-tab') as HTMLButtonElement | null;
    if (!tab) return;
    const key = tab.dataset.tab;
    const scope = tab.closest('.er-codex-body, .er-guide-modal') as HTMLElement | null;
    if (!scope || !key) return;
    scope.querySelectorAll<HTMLButtonElement>('.er-codex-tab').forEach((btn) => {
      btn.classList.toggle('active', btn === tab);
      btn.setAttribute('aria-selected', btn === tab ? 'true' : 'false');
    });
    scope.querySelectorAll<HTMLElement>('.er-codex-pane').forEach((pane) => {
      pane.classList.toggle('active', pane.id.endsWith(`-${key}`));
    });
  });
};

const RANDOM_CALLSIGNS = [
  'AshWalker', 'Vesper', 'Marrow', 'Lantern', 'Nocturne',
  'Sable', 'Rook', 'Wraith7', 'Cinder', 'Hollow',
  'GrimBell', 'PaleVeil', 'Cryptic', 'Dusk', 'Candle', 'Shade',
];

// ---- Gothic Two-Column Home & Multiplayer Room Lobby ----
const lobby = document.createElement('div');
lobby.className = 'er-lobby';
lobby.innerHTML = `
  <div class="er-lobby-shell">
    <header class="er-lobby-header">
      <div class="er-brand">
        <div class="er-title-row">
          <h1 class="er-title">ESCAPE ROOM</h1>
          <span class="er-mode-badge">4v1 &bull; 5 FLOORS</span>
        </div>
        <span class="er-subtitle">Haunted Mansion &bull; 2–5 Players &bull; Random Role &amp; Kit Deal</span>
      </div>
      <div id="connPill" class="er-conn-pill" role="status">
        <span class="er-conn-dot" aria-hidden="true"></span>
        <span id="connPillText">Connecting…</span>
      </div>
    </header>

    <div class="er-lobby-grid">
      <div style="display:grid;gap:12px;min-width:0">
        <form id="createJoin" class="er-lobby-card">
          <div class="er-card-title">
            <span>ENTER THE MANSION</span>
            <span style="font-family:Inter,sans-serif;font-size:10px;color:#9b968e;letter-spacing:.08em">ONLINE / SOLO</span>
          </div>
          <label class="er-field-label">
            Your Callsign
            <div class="er-input-row">
              <input name="name" id="nameInput" placeholder="Enter display name" maxlength="16" required autocomplete="off" enterkeyhint="next">
              <button type="button" id="randomName" class="er-dice-btn" title="Random callsign" aria-label="Generate random callsign">&#127922;</button>
            </div>
          </label>
          <button type="submit" name="action" value="create" class="er-btn-primary">Create Online Room</button>
          <div class="er-divider">or join a friend</div>
          <div class="er-input-row">
            <input name="code" placeholder="CODE (e.g. A7X9)" maxlength="4" autocomplete="off" autocapitalize="characters" enterkeyhint="go" style="text-transform:uppercase;letter-spacing:.2em;font-family:ui-monospace,monospace">
            <button type="submit" name="action" value="join" class="er-btn-join">Join</button>
          </div>
          <button type="button" id="exploreSolo" class="er-btn-explore">
            <span>Offline 5-Floor Map Explore</span>
            <small>SOLO &bull; NO GHOST AI &bull; NO COMBAT</small>
          </button>
          <div id="connectionStatus" class="er-conn-note" role="status">Connecting to the game server…</div>
          <button type="button" id="retry" class="er-btn-retry" style="display:none">Wake Server / Reconnect</button>
        </form>

        <section id="roomView" class="er-lobby-card" style="display:none">
          <div class="er-card-title">
            <span>ROOM LOBBY</span>
            <small id="playerCount" style="font-family:Inter,sans-serif;color:#7dd3fc;font-weight:700;font-size:12px">0/5</small>
          </div>
          <div class="er-room-code-banner">
            <div>
              <span class="er-room-code-label">SHARE ROOM CODE</span>
              <b id="roomCode" class="er-room-code-val">#----</b>
            </div>
            <button type="button" id="copyCode" class="er-copy-btn">Copy Code</button>
          </div>
          <div id="lobbyStatus" class="er-roster-status" role="status">Waiting for players… 0/5</div>
          <ul id="playerList" class="er-roster-grid"></ul>
          <div class="er-kit-pool">
            <div style="font-weight:700;color:#d6d3cd;letter-spacing:.05em">Randomized on Start Match (roles hidden in lobby)</div>
            <div class="er-kit-chips">
              <span class="er-kit-chip">Medic</span>
              <span class="er-kit-chip">Veil</span>
              <span class="er-kit-chip">Gojo</span>
              <span class="er-kit-chip">Tracker</span>
              <span class="er-kit-chip ghost">Locked Ghost: The Pale Nun (Relic Cross)</span>
            </div>
          </div>
          <small id="waitHostNote" style="display:none;color:#9b968e;text-align:center">Waiting for host to start the match…</small>
          <div id="roomConnectionStatus" class="er-conn-note" role="status"></div>
          <button type="button" id="start" class="er-btn-primary">Start Match (2–5 Players)</button>
          <button type="button" id="retryRoom" class="er-btn-retry" style="display:none">Wake Server / Reconnect</button>
        </section>
      </div>

      <aside class="er-codex-card">
        <details id="codexDetails" class="er-codex-details" ${window.innerWidth >= 860 ? 'open' : ''}>
          <summary class="er-codex-summary">CODEX &bull; WIN RULES &amp; ABILITIES</summary>
          <div class="er-codex-body">${buildCodexHTML('lobby-codex')}</div>
        </details>
      </aside>
    </div>
  </div>`;
document.body.appendChild(lobby);
wireCodexTabs(lobby);

const copyToast = document.createElement('div');
copyToast.className = 'er-copy-toast';
copyToast.textContent = 'Copied room code!';
document.body.appendChild(copyToast);
let copyToastTimer: ReturnType<typeof setTimeout> | null = null;
const showCopyToast = (msg = 'Copied!') => {
  copyToast.textContent = msg;
  copyToast.classList.add('show');
  if (copyToastTimer) clearTimeout(copyToastTimer);
  copyToastTimer = setTimeout(() => copyToast.classList.remove('show'), 1600);
};

// Non-blocking in-game '?' How to Play & Abilities modal
const guideBackdrop = document.createElement('div');
guideBackdrop.className = 'er-guide-backdrop';
guideBackdrop.setAttribute('role', 'dialog');
guideBackdrop.setAttribute('aria-modal', 'true');
guideBackdrop.setAttribute('aria-label', 'How to Play and Abilities');
guideBackdrop.innerHTML = `
  <div class="er-guide-modal">
    <div class="er-guide-modal-head">
      <strong>CODEX &bull; WIN RULES &amp; ABILITIES</strong>
      <button type="button" class="er-guide-close" aria-label="Close guide">&times;</button>
    </div>
    ${buildCodexHTML('modal-codex')}
  </div>`;
document.body.appendChild(guideBackdrop);
wireCodexTabs(guideBackdrop);
const closeGuideModal = () => guideBackdrop.classList.remove('open');
const toggleGuideModal = () => {
  const willOpen = !guideBackdrop.classList.contains('open');
  guideBackdrop.classList.toggle('open', willOpen);
  if (willOpen && document.pointerLockElement === renderer.domElement) {
    document.exitPointerLock();
  }
};
guideBackdrop.querySelector('.er-guide-close')!.addEventListener('click', (e) => {
  e.stopPropagation();
  closeGuideModal();
});
guideBackdrop.addEventListener('click', (e) => {
  if (e.target === guideBackdrop) closeGuideModal();
});

// Keep lobby unclipped & compact when mobile virtual keyboard opens/closes
const syncVisualViewport = () => {
  const vv = window.visualViewport;
  if (vv) {
    lobby.style.height = `${vv.height}px`;
    lobby.style.top = `${vv.offsetTop}px`;
    const kbOpen = isCoarsePointer() && vv.height < window.screen.height * 0.68 && vv.height < 520;
    lobby.classList.toggle('er-kb-open', kbOpen);
  } else {
    lobby.style.height = '100dvh';
    lobby.style.top = '0px';
    lobby.classList.remove('er-kb-open');
  }
};
window.visualViewport?.addEventListener('resize', syncVisualViewport);
window.visualViewport?.addEventListener('scroll', syncVisualViewport);
syncVisualViewport();

// Overlays
const hideOverlay = document.createElement('div');
hideOverlay.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:4;display:none;';
document.body.appendChild(hideOverlay);

const baseVignette = document.createElement('div');
baseVignette.style.cssText =
  'position:fixed;inset:0;pointer-events:none;z-index:2;background:radial-gradient(ellipse at center,rgba(0,0,0,0) 52%,rgba(4,9,9,0.38) 84%,rgba(2,5,5,0.68) 100%);';
document.body.appendChild(baseVignette);

const statusVignette = document.createElement('div');
statusVignette.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:3;opacity:0;transition:opacity 180ms ease;';
document.body.appendChild(statusVignette);

const reticle = document.createElement('div');
reticle.style.cssText =
  'position:fixed;left:50%;top:50%;width:14px;height:14px;transform:translate(-50%,-50%);pointer-events:none;z-index:6;display:none;border:2px solid rgba(244,63,94,0.85);border-radius:50%;box-shadow:0 0 8px rgba(244,63,94,0.7);';
document.body.appendChild(reticle);

const interactPrompt = document.createElement('div');
interactPrompt.className = 'er-interact-prompt';
interactPrompt.style.cssText =
  'position:fixed;left:50%;bottom:118px;transform:translateX(-50%);pointer-events:none;z-index:10;display:none;background:rgba(8,14,14,.86);border:1px solid #5eead4;color:#ccfbf1;font:600 13px ui-monospace,monospace;padding:7px 14px;border-radius:6px;';
interactPrompt.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  horrorAudio.unlock();
  queuedInteract = true;
});
document.body.appendChild(interactPrompt);

// Survivor-only floating EXIT waypoint pill (guides directly to the Escape Door when holding key or unlocked!)
const exitWaypoint = document.createElement('div');
exitWaypoint.style.cssText =
  'position:fixed;z-index:8;pointer-events:none;display:none;transform:translate(-50%,-50%);padding:4px 9px;border-radius:999px;background:rgba(4,28,22,0.88);border:1.5px solid #34d399;color:#d1fae5;font:800 11px ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.05em;white-space:nowrap;box-shadow:0 0 16px rgba(16,185,129,0.5);';
document.body.appendChild(exitWaypoint);
const exitProjVec = new THREE.Vector3();

const noticeBanner = document.createElement('div');
noticeBanner.style.cssText =
  'position:fixed;left:50%;top:64px;transform:translateX(-50%);pointer-events:none;z-index:7;display:none;background:rgba(9,16,16,.9);border:1px solid #f59e0b;color:#fde68a;font:700 14px ui-monospace,monospace;padding:7px 16px;border-radius:6px;';
document.body.appendChild(noticeBanner);

const deathBanner = document.createElement('div');
deathBanner.style.cssText =
  'position:fixed;left:50%;bottom:84px;transform:translateX(-50%);pointer-events:none;z-index:8;display:none;background:rgba(28,4,8,.92);border:1px solid #b91c1c;color:#fecaca;font:700 13px/1.5 ui-monospace,monospace;padding:10px 18px;border-radius:8px;text-align:center;box-shadow:0 10px 30px rgba(0,0,0,.6);';
document.body.appendChild(deathBanner);
let lastDeathBannerText = '';
let deathAnchor: { x: number; floorY: number; z: number; yaw: number } | null = null;

const matchBanner = document.createElement('div');
matchBanner.style.cssText =
  'position:fixed;left:50%;top:22%;transform:translateX(-50%);z-index:11;display:none;background:rgba(5,9,9,.94);border:1px solid #5eead4;color:#f8fafc;font:700 24px ui-monospace,monospace;padding:18px 30px;border-radius:10px;text-align:center;';
matchBanner.innerHTML = `<div id="bannerText"></div><div id="bannerSub" style="margin-top:8px;font:500 13px/1.5 ui-monospace,monospace;color:#cbd5e1"></div><button type="button" id="restartBtn" style="display:none;margin-top:14px;padding:8px 18px;background:#0f766e;color:#fff;border:0;border-radius:6px;cursor:pointer;font:700 13px ui-monospace,monospace">Return to Lobby</button>`;
document.body.appendChild(matchBanner);

const hud = document.createElement('div');
hud.className = 'er-hud';
document.body.appendChild(hud);

// Quick Settings Pills (Fullscreen, Graphics Quality, Touch HUD, BGM — collapsed behind ⚙ on mobile play!)
const quickBar = document.createElement('div');
quickBar.className = 'er-quick-bar';
const floorBadge = document.createElement('span');
floorBadge.className = 'er-floor-badge';
floorBadge.textContent = 'F0';
const gearBtn = document.createElement('button');
gearBtn.type = 'button';
gearBtn.className = 'er-pill-btn er-gear-btn';
gearBtn.textContent = '⚙';
gearBtn.setAttribute('aria-label', 'Toggle quick settings');
const helpBtn = document.createElement('button');
helpBtn.type = 'button';
helpBtn.className = 'er-pill-btn er-help-btn';
helpBtn.textContent = '?';
helpBtn.title = 'How to Play & Abilities';
helpBtn.setAttribute('aria-label', 'Open How to Play and Abilities');
helpBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleGuideModal();
});
const exploreToggleBtn = document.createElement('button');
exploreToggleBtn.type = 'button';
exploreToggleBtn.className = 'er-pill-btn er-explore-toggle';
exploreToggleBtn.textContent = 'MAP';
exploreToggleBtn.setAttribute('aria-label', 'Toggle Explore Controls');
const settingsDrawer = document.createElement('div');
settingsDrawer.className = 'er-mobile-drawer';
gearBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  settingsDrawer.classList.toggle('open');
});
window.addEventListener('keydown', (e) => {
  if (e.code === 'Escape') {
    settingsDrawer.classList.remove('open');
    closeGuideModal();
    explorePanel.classList.remove('mobile-open');
  }
});
renderer.domElement.addEventListener('click', () => {
  settingsDrawer.classList.remove('open');
});

const getFullscreenEl = (): Element | null =>
  document.fullscreenElement ?? (document as Document & { webkitFullscreenElement?: Element }).webkitFullscreenElement ?? null;

const requestGameFullscreen = (): void => {
  if (!isCoarsePointer()) return;
  try {
    window.scrollTo(0, 1);
  } catch { /* ignore */ }
  if (getFullscreenEl()) {
    tryLockLandscape();
    return;
  }
  const el = document.documentElement as HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
  };
  try {
    const res = el.requestFullscreen
      ? el.requestFullscreen({ navigationUI: 'hide' })
      : el.webkitRequestFullscreen?.();
    if (res && typeof (res as Promise<void>).then === 'function') {
      (res as Promise<void>).then(() => tryLockLandscape()).catch(() => { /* ignored on unsupported mobile browsers */ });
    } else {
      tryLockLandscape();
    }
  } catch {
    // Unsupported (e.g. iPhone Safari non-PWA) — CSS 100dvh + manifest handles fullscreen
  }
};

const fsBtn = document.createElement('button');
fsBtn.type = 'button';
fsBtn.className = 'er-pill-btn';
fsBtn.textContent = 'FS';
const syncFsLabel = () => {
  fsBtn.textContent = getFullscreenEl() ? 'EXIT FS' : 'FS';
  applyGraphicsTier(gfxTier);
  syncVisualViewport();
};
fsBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const doc = document as Document & { webkitExitFullscreen?: () => Promise<void> | void };
  if (getFullscreenEl()) {
    try {
      const r = doc.exitFullscreen ? doc.exitFullscreen() : doc.webkitExitFullscreen?.();
      if (r && typeof (r as Promise<void>).catch === 'function') (r as Promise<void>).catch(() => {});
    } catch { /* ignore */ }
  } else {
    const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
    try {
      const r = el.requestFullscreen ? el.requestFullscreen({ navigationUI: 'hide' }) : el.webkitRequestFullscreen?.();
      if (r && typeof (r as Promise<void>).then === 'function') {
        (r as Promise<void>).then(() => tryLockLandscape()).catch(() => {});
      }
    } catch { /* ignore */ }
  }
});
document.addEventListener('fullscreenchange', syncFsLabel);
document.addEventListener('webkitfullscreenchange', syncFsLabel);

const gfxBtn = document.createElement('button');
gfxBtn.type = 'button';
gfxBtn.className = 'er-pill-btn';
gfxBtn.textContent = `GFX: ${gfxTier.toUpperCase()}`;
gfxBtn.addEventListener('click', () => {
  const order: GraphicsTier[] = ['low', 'med', 'high'];
  const next = order[(order.indexOf(gfxTier) + 1) % order.length];
  applyGraphicsTier(next);
  gfxBtn.textContent = `GFX: ${next.toUpperCase()}`;
});
const touchBtn = document.createElement('button');
touchBtn.type = 'button';
touchBtn.className = 'er-pill-btn';
touchBtn.textContent = `TOUCH: ${touchControlsEnabled ? 'ON' : 'OFF'}`;
touchBtn.addEventListener('click', () => {
  touchControlsEnabled = !touchControlsEnabled;
  touchBtn.textContent = `TOUCH: ${touchControlsEnabled ? 'ON' : 'OFF'}`;
  if (!touchControlsEnabled) {
    joyX = 0; joyY = 0; joySprint = false;
    touchRiseHeld = false; touchDescendHeld = false;
    joyKnob.style.transform = 'translate(0px, 0px)';
  }
});
const bgmBtn = document.createElement('button');
bgmBtn.type = 'button';
bgmBtn.className = 'er-pill-btn';
bgmBtn.textContent = 'BGM: ON';
bgmBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const muted = horrorAudio.toggleBgMusic();
  bgmBtn.textContent = muted ? 'BGM: OFF' : 'BGM: ON';
});

const pillsWrap = document.createElement('div');
pillsWrap.className = 'er-sensi-pills';
pillsWrap.append(fsBtn, gfxBtn, touchBtn, bgmBtn);

const sensiPanel = document.createElement('div');
sensiPanel.className = 'er-sensi-panel';
sensiPanel.innerHTML = `
  <div class="er-sensi-row">
    <label for="sensXSlider">SENS X</label>
    <input id="sensXSlider" type="range" min="0.4" max="2.2" step="0.05" value="${mobilePrefs.sensX.toFixed(2)}" />
    <span id="sensXVal">${mobilePrefs.sensX.toFixed(2)}x</span>
  </div>
  <div class="er-sensi-row">
    <label for="sensYSlider">SENS Y</label>
    <input id="sensYSlider" type="range" min="0.4" max="2.2" step="0.05" value="${mobilePrefs.sensY.toFixed(2)}" />
    <span id="sensYVal">${mobilePrefs.sensY.toFixed(2)}x</span>
  </div>
  <div class="er-sensi-toggles">
    <button type="button" id="joyModeBtn" class="er-pill-btn"></button>
    <button type="button" id="handModeBtn" class="er-pill-btn"></button>
  </div>
`;
const sensXSlider = sensiPanel.querySelector('#sensXSlider') as HTMLInputElement;
const sensXVal = sensiPanel.querySelector('#sensXVal') as HTMLElement;
const sensYSlider = sensiPanel.querySelector('#sensYSlider') as HTMLInputElement;
const sensYVal = sensiPanel.querySelector('#sensYVal') as HTMLElement;
const joyModeBtn = sensiPanel.querySelector('#joyModeBtn') as HTMLButtonElement;
const handModeBtn = sensiPanel.querySelector('#handModeBtn') as HTMLButtonElement;

const torchQuickBtn = document.createElement('button');
torchQuickBtn.type = 'button';
torchQuickBtn.className = 'er-pill-btn er-torch-btn on';
torchQuickBtn.setAttribute('aria-label', 'Toggle Torch Flashlight');
const syncTorchButtonUI = () => {
  torchQuickBtn.classList.toggle('on', localFlashlightToggle);
  torchQuickBtn.setAttribute('aria-pressed', localFlashlightToggle ? 'true' : 'false');
  torchQuickBtn.textContent = localFlashlightToggle ? 'TORCH: ON [T]' : 'TORCH: OFF [T]';
  const expTorch = explorePanel?.querySelector<HTMLButtonElement>('button[data-exp="torch"]');
  if (expTorch) {
    expTorch.textContent = localFlashlightToggle ? 'Torch: ON' : 'Torch: OFF';
    expTorch.classList.toggle('active', localFlashlightToggle);
  }
};
const toggleTorch = () => {
  horrorAudio.unlock();
  localFlashlightToggle = !localFlashlightToggle;
  syncTorchButtonUI();
  if (typeof navigator.vibrate === 'function') navigator.vibrate(10);
};
syncTorchButtonUI();
torchQuickBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleTorch();
});

settingsDrawer.append(pillsWrap, sensiPanel);
quickBar.append(gearBtn, helpBtn, floorBadge, torchQuickBtn, exploreToggleBtn, settingsDrawer);
document.body.appendChild(quickBar);

// Pure Offline 5-Floor Map Explore Toolbar (zero Ghost AI, zero combat, zero WebSocket)
const explorePanel = document.createElement('div');
explorePanel.className = 'er-explore-panel';
explorePanel.innerHTML = `
  <div class="er-explore-head">
    <strong>MAP EXPLORE &bull; OFFLINE</strong>
    <button type="button" class="er-explore-btn exit" data-exp="exit">Exit to Lobby / Go Online</button>
  </div>
  <div class="er-explore-row">
    <span style="color:#94a3b8;font-size:9.5px">Character:</span>
    <button type="button" class="er-explore-btn" data-exp="char" data-char="ghost">Nun</button>
    <button type="button" class="er-explore-btn" data-exp="char" data-char="medic">Medic</button>
    <button type="button" class="er-explore-btn" data-exp="char" data-char="veil">Veil</button>
    <button type="button" class="er-explore-btn" data-exp="char" data-char="tracker">Tracker</button>
    <button type="button" class="er-explore-btn" data-exp="char" data-char="warden">Gojo</button>
  </div>
  <div class="er-explore-row">
    <span style="color:#94a3b8;font-size:9.5px">View [V]:</span>
    <button type="button" class="er-explore-btn" data-exp="cam" data-cam="1p">1P</button>
    <button type="button" class="er-explore-btn" data-exp="cam" data-cam="3p">3P</button>
    <button type="button" class="er-explore-btn" data-exp="cam" data-cam="front">FRONT</button>
    <button type="button" class="er-explore-btn" data-exp="fx">FX [E/LMB]</button>
  </div>
  <div class="er-explore-row">
    <span style="color:#94a3b8;font-size:9.5px">Floor:</span>
    <button type="button" class="er-explore-btn" data-exp="floor" data-floor="0">F0</button>
    <button type="button" class="er-explore-btn" data-exp="floor" data-floor="1">F1</button>
    <button type="button" class="er-explore-btn" data-exp="floor" data-floor="2">F2</button>
    <button type="button" class="er-explore-btn" data-exp="floor" data-floor="3">F3</button>
    <button type="button" class="er-explore-btn" data-exp="floor" data-floor="4">F4</button>
  </div>
  <div class="er-explore-row">
    <button type="button" class="er-explore-btn amber" data-exp="torch">Torch: ON</button>
    <button type="button" class="er-explore-btn" data-exp="noclip">Noclip: OFF</button>
    <button type="button" class="er-explore-btn" data-exp="spawns">Spawn Slots: OFF</button>
  </div>
  <div class="er-explore-row">
    <button type="button" class="er-explore-btn" data-exp="replica">Clone 120s [R]</button>
    <button type="button" class="er-explore-btn" data-exp="rig">Rig: GOJO</button>
    <button type="button" class="er-explore-btn" data-exp="clear_replica" style="display:none">Clear Clone</button>
  </div>
  <div class="er-explore-note">No Ghost AI &bull; No combat &bull; No WebSocket &bull; Space/C fly in Noclip</div>`;
  <div class="er-explore-note">Tab: Nun/Survivor &bull; M: Next rig &bull; V: 1P/3P/Front &bull; No combat/WS</div>`;
document.body.appendChild(explorePanel);
exploreToggleBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  explorePanel.classList.toggle('mobile-open');
});

// Survivor HP Bar + Key badge
const hpWrap = document.createElement('div');
hpWrap.className = 'er-hp-wrap';
hpWrap.innerHTML = `<span id="hpLabel">HP 100/100</span><div style="width:110px;height:9px;background:#1e293b;border-radius:5px;overflow:hidden"><div id="hpFill" style="height:100%;width:100%;background:#10b981;transition:width 120ms ease"></div></div><span id="keyBadge" style="color:#fbbf24">KEY: —</span>`;
document.body.appendChild(hpWrap);

// Survivor-Only Squad Mini-Map / Floor Radar Canvas (NEVER rendered for Ghost!)
const radarCanvas = document.createElement('canvas');
radarCanvas.className = 'er-radar';
radarCanvas.width = 156;
radarCanvas.height = 156;
document.body.appendChild(radarCanvas);
const radarCtx = radarCanvas.getContext('2d')!;

// Desktop Ability Hotbar
const abilityBar = document.createElement('div');
abilityBar.className = 'er-ability-bar';
abilityBar.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button[data-action="torch"]') as HTMLButtonElement | null;
  if (!btn) return;
  e.stopPropagation();
  toggleTorch();
});
document.body.appendChild(abilityBar);

const hitMarker = document.createElement('div');
hitMarker.className = 'er-hit-marker';
hitMarker.textContent = '✕';
hitMarker.setAttribute('aria-label', 'Confirmed hit');
document.body.appendChild(hitMarker);
let hitMarkerTimer = 0;
let lastAbilityFeedbackAt = -1;

// ---- Ergonomic Mobile & Tablet Virtual Touch Layer ----
const touchLayer = document.createElement('div');
touchLayer.className = 'er-touch-layer';
const joyZone = document.createElement('div');
joyZone.className = 'er-joy-zone';
const lookZone = document.createElement('div');
lookZone.className = 'er-look-zone';
const joyBase = document.createElement('div');
joyBase.className = 'er-joy-base';
const joyKnob = document.createElement('div');
joyKnob.className = 'er-joy-knob';
joyBase.appendChild(joyKnob);
const touchActions = document.createElement('div');
touchActions.className = 'er-touch-actions';
touchLayer.append(joyZone, lookZone, joyBase, touchActions);
document.body.appendChild(touchLayer);

const applyMobilePrefsToHud = () => {
  touchLayer.classList.toggle('er-left-handed', mobilePrefs.leftHanded);
  joyBase.classList.toggle('floating', mobilePrefs.joyMode === 'floating');
  if (mobilePrefs.joyMode === 'fixed') {
    joyBase.style.left = '';
    joyBase.style.right = '';
    joyBase.style.top = '';
    joyBase.style.bottom = '';
    joyBase.classList.remove('active');
  }
  joyModeBtn.textContent = `JOY: ${mobilePrefs.joyMode === 'floating' ? 'FLOAT' : 'FIXED'}`;
  handModeBtn.textContent = `HAND: ${mobilePrefs.leftHanded ? 'LEFT' : 'RIGHT'}`;
};
applyMobilePrefsToHud();

sensXSlider.addEventListener('input', () => {
  mobilePrefs.sensX = clampSens(parseFloat(sensXSlider.value));
  sensXVal.textContent = `${mobilePrefs.sensX.toFixed(2)}x`;
  saveMobilePrefs();
});
sensYSlider.addEventListener('input', () => {
  mobilePrefs.sensY = clampSens(parseFloat(sensYSlider.value));
  sensYVal.textContent = `${mobilePrefs.sensY.toFixed(2)}x`;
  saveMobilePrefs();
});
joyModeBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  mobilePrefs.joyMode = mobilePrefs.joyMode === 'floating' ? 'fixed' : 'floating';
  saveMobilePrefs();
  applyMobilePrefsToHud();
});
handModeBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  mobilePrefs.leftHanded = !mobilePrefs.leftHanded;
  saveMobilePrefs();
  applyMobilePrefsToHud();
});

// Prevent pull-to-refresh / accidental pinch-zoom / swipe scroll during mobile gameplay
document.addEventListener('touchmove', (e) => {
  if (!document.body.classList.contains('er-mobile-play')) return;
  const target = e.target as HTMLElement | null;
  if (target && target.closest('.er-mobile-drawer')) return;
  e.preventDefault();
}, { passive: false });

// Helper: find active Touch by Touch.identifier
const findTouchById = (list: TouchList, id: number): Touch | null => {
  for (let i = 0; i < list.length; i++) {
    if (list[i].identifier === id) return list[i];
  }
  return null;
};

// Left Thumb Analog Virtual Joystick (Touch.identifier tracked + pointer fallback, Fixed or Floating)
let joyTouchId: number | null = null;
let joyPointerId: number | null = null;
let joyCenterX = 0;
let joyCenterY = 0;
let joyMaxR = 48;

const startJoystick = (clientX: number, clientY: number) => {
  const rect = joyBase.getBoundingClientRect();
  joyMaxR = Math.max(36, (rect.width || 118) * 0.42);
  if (mobilePrefs.joyMode === 'floating') {
    const half = (rect.width || 118) * 0.5;
    const minX = half + 10;
    const maxX = window.innerWidth - half - 10;
    const minY = half + 48;
    const maxY = window.innerHeight - half - 10;
    joyCenterX = Math.max(minX, Math.min(maxX, clientX));
    joyCenterY = Math.max(minY, Math.min(maxY, clientY));
    joyBase.style.left = `${(joyCenterX - half).toFixed(1)}px`;
    joyBase.style.right = 'auto';
    joyBase.style.top = `${(joyCenterY - half).toFixed(1)}px`;
    joyBase.style.bottom = 'auto';
    joyBase.classList.add('active');
  } else {
    joyCenterX = rect.left + rect.width / 2;
    joyCenterY = rect.top + rect.height / 2;
  }
  updateJoystick(clientX, clientY);
};

const updateJoystick = (clientX: number, clientY: number) => {
  const dx = clientX - joyCenterX;
  const dy = clientY - joyCenterY;
  const dist = Math.hypot(dx, dy);
  const clamped = Math.min(joyMaxR, dist);
  const k = dist > 1e-4 ? clamped / dist : 0;
  const ox = dx * k;
  const oy = dy * k;
  joyKnob.style.transform = `translate(${ox.toFixed(1)}px, ${oy.toFixed(1)}px)`;
  const normX = ox / joyMaxR;
  const normY = oy / joyMaxR;
  const mag = Math.hypot(normX, normY);
  if (mag < 0.08) {
    joyX = 0; joyY = 0; joySprint = false;
  } else {
    joyX = normX;
    joyY = normY;
    joySprint = mag >= 0.85;
  }
  joyBase.classList.toggle('sprinting', joySprint);
};

const resetJoystick = () => {
  joyTouchId = null;
  joyPointerId = null;
  joyX = 0; joyY = 0; joySprint = false;
  joyBase.classList.remove('sprinting', 'active');
  joyKnob.style.transform = 'translate(0px, 0px)';
};

const onJoyTouchStart = (e: TouchEvent) => {
  if (joyTouchId !== null) return;
  const t = e.changedTouches[0];
  if (!t) return;
  e.preventDefault();
  horrorAudio.unlock();
  joyTouchId = t.identifier;
  startJoystick(t.clientX, t.clientY);
};
const onJoyTouchMove = (e: TouchEvent) => {
  if (joyTouchId === null) return;
  const t = findTouchById(e.changedTouches, joyTouchId);
  if (!t) return;
  e.preventDefault();
  updateJoystick(t.clientX, t.clientY);
};
const onJoyTouchEnd = (e: TouchEvent) => {
  if (joyTouchId === null) return;
  const t = findTouchById(e.changedTouches, joyTouchId);
  if (!t) return;
  resetJoystick();
};
joyBase.addEventListener('touchstart', onJoyTouchStart, { passive: false });
joyBase.addEventListener('touchmove', onJoyTouchMove, { passive: false });
joyBase.addEventListener('touchend', onJoyTouchEnd, { passive: false });
joyBase.addEventListener('touchcancel', onJoyTouchEnd, { passive: false });
joyZone.addEventListener('touchstart', onJoyTouchStart, { passive: false });
joyZone.addEventListener('touchmove', onJoyTouchMove, { passive: false });
joyZone.addEventListener('touchend', onJoyTouchEnd, { passive: false });
joyZone.addEventListener('touchcancel', onJoyTouchEnd, { passive: false });

// Non-touch pointer fallback (desktop devtools / mouse testing)
const onJoyPointerDown = (e: PointerEvent) => {
  if (e.pointerType === 'touch' || joyTouchId !== null || joyPointerId !== null) return;
  e.preventDefault();
  horrorAudio.unlock();
  joyPointerId = e.pointerId;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  startJoystick(e.clientX, e.clientY);
};
const onJoyPointerMove = (e: PointerEvent) => {
  if (e.pointerId !== joyPointerId) return;
  e.preventDefault();
  updateJoystick(e.clientX, e.clientY);
};
const onJoyPointerEnd = (e: PointerEvent) => {
  if (e.pointerId !== joyPointerId) return;
  resetJoystick();
};
for (const el of [joyBase, joyZone]) {
  el.addEventListener('pointerdown', onJoyPointerDown);
  el.addEventListener('pointermove', onJoyPointerMove);
  el.addEventListener('pointerup', onJoyPointerEnd);
  el.addEventListener('pointercancel', onJoyPointerEnd);
}

// Right Thumb Camera Look Zone (Touch.identifier tracked + jitter deadzone + exponential smoothing)
let lookTouchId: number | null = null;
let lookPointerId: number | null = null;
let lastLookX = 0;
let lastLookY = 0;

const queueLookDelta = (dx: number, dy: number) => {
  const adx = Math.abs(dx) < TOUCH_LOOK_DEADZONE_PX ? 0 : dx;
  const ady = Math.abs(dy) < TOUCH_LOOK_DEADZONE_PX ? 0 : dy;
  if (adx === 0 && ady === 0) return;
  const baseSens = window.innerWidth >= 768 && window.innerHeight >= 520
    ? TOUCH_BASE_LOOK_SENS_TABLET
    : TOUCH_BASE_LOOK_SENS_PHONE;
  lookTargetYawDelta -= adx * baseSens * mobilePrefs.sensX;
  lookTargetPitchDelta -= ady * baseSens * mobilePrefs.sensY;
};

lookZone.addEventListener('touchstart', (e) => {
  horrorAudio.unlock();
  if (lookTouchId !== null) return;
  const t = e.changedTouches[0];
  if (!t) return;
  e.preventDefault();
  lookTouchId = t.identifier;
  lastLookX = t.clientX;
  lastLookY = t.clientY;
}, { passive: false });
lookZone.addEventListener('touchmove', (e) => {
  if (lookTouchId === null) return;
  const t = findTouchById(e.changedTouches, lookTouchId);
  if (!t) return;
  e.preventDefault();
  const dx = t.clientX - lastLookX;
  const dy = t.clientY - lastLookY;
  lastLookX = t.clientX;
  lastLookY = t.clientY;
  queueLookDelta(dx, dy);
}, { passive: false });
const onLookTouchEnd = (e: TouchEvent) => {
  if (lookTouchId === null) return;
  if (!findTouchById(e.changedTouches, lookTouchId)) return;
  lookTouchId = null;
};
lookZone.addEventListener('touchend', onLookTouchEnd, { passive: false });
lookZone.addEventListener('touchcancel', onLookTouchEnd, { passive: false });

lookZone.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch' || lookTouchId !== null || lookPointerId !== null) return;
  horrorAudio.unlock();
  lookPointerId = e.pointerId;
  lastLookX = e.clientX;
  lastLookY = e.clientY;
  lookZone.setPointerCapture(e.pointerId);
});
lookZone.addEventListener('pointermove', (e) => {
  if (e.pointerId !== lookPointerId) return;
  const dx = e.clientX - lastLookX;
  const dy = e.clientY - lastLookY;
  lastLookX = e.clientX;
  lastLookY = e.clientY;
  queueLookDelta(dx, dy);
});
const endLookPointer = (e: PointerEvent) => {
  if (e.pointerId !== lookPointerId) return;
  lookPointerId = null;
};
lookZone.addEventListener('pointerup', endLookPointer);
lookZone.addEventListener('pointercancel', endLookPointer);

// Dynamic Role-Specific Touch Action Buttons (Touch.identifier + pointer fallback, zero double-fire)
let lastTouchButtonsKey = '';
const activeActionTouches = new Map<number, string>();
const triggerTouchAction = (action: string, isDown: boolean) => {
  horrorAudio.unlock();
  if (action === 'rise') { touchRiseHeld = isDown; return; }
  if (action === 'descend') { touchDescendHeld = isDown; return; }
  if (!isDown) return;
  if (typeof navigator.vibrate === 'function') navigator.vibrate(action === 'knife' ? 18 : 10);
  if (action === 'interact') queuedInteract = true;
  else if (action === 'light') toggleTorch();
  else if (action === 'sprint') touchSprintToggle = !touchSprintToggle;
  else if (action === 'noclip' && soloMode) {
  else if (action === 'explore_cam' && appMode === 'MAP_EXPLORE') {
    const modes: ExploreCamMode[] = ['1p', '3p', 'front'];
    exploreCamMode = modes[(modes.indexOf(exploreCamMode) + 1) % modes.length];
    syncExplorePanelUI();
  } else if (action === 'explore_swap' && appMode === 'MAP_EXPLORE') {
    if (activeRole === 'survivor') {
      const order: SurvivorClass[] = ['warden', 'veil', 'tracker', 'medic'];
      const idx = order.indexOf(soloSurvivorRigKind);
      if (idx === order.length - 1) activeRole = 'ghost';
      else setSoloSurvivorRig(order[idx + 1]);
    } else {
      activeRole = 'survivor';
      setSoloSurvivorRig('warden');
    }
    exploreCamMode = 'front';
    exploreOrbitAngle = 0;
    syncExplorePanelUI();
  } else if (action === 'noclip' && soloMode) {
    exploreNoclip = !exploreNoclip;
    sState.vy = 0;
    syncExplorePanelUI();
    pushSoloNotice(exploreNoclip ? 'Noclip ON — hold UP/DOWN to fly across F0–F4' : 'Noclip OFF — normal stair/wall collision', 2.2);
  }
  else if (action === 'surv_ab' && inOnlineMatch()) queuedAbility = 0;
  else if (action === 'replica') queuedReplica = true;
  else if (action === 'knife' && inOnlineMatch()) {
    queuedFire = true;
    weaponSwingTimer = 0.28;
    horrorAudio.playFireSfx();
  } else if (action === 'tp' && inOnlineMatch()) {
    queuedAbility = 0;
    weaponCastPulseTimer = 0.72;
  } else if (action === 'hypno' && inOnlineMatch()) {
    queuedAbility = 1;
    weaponCastPulseTimer = 0.85;
  }
};
touchActions.addEventListener('touchstart', (e) => {
  for (let i = 0; i < e.changedTouches.length; i++) {
    const t = e.changedTouches[i];
    const target = document.elementFromPoint(t.clientX, t.clientY) as HTMLElement | null;
    const btn = (target?.closest('button[data-action]') ?? (e.target as HTMLElement).closest('button[data-action]')) as HTMLButtonElement | null;
    if (!btn) continue;
    e.preventDefault();
    e.stopPropagation();
    const act = btn.dataset.action!;
    activeActionTouches.set(t.identifier, act);
    triggerTouchAction(act, true);
  }
}, { passive: false });
const onActionTouchEnd = (e: TouchEvent) => {
  for (let i = 0; i < e.changedTouches.length; i++) {
    const t = e.changedTouches[i];
    const act = activeActionTouches.get(t.identifier);
    if (!act) continue;
    activeActionTouches.delete(t.identifier);
    triggerTouchAction(act, false);
  }
};
touchActions.addEventListener('touchend', onActionTouchEnd, { passive: false });
touchActions.addEventListener('touchcancel', onActionTouchEnd, { passive: false });
touchActions.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch') return;
  const btn = (e.target as HTMLElement).closest('button[data-action]') as HTMLButtonElement | null;
  if (!btn) return;
  e.preventDefault();
  e.stopPropagation();
  triggerTouchAction(btn.dataset.action!, true);
});
touchActions.addEventListener('pointerup', (e) => {
  if (e.pointerType === 'touch') return;
  const btn = (e.target as HTMLElement).closest('button[data-action]') as HTMLButtonElement | null;
  if (!btn) return;
  triggerTouchAction(btn.dataset.action!, false);
});
touchActions.addEventListener('pointercancel', (e) => {
  if (e.pointerType === 'touch') return;
  const btn = (e.target as HTMLElement).closest('button[data-action]') as HTMLButtonElement | null;
  if (!btn) return;
  triggerTouchAction(btn.dataset.action!, false);
});

// Clear stuck multi-touch/look states on app switch, notification shade, or tab blur
const clearAllActiveTouches = () => {
  resetJoystick();
  lookTouchId = null;
  lookPointerId = null;
  lookTargetYawDelta = 0;
  lookTargetPitchDelta = 0;
  lookSmoothedYawVel = 0;
  lookSmoothedPitchVel = 0;
  activeActionTouches.clear();
  touchRiseHeld = false;
  touchDescendHeld = false;
};
window.addEventListener('blur', clearAllActiveTouches);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearAllActiveTouches();
});

const createJoin = lobby.querySelector('#createJoin') as HTMLFormElement;
const roomView = lobby.querySelector('#roomView') as HTMLElement;
const connectionStatus = lobby.querySelector('#connectionStatus') as HTMLElement;
const roomConnectionStatus = lobby.querySelector('#roomConnectionStatus') as HTMLElement;
const retryButtons = [lobby.querySelector('#retry'), lobby.querySelector('#retryRoom')] as HTMLButtonElement[];
const submitButtons = [...createJoin.querySelectorAll('button[type="submit"]')] as HTMLButtonElement[];
const startButton = lobby.querySelector('#start') as HTMLButtonElement;
const copyCodeButton = lobby.querySelector('#copyCode') as HTMLButtonElement;
const lobbyStatus = lobby.querySelector('#lobbyStatus') as HTMLElement;
const waitHostNote = lobby.querySelector('#waitHostNote') as HTMLElement;
const restartBtn = matchBanner.querySelector('#restartBtn') as HTMLButtonElement;
const bannerText = matchBanner.querySelector('#bannerText') as HTMLElement;
const bannerSub = matchBanner.querySelector('#bannerSub') as HTMLElement;
const exploreSoloButton = lobby.querySelector('#exploreSolo') as HTMLButtonElement;
const hpLabel = hpWrap.querySelector('#hpLabel') as HTMLElement;
const hpFill = hpWrap.querySelector('#hpFill') as HTMLElement;
const keyBadge = hpWrap.querySelector('#keyBadge') as HTMLElement;

type AppMode = 'LOBBY' | 'MAP_EXPLORE' | 'ONLINE';
let appMode: AppMode = 'LOBBY';
let soloMode = false;
let exploreNoclip = false;
let exploreShowSpawns = false;
let exploreReplica: DecoyReplica | null = null;
let connected = false;
let network: MatchClient;
const playedLureIds = new Set<string>();

function syncExplorePanelUI(): void {
  const show = appMode === 'MAP_EXPLORE';
  explorePanel.classList.toggle('show', show);
  exploreToggleBtn.classList.toggle('show', show);
  if (!show) explorePanel.classList.remove('mobile-open');
  const curFloor = getFloorFromY(sState.y);
  const curState = activeRole === 'ghost' ? gState : sState;
  const curFloor = getFloorFromY(curState.y);
  explorePanel.querySelectorAll<HTMLButtonElement>('button[data-exp="floor"]').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.floor) === curFloor);
  });
  explorePanel.querySelectorAll<HTMLButtonElement>('button[data-exp="char"]').forEach((b) => {
    const ch = b.dataset.char;
    const isAct = (activeRole === 'ghost' && ch === 'ghost') || (activeRole === 'survivor' && ch === soloSurvivorRigKind);
    b.classList.toggle('active', isAct);
  });
  explorePanel.querySelectorAll<HTMLButtonElement>('button[data-exp="cam"]').forEach((b) => {
    b.classList.toggle('active', b.dataset.cam === exploreCamMode);
  });
  const torchB = explorePanel.querySelector<HTMLButtonElement>('button[data-exp="torch"]');
  if (torchB) {
    torchB.textContent = localFlashlightToggle ? 'Torch: ON' : 'Torch: OFF';
    torchB.classList.toggle('active', localFlashlightToggle);
  }
  const noclipB = explorePanel.querySelector<HTMLButtonElement>('button[data-exp="noclip"]');
  if (noclipB) {
    noclipB.textContent = exploreNoclip ? 'Noclip: ON' : 'Noclip: OFF';
    noclipB.classList.toggle('active', exploreNoclip);
  }
  const spawnsB = explorePanel.querySelector<HTMLButtonElement>('button[data-exp="spawns"]');
  if (spawnsB) {
    spawnsB.textContent = exploreShowSpawns ? 'Spawn Slots: ON' : 'Spawn Slots: OFF';
    spawnsB.classList.toggle('active', exploreShowSpawns);
  }
  const rigB = explorePanel.querySelector<HTMLButtonElement>('button[data-exp="rig"]');
  if (rigB) rigB.textContent = `Rig: ${getSurvivorClassLabel(soloSurvivorRigKind)}`;
  const clearRepB = explorePanel.querySelector<HTMLButtonElement>('button[data-exp="clear_replica"]');
  if (clearRepB) clearRepB.style.display = exploreReplica ? 'inline-block' : 'none';
}

function jumpExploreFloor(floor: FloorIndex): void {
  const spot = EXPLORE_FLOOR_SPOTS[floor];
  localHiddenSpotId = null;
  hiddenYawOffset = 0;
  sState.x = spot.x;
  sState.y = spot.y;
  sState.z = spot.z;
  sState.vy = 0;
  gState.x = spot.x + 2.0;
  gState.y = spot.y;
  gState.z = spot.z - 1.4;
  gState.vy = 0;
  yaw = spot.yaw;
  pitch = 0;
  syncExplorePanelUI();
  pushSoloNotice(`Floor ${floor} — ${FLOOR_NAMES[floor]}`, 2.0);
}

function spawnExploreReplica(): void {
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  exploreReplica = {
    id: `explore_rep_${Math.floor(soloClock * 1000)}`,
    ownerId: 'explore_local',
    ownerName: 'Explore Preview',
    survivorClass: soloSurvivorRigKind,
    floorIndex: getFloorFromY(sState.y),
    x: sState.x + fx * 1.4,
    y: sState.y,
    z: sState.z + fz * 1.4,
    yaw,
    spawnedAt: soloClock * 1000,
    expiresAt: (soloClock + 120) * 1000,
  };
  syncExplorePanelUI();
  pushSoloNotice(`Decoy Replica (${getSurvivorClassLabel(soloSurvivorRigKind)}) spawned — 120s preview`, 2.4);
}

function enterMapExplore(): void {
  appMode = 'MAP_EXPLORE';
  soloMode = true;
  activeRole = 'survivor';
  latestRoom = null;
  deathAnchor = null;
  exploreNoclip = false;
  exploreShowSpawns = false;
  exploreReplica = null;
  localHiddenSpotId = null;
  localOpenedSpotId = null;
  localOpenedSpotTimer = 0;
  hiddenYawOffset = 0;
  soloNotice = '';
  soloNoticeUntil = 0;
  sState.x = SURVIVOR_SPAWNS[0].x;
  sState.y = SURVIVOR_SPAWNS[0].y;
  sState.z = SURVIVOR_SPAWNS[0].z;
  sState.vy = 0;
  soloSurvivorYaw = SURVIVOR_SPAWNS[0].yaw;
  gState.x = 2.1;
  gState.y = 0;
  gState.z = 10.6;
  gState.vy = 0;
  soloGhostYaw = Math.PI * 0.88;
  exploreCamMode = '1p';
  exploreOrbitAngle = 0;
  exploreAbilityPreviewUntil = 0;
  exploreGhostSwingUntil = 0;
  yaw = SURVIVOR_SPAWNS[0].yaw;
  pitch = 0;
  localFlashlightToggle = true;
  syncTorchButtonUI();
  network.enterOffline();
  clearPlayerRigs();
  clearSoloRigs();
  ensureSoloRigs();
  clearReplicaRigs();
  setExploreSpawnMarkersVisible(false);
  playedLureIds.clear();
  remoteOpenDoors.clear();
  optimisticDoors.clear();
  matchBanner.style.display = 'none';
  deathBanner.style.display = 'none';
  hpWrap.style.display = 'none';
  radarCanvas.style.display = 'none';
  weaponGroup.visible = false;
  reticle.style.display = 'none';
  lobby.style.display = 'none';
  closeGuideModal();
  settingsDrawer.classList.remove('open');
  horrorAudio.updateGhostProximity(999, false, soloClock);
  syncExplorePanelUI();
  pushSoloNotice('Offline Map Explore — no Ghost, no combat, no WebSocket', 3.0);
  horrorAudio.unlock();
  requestGameFullscreen();
}

function exitMapExploreToLobby(): void {
  appMode = 'LOBBY';
  soloMode = false;
  exploreNoclip = false;
  exploreShowSpawns = false;
  exploreReplica = null;
  localHiddenSpotId = null;
  localOpenedSpotId = null;
  soloNotice = '';
  soloNoticeUntil = 0;
  clearSoloRigs();
  clearReplicaRigs();
  setExploreSpawnMarkersVisible(false);
  syncExplorePanelUI();
  interactPrompt.style.display = 'none';
  noticeBanner.style.display = 'none';
  updateHideOverlay(null);
  if (document.pointerLockElement === renderer.domElement) document.exitPointerLock();
  createJoin.style.display = 'grid';
  roomView.style.display = 'none';
  lobby.style.display = 'grid';
  network.exitOffline();
}

explorePanel.addEventListener('click', (e) => {
  e.stopPropagation();
  const btn = (e.target as HTMLElement).closest('button[data-exp]') as HTMLButtonElement | null;
  if (!btn) return;
  const exp = btn.dataset.exp;
  if (exp === 'exit') exitMapExploreToLobby();
  else if (exp === 'floor') jumpExploreFloor(Number(btn.dataset.floor) as FloorIndex);
  else if (exp === 'char') {
    const ch = btn.dataset.char;
    localHiddenSpotId = null;
    hiddenYawOffset = 0;
    if (ch === 'ghost') {
      activeRole = 'ghost';
      pushSoloNotice('Viewing The Pale Nun (nun_phantom) — Relic Cross', 2.2);
    } else if (ch === 'medic' || ch === 'veil' || ch === 'tracker' || ch === 'warden') {
      activeRole = 'survivor';
      setSoloSurvivorRig(ch);
      pushSoloNotice(`Viewing ${SURVIVOR_LABELS[ch]}`, 2.2);
    }
    exploreCamMode = 'front';
    exploreOrbitAngle = 0;
    syncExplorePanelUI();
  } else if (exp === 'cam') {
    const cam = btn.dataset.cam as ExploreCamMode | undefined;
    if (cam === '1p' || cam === '3p' || cam === 'front') {
      exploreCamMode = cam;
      exploreOrbitAngle = 0;
      syncExplorePanelUI();
      pushSoloNotice(`Camera: ${cam === '1p' ? 'First-Person' : cam === '3p' ? 'Third-Person' : 'Front Inspect'}`, 1.8);
    }
  } else if (exp === 'fx') {
    if (activeRole === 'ghost') {
      exploreGhostSwingUntil = soloClock + 0.55;
      weaponSwingTimer = 0.28;
      horrorAudio.playFireSfx();
      pushSoloNotice('Previewing Relic Cross Strike!', 1.5);
    } else {
      exploreAbilityPreviewUntil = soloClock + 2.6;
      pushSoloNotice(`Previewing ${getSurvivorClassLabel(soloSurvivorRigKind)} ability VFX`, 2.0);
    }
  } else if (exp === 'floor') jumpExploreFloor(Number(btn.dataset.floor) as FloorIndex);
  else if (exp === 'torch') { toggleTorch(); syncExplorePanelUI(); }
  else if (exp === 'noclip') {
    exploreNoclip = !exploreNoclip;
    sState.vy = 0;
    gState.vy = 0;
    syncExplorePanelUI();
    pushSoloNotice(exploreNoclip ? 'Noclip ON — Space/C to fly across floors' : 'Noclip OFF — normal stair/wall collision', 2.2);
  } else if (exp === 'spawns') {
    exploreShowSpawns = !exploreShowSpawns;
    setExploreSpawnMarkersVisible(exploreShowSpawns);
    syncExplorePanelUI();
    pushSoloNotice(exploreShowSpawns ? 'Showing 12 Key & 6 Escape Door spawn slots' : 'Spawn slot markers hidden', 2.2);
  } else if (exp === 'replica') {
    spawnExploreReplica();
  } else if (exp === 'clear_replica') {
    exploreReplica = null;
    clearReplicaRigs();
    syncExplorePanelUI();
  } else if (exp === 'rig') {
    const order: SurvivorClass[] = ['warden', 'veil', 'tracker', 'medic'];
    soloSurvivorRigKind = order[(order.indexOf(soloSurvivorRigKind) + 1) % order.length];
    syncExplorePanelUI();
    pushSoloNotice(`Replica rig set to ${getSurvivorClassLabel(soloSurvivorRigKind)}`, 1.8);
  }
});

function updateStartButtonState(): void {
  const isHost = Boolean(latestRoom && latestRoom.hostId === network.playerId);
  const enoughPlayers = Boolean(latestRoom && latestRoom.players.length >= 2);
  startButton.style.display = isHost ? 'block' : 'none';
  waitHostNote.style.display = isHost ? 'none' : 'block';
  startButton.disabled = !connected || !enoughPlayers;
  startButton.style.opacity = startButton.disabled ? '0.5' : '1';
  startButton.style.cursor = startButton.disabled ? 'not-allowed' : 'pointer';
}

const connPill = lobby.querySelector('#connPill') as HTMLElement;
const connPillText = lobby.querySelector('#connPillText') as HTMLElement;
const randomNameBtn = lobby.querySelector('#randomName') as HTMLButtonElement;
const nameInput = lobby.querySelector('#nameInput') as HTMLInputElement;
let lastConnState: 'connecting' | 'connected' | 'disconnected' = 'connecting';

function updateConnPill(): void {
  connPill.classList.toggle('connected', lastConnState === 'connected');
  connPill.classList.toggle('disconnected', lastConnState === 'disconnected');
  if (lastConnState === 'connected') {
    connPillText.textContent = network?.pingMs !== null && network?.pingMs !== undefined
      ? `Connected • ${network.pingMs}ms`
      : 'Connected';
  } else if (lastConnState === 'connecting') {
    connPillText.textContent = 'Connecting…';
  } else {
    connPillText.textContent = 'Offline';
  }
}

randomNameBtn.addEventListener('click', () => {
  const pick = RANDOM_CALLSIGNS[Math.floor(Math.random() * RANDOM_CALLSIGNS.length)];
  nameInput.value = pick;
  nameInput.focus();
});

copyCodeButton.addEventListener('click', () => {
  const code = latestRoom?.code ?? '';
  if (!code) return;
  const markCopied = () => {
    copyCodeButton.textContent = 'Copied!';
    copyCodeButton.classList.add('copied');
    showCopyToast(`Copied #${code}!`);
    setTimeout(() => {
      copyCodeButton.textContent = 'Copy Code';
      copyCodeButton.classList.remove('copied');
    }, 1500);
  };
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(code).then(markCopied).catch(() => {
      const ta = document.createElement('textarea');
      ta.value = code;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      markCopied();
    });
  } else {
    const ta = document.createElement('textarea');
    ta.value = code;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    markCopied();
  }
});

exploreSoloButton.addEventListener('click', () => {
  enterMapExplore();
});

retryButtons.forEach((b) => b.addEventListener('click', () => {
  appMode = 'LOBBY';
  network.reconnect();
}));
restartBtn.addEventListener('click', () => {
  clearPlayerRigs();
  network.restartRoom();
});

createJoin.addEventListener('submit', (event) => {
  event.preventDefault();
  if (soloMode) exitMapExploreToLobby();
  appMode = 'ONLINE';
  soloMode = false;
  const data = new FormData(createJoin);
  const name = String(data.get('name') ?? '').trim();
  const code = String(data.get('code') ?? '').trim().toUpperCase();
  const action = (event.submitter as HTMLButtonElement | null)?.value ?? 'create';
  if (!name) {
    connectionStatus.textContent = 'Please enter a display name.';
    return;
  }
  if (action === 'create') {
    network.createRoom(name);
  } else {
    if (code.length < 4) {
      connectionStatus.textContent = 'Enter a 4-character room code to join.';
      return;
    }
    network.joinRoom(code, name);
  }
});

startButton.addEventListener('click', () => {
  if (!latestRoom || latestRoom.players.length < 2) return;
  requestGameFullscreen();
  network.startMatch();
});

network = new MatchClient(
  import.meta.env.VITE_WS_URL
    ?? import.meta.env.VITE_SERVER_URL
    ?? 'wss://escape-room-4.onrender.com',
  (room) => {
    if (appMode === 'MAP_EXPLORE') return;
    appMode = 'ONLINE';
    const prevPhase = latestRoom?.phase;
    latestRoom = room;
    if (soloMode) {
      soloMode = false;
      clearSoloRigs();
      setExploreSpawnMarkersVisible(false);
      syncExplorePanelUI();
    }
    if (room.phase === 'LOBBY' && prevPhase !== 'LOBBY') {
      playedLureIds.clear();
      clearPlayerRigs();
    } else if (room.phase === 'IN_MATCH') {
      const sampleTime = performance.now();
      for (const p of room.players) {
        if (p.id === network.playerId || !p.role) continue;
        pushRemoteSample(p.id, { t: sampleTime, x: p.x, y: p.y, z: p.z, yaw: p.yaw });
      }
    }
    createJoin.style.display = 'none';
    roomView.style.display = 'grid';
    (lobby.querySelector('#roomCode') as HTMLElement).textContent = `#${room.code}`;
    (lobby.querySelector('#playerCount') as HTMLElement).textContent = `${room.players.length}/5 players`;

    const ready = room.players.length >= 2;
    lobbyStatus.textContent = ready
      ? `Ready to start • ${room.players.length}/5 players (random role deal)`
      : `Waiting for players… ${room.players.length}/5 (need 2+)`;
    lobbyStatus.classList.toggle('ready', ready);

    const playerList = lobby.querySelector('#playerList') as HTMLUListElement;
    const slotItems: HTMLLIElement[] = [];
    for (let slot = 0; slot < 5; slot++) {
      const p = room.players[slot];
      const item = document.createElement('li');
      if (!p) {
        item.className = 'er-roster-slot empty';
        item.innerHTML = `<span>Slot ${slot + 1} — Open</span><span style="font-size:10px;opacity:.7">${slot === 4 ? '4v1 CAP' : 'WAITING'}</span>`;
        slotItems.push(item);
        continue;
      }
      item.className = 'er-roster-slot';
      const left = document.createElement('span');
      left.className = 'er-slot-left';
      const dot = document.createElement('span');
      dot.className = 'er-slot-dot';
      dot.setAttribute('aria-hidden', 'true');
      const nameSpan = document.createElement('span');
      nameSpan.className = 'er-slot-name';
      nameSpan.textContent = p.id === network.playerId ? `${p.name} (You)` : p.name;
      left.append(dot, nameSpan);
      if (p.id === room.hostId) {
        const hostBadge = document.createElement('span');
        hostBadge.className = 'er-host-badge';
        hostBadge.textContent = '♛ HOST';
        left.appendChild(hostBadge);
      }
      const badge = document.createElement('span');
      if (room.phase === 'LOBBY' || !p.role) {
        badge.className = 'er-role-badge hidden';
        badge.textContent = 'RANDOM ROLE';
      } else if (p.role === 'ghost') {
        badge.className = 'er-role-badge ghost';
        badge.textContent = 'THE PALE NUN';
      } else {
        badge.className = 'er-role-badge survivor';
        badge.textContent = p.survivorClass ? getSurvivorClassLabel(p.survivorClass) : 'SURVIVOR';
      }
      item.append(left, badge);
      slotItems.push(item);
    }
    playerList.replaceChildren(...slotItems);
    updateStartButtonState();
  },
  (state, message) => {
    connected = state === 'connected';
    lastConnState = state;
    updateConnPill();
    connectionStatus.textContent = message;
    roomConnectionStatus.textContent = message;
    submitButtons.forEach((b) => { b.disabled = !connected; });
    updateStartButtonState();
    retryButtons.forEach((b) => { b.style.display = state === 'disconnected' ? 'block' : 'none'; });
  },
  (message) => {
    connectionStatus.textContent = message;
    roomConnectionStatus.textContent = message;
    roomConnectionStatus.style.color = '#fca5a5';
  },
  () => {
    clearPlayerRigs();
    latestRoom = null;
  },
  (ev: HighPriorityEvent) => {
    if (ev.kind === 'knife_strike' && ev.hit) {
      if (ev.actorId === network.playerId) hitMarkerTimer = 0.28;
      spawnBloodBurst(ev.x, ev.y, ev.z, Boolean(ev.lethal));
    } else if (ev.kind === 'player_killed') {
      spawnBloodBurst(ev.x, ev.y, ev.z, true);
    } else if (ev.kind === 'door_toggle') {
      // Apply immediate door open/close prediction so stale SNAPSHOT packets can't slam a door shut mid-stride!
      optimisticDoors.set(ev.doorId, { open: ev.open, until: performance.now() + 450 });
      if (ev.open) remoteOpenDoors.add(ev.doorId);
      else remoteOpenDoors.delete(ev.doorId);
      horrorAudio.playDoorSfx(ev.open);
    }
  },
  () => {
    updateConnPill();
  }
);

// ---- Pure Offline MAP_EXPLORE State (zero Ghost AI, zero combat, zero WebSocket) ----
let activeRole: 'survivor' | 'ghost' = 'survivor';
let soloNotice = '';
let soloNoticeUntil = 0;
let soloClock = 0;
let localHiddenSpotId: string | null = null;
let localOpenedSpotId: string | null = null;
let localOpenedSpotTimer = 0;
const localOpenDoors = new Set<string>();
const remoteOpenDoors = new Set<string>();
const optimisticDoors = new Map<string, { open: boolean; until: number }>();
let localInputSeq = 0;
let prevDoorCount = 0;
let prevRemoteHidden = false;
let lastRenderedHideType: string | null = null;
let lastRadarPingAt = 0;

function pushSoloNotice(msg: string, dur = 2.4): void {
  soloNotice = msg;
  soloNoticeUntil = soloClock + dur;
}

function inOnlineMatch(): boolean {
  return Boolean(latestRoom && latestRoom.phase === 'IN_MATCH');
}
function getLocalPlayerSnapshot() {
  return latestRoom?.players.find((p) => p.id === network.playerId) ?? null;
}
function getActiveRole(): 'survivor' | 'ghost' {
  const me = getLocalPlayerSnapshot();
  if (inOnlineMatch() && me?.role) return me.role;
  return activeRole;
}

function getGhostAbilityTargetId(): string | null {
  const me = getLocalPlayerSnapshot();
  if (!me || me.role !== 'ghost' || !latestRoom) return null;
  const cp = Math.cos(pitch);
  const lookX = -Math.sin(yaw) * cp;
  const lookY = Math.sin(pitch);
  const lookZ = -Math.cos(yaw) * cp;
  let bestId: string | null = null;
  let bestDot = 0.38;
  for (const survivor of latestRoom.players) {
    if (survivor.role !== 'survivor' || (survivor.status !== 'ALIVE' && survivor.status !== 'HIDDEN')) continue;
    if (survivor.invisibleUntil > latestRoom.serverTime) continue;
    const dx = survivor.x - me.x;
    const dy = survivor.y + 1.0 - (me.y + GHOST_EYE_HEIGHT);
    const dz = survivor.z - me.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 0.01 || dist > 45) continue;
    const dot = (dx * lookX + dy * lookY + dz * lookZ) / dist;
    if (dot > bestDot) {
      bestDot = dot;
      bestId = survivor.id;
    }
  }
  return bestId;
}
function getCurrentHiddenSpot(): HidingSpot | null {
  if (inOnlineMatch()) {
    const me = getLocalPlayerSnapshot();
    if (me?.status === 'HIDDEN' && me.hiddenSpotId) {
      return HIDING_SPOTS.find((s) => s.id === me.hiddenSpotId) ?? null;
    }
    return null;
  }
  if (activeRole === 'survivor' && localHiddenSpotId) {
    return HIDING_SPOTS.find((s) => s.id === localHiddenSpotId) ?? null;
  }
  return null;
}

function updateHideOverlay(spot: HidingSpot | null): void {
  const type = spot?.type ?? null;
  if (type === lastRenderedHideType) return;
  lastRenderedHideType = type;
  if (!type) {
    hideOverlay.style.display = 'none';
    hideOverlay.innerHTML = '';
    return;
  }
  hideOverlay.style.display = 'block';
  if (type === 'locker') {
    hideOverlay.innerHTML = `
      <div style="position:absolute;inset:0;background:linear-gradient(90deg,#050808 0%,#050808 20%,rgba(5,8,8,.35) 30%,rgba(5,8,8,.35) 70%,#050808 80%,#050808 100%)"></div>
      <div style="position:absolute;inset:0;background:repeating-linear-gradient(180deg,rgba(6,10,10,.92) 0px,rgba(6,10,10,.92) 22px,rgba(0,0,0,0) 22px,rgba(0,0,0,0) 40px)"></div>
      <div style="position:absolute;inset:0;box-shadow:inset 0 0 120px 60px rgba(0,0,0,.92)"></div>`;
  } else if (type === 'alcove') {
    hideOverlay.innerHTML = `
      <div style="position:absolute;inset:0;background:linear-gradient(90deg,#030506 0%,#030506 28%,rgba(3,5,6,.08) 42%,rgba(3,5,6,.08) 58%,#030506 72%,#030506 100%)"></div>
      <div style="position:absolute;inset:0;box-shadow:inset 0 0 130px 55px rgba(0,0,0,.9)"></div>`;
  } else {
    hideOverlay.innerHTML = `
      <div style="position:absolute;inset:0;background:linear-gradient(180deg,#050808 0%,#050808 38%,rgba(0,0,0,.08) 46%,rgba(0,0,0,.08) 72%,#050808 84%,#050808 100%)"></div>
      <div style="position:absolute;inset:0;box-shadow:inset 0 0 90px 45px rgba(0,0,0,.88)"></div>`;
  }
}

function drawSquadRadar(
  viewerX: number,
  viewerY: number,
  viewerZ: number,
  viewerYaw: number,
  isTracker: boolean,
  ghostPos: THREE.Vector3 | null,
  teammates: Array<{ x: number; y: number; z: number; name: string; status: string }>,
  remains: DeathRemains[],
  range: number,
  timeSec: number,
  escapeDoor?: { x: number; y: number; z: number; unlocked: boolean; floor: number } | null,
  highlightExit = false
): void {
  const S = 156;
  const C = S / 2;
  const maxR = C - 8;
  const c = radarCtx;
  c.clearRect(0, 0, S, S);

  // Subtle concentric distance rings
  c.strokeStyle = 'rgba(94,234,212,0.22)';
  c.lineWidth = 1;
  for (const r of [24, 48, maxR]) {
    c.beginPath();
    c.arc(C, C, r, 0, Math.PI * 2);
    c.stroke();
  }
  c.beginPath();
  c.moveTo(C, 6); c.lineTo(C, S - 6);
  c.moveTo(6, C); c.lineTo(S - 6, C);
  c.stroke();

  // Sweep line
  const ang = timeSec * 2.2;
  c.strokeStyle = 'rgba(94,234,212,0.42)';
  c.beginPath();
  c.moveTo(C, C);
  c.lineTo(C + Math.cos(ang) * maxR, C + Math.sin(ang) * maxR);
  c.stroke();

  const cosY = Math.cos(viewerYaw);
  const sinY = Math.sin(viewerYaw);
  const scale = (maxR - 4) / range;
  const toRadar = (wx: number, wz: number) => {
    const dx = wx - viewerX;
    const dz = wz - viewerZ;
    const lr = dx * cosY - dz * sinY;
    const lf = -dx * sinY - dz * cosY;
    const d = Math.hypot(lr, lf);
    const clamped = Math.min(maxR - 6, d * scale);
    const k = d > 1e-4 ? clamped / d : 0;
    return { x: C + lr * k, y: C - lf * k, outOfRange: d * scale > maxR - 6, dist: d };
  };

  c.font = 'bold 9px ui-monospace, monospace';
  c.textAlign = 'center';

  // Fallen teammates' remains as faint crimson X markers
  c.strokeStyle = 'rgba(220,38,38,0.68)';
  c.lineWidth = 1.6;
  for (const rem of remains) {
    const pt = toRadar(rem.x, rem.z);
    c.beginPath();
    c.moveTo(pt.x - 3.5, pt.y - 3.5); c.lineTo(pt.x + 3.5, pt.y + 3.5);
    c.moveTo(pt.x + 3.5, pt.y - 3.5); c.lineTo(pt.x - 3.5, pt.y + 3.5);
    c.stroke();
  }

  // Living teammates with floor indicator (F0-F4)
  for (const tm of teammates) {
    if (tm.status !== 'ALIVE' && tm.status !== 'HIDDEN') continue;
    const pt = toRadar(tm.x, tm.z);
    const fl = getFloorFromY(tm.y);
    c.fillStyle = tm.status === 'HIDDEN' ? '#93c5fd' : '#34d399';
    c.beginPath();
    c.arc(pt.x, pt.y, 3.6, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#e2e8f0';
    c.fillText(`F${fl}`, pt.x, pt.y - 6);
  }

  // Ghost marker:
  // - Tracker: ALWAYS-ON live red marker (clamped to rim with arrow pulse if outside range)
  // - Other Survivors: nearby proximity ping within 16m
  if (ghostPos) {
    const dist3d = Math.hypot(ghostPos.x - viewerX, ghostPos.y - viewerY, ghostPos.z - viewerZ);
    const showGhost = isTracker || dist3d <= 16.0;
    if (showGhost) {
      const pt = toRadar(ghostPos.x, ghostPos.z);
      const proximity = Math.max(0.15, Math.min(1, 1 - dist3d / 24));
      const pulse = 4.5 + Math.sin(timeSec * (6 + proximity * 14)) * (1.8 + proximity * 2.2);
      c.fillStyle = `rgba(244,63,94,${0.28 + proximity * 0.35})`;
      c.beginPath();
      c.arc(pt.x, pt.y, pulse + 3, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = '#f43f5e';
      c.beginPath();
      c.arc(pt.x, pt.y, 4.4, 0, Math.PI * 2);
      c.fill();
      if (isTracker && pt.outOfRange) {
        c.fillStyle = '#fecdd3';
        c.fillText(`${Math.round(dist3d)}m`, pt.x, pt.y + 11);
      } else {
        c.fillStyle = '#fecdd3';
        c.fillText(`F${getFloorFromY(ghostPos.y)}`, pt.x, pt.y - 7);
      }
      if (dist3d < 12 && timeSec - lastRadarPingAt > 1.25) {
        lastRadarPingAt = timeSec;
        horrorAudio.playRadarPing();
      }
    }
  }

  // Active Escape Door marker (Survivors only — Ghost never receives a map!)
  if (escapeDoor) {
    const pt = toRadar(escapeDoor.x, escapeDoor.z);
    const dist3d = Math.hypot(escapeDoor.x - viewerX, escapeDoor.y - viewerY, escapeDoor.z - viewerZ);
    const bright = escapeDoor.unlocked || highlightExit;
    const pulse = bright ? 5.8 + Math.sin(timeSec * 6.5) * 1.4 : 4.6 + Math.sin(timeSec * 3.0) * 0.6;
    c.save();
    c.translate(pt.x, pt.y);
    c.rotate(Math.PI / 4);
    c.fillStyle = bright ? 'rgba(52,211,153,0.92)' : 'rgba(45,212,191,0.68)';
    c.strokeStyle = '#ecfdf5';
    c.lineWidth = bright ? 1.6 : 1.0;
    c.fillRect(-pulse * 0.72, -pulse * 0.72, pulse * 1.44, pulse * 1.44);
    c.strokeRect(-pulse * 0.72, -pulse * 0.72, pulse * 1.44, pulse * 1.44);
    c.restore();
    c.fillStyle = bright ? '#a7f3d0' : '#99f6e4';
    c.fillText(
      pt.outOfRange ? `EX F${escapeDoor.floor} ${Math.round(dist3d)}m` : `EXIT F${escapeDoor.floor}`,
      pt.x,
      pt.y - 8
    );
  }

  // Self dot + current floor tag
  c.fillStyle = '#5eead4';
  c.beginPath();
  c.arc(C, C, 3.8, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = 'rgba(153,246,228,0.85)';
  c.fillText(`F${getFloorFromY(viewerY)}`, C, 15);
}

const FLOOR_NAMES: Record<FloorIndex, string> = {
  0: 'FLOOR 0 — Foyer, Kitchen & Morgue',
  1: 'FLOOR 1 — Balcony, Library & Suites',
  2: 'FLOOR 2 — Asylum Wards & OR',
  3: 'FLOOR 3 — Attic Lab & Archive',
  4: 'FLOOR 4 — Belfry, Cells & Sanctum',
};

let lastNetSend = 0;
let lastTime = performance.now();
let lastHudText = '';
let lastAbilityHtml = '';
let lastPromptText = '';
let lastNoticeText = '';
let lastVignetteCss = '';
let currentFov = 75;
const tmpColdAmbient = new THREE.Color(0x527a88);
const tmpColdFog = new THREE.Color(0x0c161d);
const viewerPosVec = new THREE.Vector3();

function animate(now: number): void {
  requestAnimationFrame(animate);
  const dt = Math.min((now - lastTime) / 1000, 0.05);
  const timeSec = now / 1000;
  lastTime = now;

  if (keys.has('Tab')) keys.delete('Tab');
  if (keys.has('Tab')) {
    keys.delete('Tab');
    if (appMode === 'MAP_EXPLORE') {
      localHiddenSpotId = null;
      hiddenYawOffset = 0;
      activeRole = activeRole === 'survivor' ? 'ghost' : 'survivor';
      yaw = activeRole === 'ghost' ? soloGhostYaw : soloSurvivorYaw;
      pitch = 0;
      syncExplorePanelUI();
      pushSoloNotice(
        activeRole === 'ghost'
          ? 'Controlling The Pale Nun (Relic Cross) — press [V] for 3P/Front view'
          : `Controlling ${SURVIVOR_LABELS[soloSurvivorRigKind]} — press [M] to swap, [V] for 3P/Front view`,
        2.6
      );
    }
  }
  if (appMode === 'MAP_EXPLORE' && keys.has('KeyM')) {
    keys.delete('KeyM');
    const order: SurvivorClass[] = ['warden', 'veil', 'tracker', 'medic'];
    soloSurvivorRigKind = order[(order.indexOf(soloSurvivorRigKind) + 1) % order.length];
    const next = order[(order.indexOf(soloSurvivorRigKind) + 1) % order.length];
    activeRole = 'survivor';
    setSoloSurvivorRig(next);
    syncExplorePanelUI();
    pushSoloNotice(`Replica rig: ${getSurvivorClassLabel(soloSurvivorRigKind)} — press [R] to preview 120s clone`, 2.6);
    pushSoloNotice(`Switched Survivor: ${SURVIVOR_LABELS[next]} ([V] for Front/3P view)`, 2.6);
  }

  // Apply light exponential smoothing to right-thumb touch camera deltas for steady micro-aim
  if (
    Math.abs(lookTargetYawDelta) > 1e-5 ||
    Math.abs(lookTargetPitchDelta) > 1e-5 ||
    Math.abs(lookSmoothedYawVel) > 1e-5 ||
    Math.abs(lookSmoothedPitchVel) > 1e-5
  ) {
    const blend = 1 - Math.exp(-26 * dt);
    const stepYaw = lookTargetYawDelta * blend;
    const stepPitch = lookTargetPitchDelta * blend;
    lookTargetYawDelta -= stepYaw;
    lookTargetPitchDelta -= stepPitch;
    lookSmoothedYawVel = stepYaw;
    lookSmoothedPitchVel = stepPitch;
    if (getCurrentHiddenSpot()) {
      hiddenYawOffset = Math.max(-0.42, Math.min(0.42, hiddenYawOffset + stepYaw));
      pitch = Math.max(-0.28, Math.min(0.28, pitch + stepPitch));
    } else {
      yaw += stepYaw;
      pitch = Math.max(-1.25, Math.min(1.25, pitch + stepPitch));
    }
    if (Math.abs(lookTargetYawDelta) < 1e-4) lookTargetYawDelta = 0;
    if (Math.abs(lookTargetPitchDelta) < 1e-4) lookTargetPitchDelta = 0;
  }

  if (document.pointerLockElement !== renderer.domElement) {
    const turn = ((keys.has('ArrowLeft') || keys.has('KeyJ') ? 1 : 0) - (keys.has('ArrowRight') || keys.has('KeyL') ? 1 : 0)) * 2.2 * dt;
    if (getCurrentHiddenSpot()) hiddenYawOffset = Math.max(-0.42, Math.min(0.42, hiddenYawOffset + turn));
    else yaw += turn;
  }

  const online = inOnlineMatch();
  const me = getLocalPlayerSnapshot();
  const role = getActiveRole();
  const serverTime = latestRoom?.serverTime ?? timeSec;

  const forwardX = -Math.sin(yaw);
  const forwardZ = -Math.cos(yaw);
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);
  const kbF = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
  const kbR = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
  const fInput = Math.max(-1, Math.min(1, kbF - joyY));
  const rInput = Math.max(-1, Math.min(1, kbR + joyX));
  let moveX = fInput * forwardX + rInput * rightX;
  let moveZ = fInput * forwardZ + rInput * rightZ;
  const moveLen = Math.hypot(moveX, moveZ);
  if (moveLen > 1) { moveX /= moveLen; moveZ /= moveLen; }
  const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight') || joySprint || touchSprintToggle;
  const moveY =
    (keys.has('Space') || touchRiseHeld ? 1 : 0) -
    (keys.has('ControlLeft') || keys.has('ControlRight') || keys.has('KeyC') || touchDescendHeld ? 1 : 0);

  let ghostWorldPos: THREE.Vector3 | null = null;
  let ghostAntiGravNow = false;
  let openedSpotId: string | null = null;
  const occupiedSpots = new Set<string>();
  let flashlightEnabled = true;
  let viewerX = 0, viewerY = 0, viewerZ = 0, viewerMoving = false;
  let viewerYaw = yaw;
  let viewerPitch = pitch;
  let isFrozen = false, isHypnotized = false, isInvisible = false, isWallPhasing = false;
  let viewerHasKey = false;
  let distToGhost = 999;

  if (latestRoom) {
    if (latestRoom.phase === 'LOBBY') {
      lobby.style.display = soloMode ? 'none' : 'grid';
      matchBanner.style.display = 'none';
    } else if (latestRoom.phase === 'COUNTDOWN') {
      lobby.style.display = 'none';
      matchBanner.style.display = 'block';
      if (me?.role === 'ghost') {
        bannerText.textContent = 'YOU ARE THE GHOST';
        bannerText.style.color = '#fb7185';
        bannerSub.textContent = `${GHOST_LABEL} • Match starting…`;
      } else if (me?.role === 'survivor') {
        bannerText.textContent = 'YOU ARE A SURVIVOR';
        bannerText.style.color = '#5eead4';
        bannerSub.textContent = `${me.survivorClass ? SURVIVOR_LABELS[me.survivorClass] : 'Survivor'} • Match starting…`;
      } else {
        bannerText.textContent = 'MATCH STARTING…';
        bannerText.style.color = '#f8fafc';
        bannerSub.textContent = '';
      }
      restartBtn.style.display = 'none';
    } else if (latestRoom.phase === 'END_SCREEN') {
      lobby.style.display = 'none';
      matchBanner.style.display = 'block';
      const outcome = latestRoom.escapeDoor?.matchOutcome;
      const ghostWon = outcome === 'GHOST_WINS' || latestRoom.winner === 'GHOST';
      bannerText.textContent = ghostWon ? 'GHOST WINS' : 'SURVIVORS WIN';
      bannerText.style.color = ghostWon ? '#fb7185' : '#5eead4';
      const reasonLine = latestRoom.escapeDoor?.winReason ? `${latestRoom.escapeDoor.winReason}\n` : '';
      bannerSub.style.whiteSpace = 'pre-line';
      bannerSub.textContent =
        reasonLine +
        latestRoom.players
          .filter((p) => p.role)
          .map((p) =>
            p.role === 'ghost'
              ? `${p.name}: Ghost (${GHOST_LABEL})`
              : `${p.name}: ${p.survivorClass ? SURVIVOR_LABELS[p.survivorClass] : 'Survivor'} [${p.status}]`
          )
          .join('  •  ');
      restartBtn.style.display = latestRoom.hostId === network.playerId ? 'inline-block' : 'none';
      if (document.pointerLockElement === renderer.domElement) document.exitPointerLock();
    } else {
      lobby.style.display = 'none';
      matchBanner.style.display = 'none';
    }

    // Play any new spatial Lure sound & blood burst events
    const feedback = latestRoom.abilityFeedback;
    if (feedback && feedback.actorId === network.playerId && feedback.action === 'knife' && feedback.accepted && feedback.at !== lastAbilityFeedbackAt) {
      lastAbilityFeedbackAt = feedback.at;
      hitMarkerTimer = 0.24;
    }
    for (const ev of (latestRoom.events ?? []) as WorldEvent[]) {
      if (ev.kind === 'lure_sound' && !playedLureIds.has(ev.id)) {
        playedLureIds.add(ev.id);
        if (me && me.role === 'survivor') {
          const dx = ev.x - me.x;
          const dz = ev.z - me.z;
          const dist = Math.hypot(dx, ev.y - me.y, dz);
          const pan = (dx * Math.cos(yaw) - dz * Math.sin(yaw)) / Math.max(1, dist);
          const vol = Math.max(0, 1 - dist / 24);
          horrorAudio.playSpatialLure(ev.sound, pan, vol);
        }
      } else if (ev.kind === 'blood_burst' && !seenBloodIds.has(ev.id)) {
        seenBloodIds.add(ev.id);
        spawnBloodBurst(ev.x, ev.y, ev.z, ev.lethal);
      } else if (ev.kind === 'replica_shatter' && !seenBloodIds.has(`replica_${ev.id}`)) {
        seenBloodIds.add(`replica_${ev.id}`);
        spawnReplicaShatter(ev.x, ev.y, ev.z);
      }
    }

    // Sync persistent fallen corpses & expanding glossy crimson blood pools
    syncRemains(latestRoom.remains ?? [], serverTime);
    syncReplicaRigs(latestRoom.replicas ?? [], latestRoom.phase, serverTime, timeSec);

    // Single authoritative rig map driven solely by room.players
    const seen = new Set<string>();
    for (const p of latestRoom.players) {
      if (latestRoom.phase === 'LOBBY' || !p.role) continue;
      seen.add(p.id);
      if (p.role === 'ghost') {
        ghostWorldPos = new THREE.Vector3(p.x, p.y, p.z);
        ghostAntiGravNow = p.antiGravActive;
      }
      if (p.status === 'HIDDEN' && p.hiddenSpotId) occupiedSpots.add(p.hiddenSpotId);

      const sCls = p.survivorClass ?? 'warden';
      const rigKey = p.role === 'ghost' ? `ghost_${GHOST_ID}` : `surv_${sCls}`;
      let entry = playerRigs.get(p.id);
      if (!entry || entry.key !== rigKey) {
        if (entry) {
          disposeRigEntry(entry.rig);
          entry.nameplate.material.map?.dispose();
          entry.nameplate.material.dispose();
          scene.remove(entry.nameplate);
        }
        const rig = p.role === 'ghost' ? createNunGhostRig() : createRigForSurvivorClass(sCls);
        setRigCastShadow(rig.group, true);
        scene.add(rig.group);
        const nameplate = createNameplate(p.name, p.role);
        entry = { rig, role: p.role, key: rigKey, nameplate };
        playerRigs.set(p.id, entry);
      } else if (entry.role !== p.role) {
        entry.role = p.role;
      }

      // Always hide local player's own standing rig and any DEAD/HIDDEN/ESCAPED players' standing rigs
      // (DEAD players render solely via syncRemains() as fallen corpses + blood pools through END_SCREEN!)
      const isLocal = p.id === network.playerId;
      const isHiddenByVeil = p.role === 'survivor' && p.invisibleUntil > serverTime && me?.role === 'ghost';

      // Smooth 70ms jitter-buffer interpolation for remote players
      const interp = !isLocal ? sampleRemoteInterpolated(p.id, now - INTERP_DELAY_MS) : null;
      const renderX = interp ? interp.x : p.x;
      const renderY = interp ? interp.y : p.y;
      const renderZ = interp ? interp.z : p.z;
      const renderYaw = interp ? interp.yaw : p.yaw;

      if (interp) {
        entry.rig.group.position.set(renderX, renderY, renderZ);
        entry.rig.group.rotation.y = yawToModelRotationY(renderYaw);
      } else {
        entry.rig.group.position.lerp(new THREE.Vector3(renderX, renderY, renderZ), 0.35);
        entry.rig.group.rotation.y = lerpAngle(entry.rig.group.rotation.y, yawToModelRotationY(renderYaw), 0.35);
      }
      entry.rig.group.scale.set(1, 1, 1);
      const nameplateVisible =
        !isLocal &&
        p.status === 'ALIVE' &&
        (latestRoom.phase !== 'IN_MATCH' || !isHiddenByVeil);
      entry.rig.group.visible = nameplateVisible;
      entry.nameplate.visible = nameplateVisible;
      entry.nameplate.position.set(renderX, renderY + 2.55, renderZ);

      const isHealPulseOn = latestRoom.healPulseUntil > serverTime;
      const isHealedTarget = isHealPulseOn && (latestRoom.lastHealedIds ?? []).includes(p.id);
      updateHealedAuraFor(
        p.id,
        !isLocal && isHealedTarget && p.role === 'survivor' && p.status === 'ALIVE',
        p.x,
        p.y,
        p.z,
        timeSec
      );

      // Compute real remote horizontal velocity so AnimationMixer blends Idle / Walk / Sprint smoothly!
      const prev = entry.rig.group.userData.lastNetPos as { x: number; z: number; t: number } | undefined;
      let remoteSpeed = 0;
      if (prev) {
        const dtS = Math.max(0.016, timeSec - prev.t);
        remoteSpeed = Math.min(10, Math.hypot(renderX - prev.x, renderZ - prev.z) / dtS);
      }
      entry.rig.group.userData.lastNetPos = { x: renderX, z: renderZ, t: timeSec };

      if (p.role === 'ghost' && me?.role === 'survivor') {
        const gDist = Math.hypot(p.x - me.x, p.z - me.z);
        const toGX = (p.x - me.x) / Math.max(0.01, gDist);
        const toGZ = (p.z - me.z) / Math.max(0.01, gDist);
        const dot = toGX * (-Math.sin(yaw)) + toGZ * (-Math.cos(yaw));
        const flashHit = Boolean(me.flashlightOn && gDist < 20 && dot > 0.88);
        entry.rig.updateAnimation(remoteSpeed, timeSec, {
          flashlightHit: flashHit,
          frozen: p.frozenUntil > serverTime,
          attacking: p.knifeSwingUntil > serverTime,
          casting: p.teleportPendingUntil > serverTime,
          isLocal,
          viewerDist: gDist,
        });
      } else {
        const ghostFrozenNow = Boolean(latestRoom.players.some((g) => g.role === 'ghost' && g.frozenUntil > serverTime));
        entry.rig.updateAnimation(remoteSpeed, timeSec, {
          targetPos: p.survivorClass === 'tracker' ? ghostWorldPos : null,
          healActive: p.survivorClass === 'medic' && isHealPulseOn,
          radarActive: p.survivorClass === 'tracker' && p.radarPulseUntil > serverTime,
          invisibleActive: p.survivorClass === 'veil' && p.invisibleUntil > serverTime,
          freezeActive: p.survivorClass === 'warden' && ghostFrozenNow,
          hypnotized: p.hypnotizedUntil > serverTime,
          frozen: p.frozenUntil > serverTime,
          dead: p.status === 'DEAD',
          isLocal,
        });
      }
    }
    for (const [id, entry] of playerRigs) {
      if (!seen.has(id)) {
        disposeRigEntry(entry.rig);
        entry.nameplate.material.map?.dispose();
        entry.nameplate.material.dispose();
        scene.remove(entry.nameplate);
        playerRigs.delete(id);
        remoteBuffers.delete(id);
        updateHealedAuraFor(id, false, 0, 0, 0, timeSec);
      }
    }
  }

  if (online && me) {
    openedSpotId = latestRoom?.openedSpotId ?? null;
    remoteOpenDoors.clear();
    if (latestRoom?.openDoors) for (const id of latestRoom.openDoors) remoteOpenDoors.add(id);
    // Keep immediate door_toggle predictions active briefly so stale snapshots never rubber-band doorway crossings!
    for (const [dId, opt] of optimisticDoors) {
      if (remoteOpenDoors.has(dId) === opt.open || now >= opt.until) {
        optimisticDoors.delete(dId);
      } else if (opt.open) {
        remoteOpenDoors.add(dId);
      } else {
        remoteOpenDoors.delete(dId);
      }
    }
    if (remoteOpenDoors.size !== prevDoorCount) {
      horrorAudio.playDoorSfx(remoteOpenDoors.size > prevDoorCount);
      prevDoorCount = remoteOpenDoors.size;
    }

    const isNowHidden = me.status === 'HIDDEN';
    if (isNowHidden !== prevRemoteHidden) {
      prevRemoteHidden = isNowHidden;
      hiddenYawOffset = 0;
      horrorAudio.playLockerSfx(isNowHidden);
    }

    const isLocalDead = me.status === 'DEAD';
    const mustSendNow = !isLocalDead && (queuedAbility !== null || queuedReplica || queuedInteract || queuedFire);
    if (!isLocalDead && (mustSendNow || now - lastNetSend >= 45)) {
      lastNetSend = now;
      if (queuedInteract) {
        const nearDoorOpt = findNearestDoor(localSmoothPos.x, localSmoothPos.y, localSmoothPos.z, DOOR_INTERACT_RANGE);
        const nearSpotOpt = findNearestHidingSpot(localSmoothPos.x, localSmoothPos.y, localSmoothPos.z, HIDE_INTERACT_RANGE, occupiedSpots);
        const dDistOpt = nearDoorOpt ? Math.hypot(localSmoothPos.x - nearDoorOpt.x, localSmoothPos.z - nearDoorOpt.z) : Infinity;
        const sDistOpt = nearSpotOpt ? Math.hypot(localSmoothPos.x - nearSpotOpt.x, localSmoothPos.z - nearSpotOpt.z) : Infinity;
        if (nearDoorOpt && dDistOpt < sDistOpt) {
          const nextOpen = !remoteOpenDoors.has(nearDoorOpt.id);
          optimisticDoors.set(nearDoorOpt.id, { open: nextOpen, until: now + 450 });
          if (nextOpen) remoteOpenDoors.add(nearDoorOpt.id);
          else remoteOpenDoors.delete(nearDoorOpt.id);
        }
      }
      network.sendInput({
        moveX: me.status === 'HIDDEN' ? 0 : moveX,
        moveY: me.role === 'ghost' && me.antiGravActive ? moveY : 0,
        moveZ: me.status === 'HIDDEN' ? 0 : moveZ,
        yaw,
        pitch,
        sprint,
        abilitySlot: queuedAbility,
        abilityTargetId: queuedAbility === 1 ? getGhostAbilityTargetId() : null,
        castReplica: queuedReplica,
        fire: queuedFire,
        interact: queuedInteract,
        seq: ++localInputSeq,
      });
      queuedAbility = null;
      queuedReplica = false;
      queuedInteract = false;
      queuedFire = false;
    } else if (isLocalDead) {
      queuedAbility = null;
      queuedReplica = false;
      queuedInteract = false;
      queuedFire = false;
    }

    isFrozen = me.role === 'ghost' && me.frozenUntil > serverTime;
    isHypnotized = me.role === 'survivor' && me.hypnotizedUntil > serverTime;
    isInvisible = me.role === 'survivor' && me.invisibleUntil > serverTime;
    isWallPhasing = me.role === 'ghost' && me.wallPhaseUntil > serverTime;
    viewerHasKey = me.hasKey;

    if (isLocalDead) {
      // Anchor dead player's camera strictly at their exact death coordinates (never teleport!)
      if (!deathAnchor) {
        const myRem = (latestRoom?.remains ?? []).find((rem) => rem.playerId === me.id);
        const fx = myRem ? myRem.x : me.x;
        const fz = myRem ? myRem.z : me.z;
        const fFloorY = myRem ? myRem.floorY : me.y;
        const fYaw = myRem ? myRem.yaw : me.yaw;
        deathAnchor = { x: fx, floorY: fFloorY, z: fz, yaw: fYaw };
        // Slight downward tilt so victim sees their fallen corpse & expanding blood pool below
        pitch = -0.52;
      }
      viewerX = deathAnchor.x;
      viewerY = deathAnchor.floorY;
      viewerZ = deathAnchor.z;
      viewerYaw = yaw;
      viewerPitch = pitch;
      viewerMoving = false;
      flashlightEnabled = false;

      const survs = (latestRoom?.players ?? []).filter((p) => p.role === 'survivor');
      const living = survs.filter((p) => p.status === 'ALIVE' || p.status === 'HIDDEN');
      const livingList = living.length
        ? living.map((p) => `${p.name} (${Math.round(p.hp)} HP${p.status === 'HIDDEN' ? ' • HIDDEN' : ''})`).join(', ')
        : 'None';
      const nextDeathBanner =
        `YOU WERE KILLED — Spectating from your death spot\n` +
        `Living Teammates (${living.length}/${survs.length}): ${livingList}`;
      if (nextDeathBanner !== lastDeathBannerText) {
        lastDeathBannerText = nextDeathBanner;
        deathBanner.style.display = 'block';
        deathBanner.textContent = nextDeathBanner;
        deathBanner.style.whiteSpace = 'pre-line';
      }
    } else {
      deathAnchor = null;
      if (lastDeathBannerText) {
        lastDeathBannerText = '';
        deathBanner.style.display = 'none';
      }
      const targetPos = new THREE.Vector3(me.x, me.y, me.z);
      const canPredict =
        me.status === 'ALIVE' &&
        !isFrozen &&
        !isHypnotized &&
        me.teleportPendingUntil <= serverTime;
      const driftDist = localSmoothPos.distanceTo(targetPos);
      if (!localSmoothInitialized || driftDist > 1.6) {
        // Hard snap on initial spawn, Ghost Teleport, or large desync (> 1.6m)
        localSmoothPos.copy(targetPos);
        localPredState.x = me.x;
        localPredState.y = me.y;
        localPredState.z = me.z;
        localPredState.vy = 0;
        localSmoothInitialized = true;
      } else if (canPredict) {
        // Client-side prediction using identical shared/map.ts physics (radius 0.32m, 3-pass MTV sliding)
        const predRadius = me.role === 'ghost' ? GHOST_RADIUS : SURVIVOR_RADIUS;
        const predSpeed =
          me.role === 'ghost'
            ? (sprint ? 9.6 : GHOST_BASE_SPEED)
            : (sprint ? 6.8 : SURVIVOR_BASE_SPEED);
        stepCharacterPhysics(localPredState, moveX, 0, moveZ, predSpeed, predRadius, dt, false, remoteOpenDoors, false);
        // Tuned reconciliation deadband: < 0.45m uses ultra-soft lerp so crossing doorways never yanks backward!
        const predDrift = Math.hypot(me.x - localPredState.x, me.z - localPredState.z);
        const xzGain = predDrift < 0.45 ? 0.04 : 0.18;
        const yDrift = Math.abs(me.y - localPredState.y);
        const yGain = yDrift < 0.45 ? 0.06 : 0.2;
        localPredState.x += (me.x - localPredState.x) * xzGain;
        localPredState.y += (me.y - localPredState.y) * yGain;
        localPredState.z += (me.z - localPredState.z) * xzGain;
        localSmoothPos.set(localPredState.x, localPredState.y, localPredState.z);
      } else {
        localSmoothPos.lerp(targetPos, 0.42);
        localPredState.x = localSmoothPos.x;
        localPredState.y = localSmoothPos.y;
        localPredState.z = localSmoothPos.z;
      }
      viewerX = localSmoothPos.x; viewerY = localSmoothPos.y; viewerZ = localSmoothPos.z;
      viewerYaw = yaw;
      viewerPitch = pitch;
      viewerMoving = me.status === 'ALIVE' && !isFrozen && moveLen > 0.05;
      flashlightEnabled = me.role === 'survivor' && me.flashlightOn && !isInvisible && localFlashlightToggle;
    }

    distToGhost = ghostWorldPos
      ? Math.hypot(viewerX - ghostWorldPos.x, viewerY - ghostWorldPos.y, viewerZ - ghostWorldPos.z)
      : 999;

    // Update HP & Objective Badge strictly for Survivors (Ghost never gets objective coordinates!)
    if (me.role === 'survivor' && latestRoom) {
      const maxHp = me.maxHp || 100;
      hpWrap.style.display = 'flex';
      hpLabel.textContent =
        me.status === 'ESCAPED'
          ? 'ESCAPED!'
          : me.status === 'DEAD'
            ? 'DEAD'
            : `HP ${Math.round(me.hp)}/${maxHp}`;
      hpFill.style.width = `${Math.max(0, Math.min(100, (me.hp / maxHp) * 100))}%`;
      hpFill.style.background =
        me.status === 'ESCAPED' ? '#38bdf8' : me.hp > 60 ? '#10b981' : me.hp >= 50 ? '#f59e0b' : '#ef4444';

      const survTotal = latestRoom.players.filter((p) => p.role === 'survivor').length;
      const edState = latestRoom.escapeDoor;
      const ks = latestRoom.keyState;
      const escapedCount = edState?.escapedIds.length ?? 0;
      const activeEscDoor = latestRoom.escapeDoors[0] ?? null;
      const escDist = activeEscDoor
        ? Math.round(Math.hypot(viewerX - activeEscDoor.x, viewerY - activeEscDoor.y, viewerZ - activeEscDoor.z))
        : null;
      const escTag = activeEscDoor ? `F${activeEscDoor.floor}${escDist !== null ? ` • ${escDist}m` : ''}` : '';
      if (edState?.unlocked) {
        const timerSec = edState.extractionEndsAt !== null
          ? Math.max(0, Math.ceil(edState.extractionEndsAt - serverTime))
          : null;
        keyBadge.textContent = timerSec !== null
          ? `EXIT ${escTag} • ${escapedCount}/${survTotal} • ${timerSec}s`
          : `EXIT ${escTag} UNLOCKED (${escapedCount}/${survTotal})`;
        keyBadge.style.color = '#34d399';
      } else if (me.hasKey) {
        keyBadge.textContent = activeEscDoor ? `KEY HELD → EXIT ${escTag}` : 'KEY: HELD — FIND DOOR';
        keyBadge.style.color = '#fbbf24';
      } else if (ks?.pickedUp) {
        keyBadge.textContent = activeEscDoor ? `KEY: TEAMMATE • EXIT F${activeEscDoor.floor}` : 'KEY: TEAMMATE';
        keyBadge.style.color = '#fcd34d';
      } else if (ks?.droppedAt) {
        keyBadge.textContent = activeEscDoor
          ? `KEY DROP F${ks.droppedAt.floor} • EXIT F${activeEscDoor.floor}`
          : `KEY DROPPED (F${ks.droppedAt.floor})`;
        keyBadge.style.color = '#f97316';
      } else {
        keyBadge.textContent = activeEscDoor ? `FIND 1 KEY • EXIT F${activeEscDoor.floor}` : 'FIND THE 1 KEY';
        keyBadge.style.color = '#cbd5e1';
      }
    } else {
      hpWrap.style.display = 'none';
    }

    // Survivor-Only Squad Mini-Map / Floor Radar (Ghost NEVER receives a map!)
    if (me.role === 'survivor' && latestRoom) {
      radarCanvas.style.display = 'block';
      const isTracker = me.survivorClass === 'tracker';
      const teammates = latestRoom.players
        .filter((p) => p.role === 'survivor' && p.id !== me.id)
        .map((p) => ({ x: p.x, y: p.y, z: p.z, name: p.name, status: p.status }));
      const edRad = latestRoom.escapeDoors[0] ?? null;
      drawSquadRadar(
        viewerX,
        viewerY,
        viewerZ,
        viewerYaw,
        isTracker,
        ghostWorldPos,
        teammates,
        latestRoom.remains ?? [],
        isTracker ? 22.0 : 20.0,
        timeSec,
        edRad ? { x: edRad.x, y: edRad.y, z: edRad.z, unlocked: edRad.unlocked, floor: edRad.floor } : null,
        Boolean(me.hasKey || edRad?.unlocked)
      );
    } else {
      radarCanvas.style.display = 'none';
    }

    // Sync world objects (keys, escape doors, projectiles, events)
    viewerPosVec.set(viewerX, viewerY, viewerZ);
    arena.updateGameObjects(
      timeSec,
      serverTime,
      viewerPosVec,
      viewerHasKey,
      latestRoom!.keys,
      latestRoom!.escapeDoors,
      latestRoom!.projectiles,
      latestRoom!.events
    );
  } else {
    // ---- PURE OFFLINE MAP EXPLORE (no Ghost AI, no combat, no win/loss, no WebSocket) ----
    soloClock += dt;
    if (localOpenedSpotTimer > 0) {
      localOpenedSpotTimer = Math.max(0, localOpenedSpotTimer - dt);
      if (localOpenedSpotTimer === 0) localOpenedSpotId = null;
    }
    openedSpotId = localOpenedSpotId;
    queuedAbility = null;
    queuedFire = false;

    if (queuedInteract) {
      queuedInteract = false;
      if (localHiddenSpotId) {
        const spot = HIDING_SPOTS.find((s) => s.id === localHiddenSpotId);
        localHiddenSpotId = null;
        hiddenYawOffset = 0;
        if (spot) {
          sState.x = spot.exitX;
          sState.y = spot.exitY;
          sState.z = spot.exitZ;
          sState.vy = 0;
          yaw = spot.yaw;
          localOpenedSpotId = spot.id;
          localOpenedSpotTimer = 0.85;
        }
        horrorAudio.playLockerSfx(false);
      } else {
        const spot = findNearestHidingSpot(sState.x, sState.y, sState.z, HIDE_INTERACT_RANGE);
        const door = findNearestDoor(sState.x, sState.y, sState.z, DOOR_INTERACT_RANGE);
        const spotDist = spot ? Math.hypot(sState.x - spot.x, sState.z - spot.z) : Infinity;
        const doorDist = door ? Math.hypot(sState.x - door.x, sState.z - door.z) : Infinity;
        if (door && doorDist < spotDist) {
          const open = !localOpenDoors.has(door.id);
          if (open) localOpenDoors.add(door.id); else localOpenDoors.delete(door.id);
          horrorAudio.playDoorSfx(open);
        } else if (spot) {
          localHiddenSpotId = spot.id;
          hiddenYawOffset = 0;
          sState.x = spot.insideX;
          sState.y = spot.insideY;
          sState.z = spot.insideZ;
          sState.vy = 0;
          yaw = spot.yaw;
          localOpenedSpotId = spot.id;
          localOpenedSpotTimer = 0.7;
          horrorAudio.playLockerSfx(true);
        }
      }
    }

    if (queuedReplica) {
      queuedReplica = false;
      spawnExploreReplica();
    }

    // Auto-expire 120s local Decoy Replica preview
    if (exploreReplica && soloClock * 1000 >= exploreReplica.expiresAt) {
      exploreReplica = null;
      syncExplorePanelUI();
      pushSoloNotice('Decoy Replica preview expired (120s).', 2.0);
    }

    // Move freely across all 5 floors (normal stair/wall collision, or free-fly Noclip!)
    // Move active character (Survivor or Ghost) freely across all 5 floors
    const actState = activeRole === 'ghost' ? gState : sState;
    if (!localHiddenSpotId) {
      const sSpd = sprint ? 7.6 : SURVIVOR_BASE_SPEED;
      const baseSpd = activeRole === 'ghost' ? GHOST_BASE_SPEED : SURVIVOR_BASE_SPEED;
      const moveSpd = sprint ? baseSpd * 1.45 : baseSpd;
      if (exploreNoclip) {
        sState.x = THREE.MathUtils.clamp(sState.x + moveX * sSpd * 1.4 * dt, -22, 22);
        sState.z = THREE.MathUtils.clamp(sState.z + moveZ * sSpd * 1.4 * dt, -18, 18);
        sState.y = THREE.MathUtils.clamp(sState.y + moveY * 6.5 * dt, -0.2, 19.2);
        sState.vy = 0;
        actState.x = THREE.MathUtils.clamp(actState.x + moveX * moveSpd * 1.25 * dt, -22, 22);
        actState.z = THREE.MathUtils.clamp(actState.z + moveZ * moveSpd * 1.25 * dt, -18, 18);
        actState.y = THREE.MathUtils.clamp(actState.y + moveY * 6.5 * dt, -0.2, 19.2);
        actState.vy = 0;
      } else {
        stepCharacterPhysics(sState, moveX, 0, moveZ, sSpd, SURVIVOR_RADIUS, dt, false, localOpenDoors);
        stepCharacterPhysics(
          actState,
          moveX,
          0,
          moveZ,
          moveSpd,
          activeRole === 'ghost' ? GHOST_RADIUS : SURVIVOR_RADIUS,
          dt,
          false,
          localOpenDoors
        );
      }
    }
    if (activeRole === 'survivor') soloSurvivorYaw = yaw;
    else soloGhostYaw = yaw;
    if (localHiddenSpotId) occupiedSpots.add(localHiddenSpotId);

    // Sync optional 120s Decoy Replica hologram clone preview
    // Sync BOTH live character rigs in Offline Explore so you can switch & inspect every model!
    if (appMode === 'MAP_EXPLORE') {
      ensureSoloRigs();
      const sRig = soloSurvivorRig!;
      const gRig = soloGhostRig!;
      sRig.group.position.set(sState.x, sState.y, sState.z);
      sRig.group.rotation.y = yawToModelRotationY(soloSurvivorYaw);
      sRig.group.scale.set(1, 1, 1);
      gRig.group.position.set(gState.x, gState.y, gState.z);
      gRig.group.rotation.y = yawToModelRotationY(soloGhostYaw);
      gRig.group.scale.set(1, 1, 1);

      const abPreviewOn = soloClock < exploreAbilityPreviewUntil;
      const gAttackOn = soloClock < exploreGhostSwingUntil;
      const sSpeed = activeRole === 'survivor' && !localHiddenSpotId ? moveLen * SURVIVOR_BASE_SPEED * (sprint ? 1.4 : 1) : 0;
      const gSpeed = activeRole === 'ghost' ? moveLen * GHOST_BASE_SPEED * (sprint ? 1.4 : 1) : 0;
      const showOwnRig = exploreCamMode !== '1p';

      sRig.group.visible = !localHiddenSpotId && (activeRole !== 'survivor' || showOwnRig);
      gRig.group.visible = activeRole !== 'ghost' || showOwnRig;

      sRig.updateAnimation(sSpeed, timeSec, {
        targetPos: soloSurvivorRigKind === 'tracker' ? gRig.group.position : null,
        healActive: soloSurvivorRigKind === 'medic' && abPreviewOn,
        radarActive: soloSurvivorRigKind === 'tracker' && abPreviewOn,
        invisibleActive: soloSurvivorRigKind === 'veil' && abPreviewOn,
        freezeActive: soloSurvivorRigKind === 'warden' && abPreviewOn,
        isLocal: activeRole === 'survivor' && exploreCamMode === '1p',
      });
      gRig.updateAnimation(gSpeed, timeSec, {
        attacking: gAttackOn,
        isLocal: activeRole === 'ghost' && exploreCamMode === '1p',
        viewerDist: exploreCamMode === 'front' ? 3.2 : 5.0,
      });
      updateHealedAuraFor('solo_medic', soloSurvivorRigKind === 'medic' && abPreviewOn && sRig.group.visible, sState.x, sState.y, sState.z, timeSec);
      syncReplicaRigs(exploreReplica ? [exploreReplica] : [], 'IN_MATCH', soloClock, timeSec);
    } else {
      clearReplicaRigs();
      clearSoloRigs();
    }

    ghostWorldPos = null;
    ghostWorldPos = soloGhostRig ? soloGhostRig.group.position : null;
    ghostAntiGravNow = false;
    viewerHasKey = false;
    isFrozen = false;
    isHypnotized = false;
    isInvisible = false;
    isWallPhasing = false;

    viewerX = sState.x;
    viewerY = sState.y;
    viewerZ = sState.z;
    viewerX = actState.x;
    viewerY = actState.y;
    viewerZ = actState.z;
    viewerYaw = yaw;
    viewerPitch = pitch;
    viewerMoving = moveLen > 0.05;
    flashlightEnabled = !localHiddenSpotId && localFlashlightToggle;
    flashlightEnabled = appMode === 'MAP_EXPLORE' && activeRole === 'survivor' && exploreCamMode === '1p' && !localHiddenSpotId && localFlashlightToggle;
    distToGhost = 999;

    // Never show combat HP bar, Ghost radar, match end banners, or death overlays in Offline Explore
    hpWrap.style.display = 'none';
    radarCanvas.style.display = 'none';
    matchBanner.style.display = 'none';
    deathBanner.style.display = 'none';

    viewerPosVec.set(viewerX, viewerY, viewerZ);
    arena.updateGameObjects(timeSec, soloClock, viewerPosVec, false, [], [], [], []);
    syncExplorePanelUI();
  }

  // Step blood-spatter burst particles
  updateBloodBursts(dt);

  // Update arena doors, lights, cobwebs, wisps, hiding spots
  const activeOpenDoors = online ? remoteOpenDoors : localOpenDoors;
  viewerPosVec.set(viewerX, viewerY, viewerZ);
  arena.update(dt, timeSec, viewerPosVec, ghostWorldPos, ghostAntiGravNow, openedSpotId, occupiedSpots, activeOpenDoors, role === 'ghost');

  // Ghost weapon viewmodel + reticle (strictly first-person, parented to camera)
  const showGhostWeapon = role === 'ghost' && (!online || me?.status !== 'DEAD');
  const showGhostWeapon = role === 'ghost' && (!online || me?.status !== 'DEAD') && (online || exploreCamMode === '1p');
  weaponGroup.visible = showGhostWeapon;
  reticle.style.display = showGhostWeapon && document.pointerLockElement === renderer.domElement ? 'block' : 'none';
  hitMarkerTimer = Math.max(0, hitMarkerTimer - dt);
  hitMarker.style.opacity = hitMarkerTimer > 0 ? `${Math.min(1, hitMarkerTimer * 8)}` : '0';
  if (showGhostWeapon) {
    if (online && me && me.knifeSwingUntil > serverTime) {
      weaponSwingTimer = Math.max(weaponSwingTimer, me.knifeSwingUntil - serverTime);
    }
    if (online && me && me.teleportPendingUntil > serverTime) {
      weaponCastPulseTimer = Math.max(weaponCastPulseTimer, me.teleportPendingUntil - serverTime + 0.15);
    }
    if (weaponSwingTimer > 0) weaponSwingTimer = Math.max(0, weaponSwingTimer - dt);
    if (weaponCastPulseTimer > 0) weaponCastPulseTimer = Math.max(0, weaponCastPulseTimer - dt);

    const swing = Math.sin(Math.min(1, weaponSwingTimer / 0.28) * Math.PI);
    const castActive = weaponCastPulseTimer > 0;
    const castPulse = castActive ? Math.sin(timeSec * 24.0) * 0.5 + 0.5 : 0;
    const sprintTilt = viewerMoving && sprint ? 0.12 : viewerMoving ? 0.05 : 0;
    const idleX = viewerMoving ? Math.cos(walkBobPhase * 0.5) * 0.012 : Math.sin(timeSec * 1.4) * 0.006;
    const idleY = viewerMoving ? Math.abs(Math.sin(walkBobPhase)) * 0.016 : Math.sin(timeSec * 2.1) * 0.01;
    const tremor = castActive ? Math.sin(timeSec * 52.0) * 0.007 : 0;

    // Raise forward during Hypnotize / Teleport; heavy downward/diagonal slash on Relic Cross Strike
    const raiseZ = castActive ? -0.10 : 0;
    const raiseY = castActive ? 0.09 : 0;
    weaponGroup.position.set(
      0.36 + idleX + tremor - swing * 0.18,
      -0.22 + idleY + raiseY - swing * 0.11,
      -0.58 + raiseZ - swing * 0.15
    );
    weaponGroup.rotation.set(
      (castActive ? 0.28 : 0) + sprintTilt * 0.45 + swing * 0.92,
      -swing * 0.34,
      sprintTilt + swing * 0.72 + (castActive ? Math.sin(timeSec * 28.0) * 0.04 : 0)
    );

    if (isFrozen) {
      fpRelicCross.setPulse(0.95, 0x38bdf8);
    } else if (castActive) {
      fpRelicCross.setPulse(0.85 + castPulse * 0.45, 0xc084fc);
    } else if (swing > 0.04) {
      fpRelicCross.setPulse(0.7 + swing * 0.55, 0xe11d48);
    } else {
      fpRelicCross.setPulse(0.28 + Math.sin(timeSec * 2.2) * 0.08, 0xdce8ff);
    }

    slashArc.visible = swing > 0.02;
    slashArcMat.opacity = 0.22 + swing * 0.58;
  } else {
    slashArc.visible = false;
  }

  // True Human First-Person Eye Camera (camera.rotation.order = 'YXZ', zero lookAt/chase overrides!)
  const activeSpot = getCurrentHiddenSpot();
  updateHideOverlay(activeSpot);
  const floatingNow = role === 'ghost' && ghostAntiGravNow;
  const vFwdX = -Math.sin(viewerYaw);
  const vFwdZ = -Math.cos(viewerYaw);
  const targetStairPitch =
    !activeSpot && !floatingNow
      ? getStairSlopePitch(viewerX, viewerY, viewerZ, vFwdX, vFwdZ)
      : 0;
  smoothedStairPitch = THREE.MathUtils.lerp(smoothedStairPitch, targetStairPitch, Math.min(1, dt * 7.5));
  const effectivePitch = THREE.MathUtils.clamp(viewerPitch + smoothedStairPitch, -1.25, 1.25);

  const inLobbyBackdrop = appMode === 'LOBBY' || (Boolean(latestRoom) && latestRoom?.phase === 'LOBBY');
  lobbyDust.visible = inLobbyBackdrop;
  lobbySconce.visible = inLobbyBackdrop;
  if (inLobbyBackdrop) {
    // Slow atmospheric camera orbit through the dim Floor 0 foyer & grand staircase
    const orbitX = Math.sin(timeSec * 0.16) * 2.4;
    const orbitY = 1.95 + Math.sin(timeSec * 0.27) * 0.12;
    const orbitZ = 11.4 - Math.cos(timeSec * 0.12) * 1.9;
    if (currentFov !== 68) { currentFov = 68; camera.fov = 68; camera.updateProjectionMatrix(); }
    camera.position.set(orbitX, orbitY, orbitZ);
    camera.lookAt(Math.sin(timeSec * 0.08) * 1.2, 2.15, -1.6);
    floorLightingRig.quality = gfxTier;
    updateFloorLightingTransition(floorLightingRig, floorTransitionState, 0.5, dt);
    lobbySconce.intensity = 14 + Math.sin(timeSec * 9.3) * 1.8 + Math.sin(timeSec * 23.1) * 0.9;
    flashlight.intensity = 0;
    flashlight.castShadow = false;
    playerGlow.intensity = 0;
    const posAttr = lobbyDustGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < lobbyDustCount; i++) {
      const idx = i * 3;
      posAttr.array[idx] = lobbyDustBase[idx] + Math.sin(timeSec * 0.35 + i) * 0.28;
      posAttr.array[idx + 1] = lobbyDustBase[idx + 1] + Math.sin(timeSec * 0.22 + i * 1.7) * 0.22;
      posAttr.array[idx + 2] = lobbyDustBase[idx + 2] + Math.cos(timeSec * 0.29 + i * 0.9) * 0.25;
    }
    posAttr.needsUpdate = true;
  } else if (activeSpot) {
    const viewYaw = activeSpot.yaw + hiddenYawOffset;
    if (currentFov !== 58) { currentFov = 58; camera.fov = 58; camera.updateProjectionMatrix(); }
    camera.position.set(
      activeSpot.insideX,
      activeSpot.insideY + (activeSpot.type === 'under_bed' ? 0.56 : 1.54),
      activeSpot.insideZ
    );
    camera.rotation.set(THREE.MathUtils.clamp(viewerPitch, -0.28, 0.28), viewYaw, 0, 'YXZ');
    floorLightingRig.quality = gfxTier;
    updateFloorLightingTransition(floorLightingRig, floorTransitionState, camera.position.y, dt);
    flashlight.intensity = 18;
    flashlight.distance = 14;
    flashlight.castShadow = false;
    playerGlow.intensity = 1.6;
  } else if (online && me?.status === 'DEAD' && deathAnchor) {
    // Grounded death-spot spectate view hovering just above victim's fallen body (mouse-look free!)
    if (currentFov !== 75) { currentFov = 75; camera.fov = 75; camera.updateProjectionMatrix(); }
    const backX = Math.sin(deathAnchor.yaw) * 0.45;
    const backZ = Math.cos(deathAnchor.yaw) * 0.45;
    camera.position.set(deathAnchor.x + backX, deathAnchor.floorY + 1.15, deathAnchor.z + backZ);
    camera.rotation.set(THREE.MathUtils.clamp(viewerPitch, -1.25, 1.25), viewerYaw, 0, 'YXZ');
    floorLightingRig.quality = gfxTier;
    updateFloorLightingTransition(floorLightingRig, floorTransitionState, camera.position.y, dt);
    flashlight.intensity = 0;
    flashlight.castShadow = false;
    ambient.color.setHex(0x3a2428);
    ambient.intensity = 0.48;
    playerGlow.color.setHex(0xef9a9a);
    playerGlow.position.set(deathAnchor.x, deathAnchor.floorY + 1.4, deathAnchor.z);
    playerGlow.intensity = 6.5;
    playerGlow.distance = 8;
    playerGlow.decay = 1.5;
  } else if (appMode === 'MAP_EXPLORE' && exploreCamMode !== '1p') {
    // Showcase / Third-Person Inspect Camera so you can clearly view every character & Relic Cross!
    if (currentFov !== 64) { currentFov = 64; camera.fov = 64; camera.updateProjectionMatrix(); }
    const focusY = viewerY + (role === 'ghost' ? 1.18 : 1.02);
    if (exploreCamMode === 'front') {
      exploreOrbitAngle += dt * 0.28;
      const orbitYaw = viewerYaw + Math.sin(exploreOrbitAngle) * 0.34;
      const camDist = 2.65;
      const cx = viewerX - Math.sin(orbitYaw) * camDist;
      const cz = viewerZ - Math.cos(orbitYaw) * camDist;
      camera.position.set(cx, viewerY + 1.42, cz);
      camera.lookAt(viewerX, focusY, viewerZ);
      playerGlow.color.setHex(0xfff1dc);
      playerGlow.position.set(cx, viewerY + 2.05, cz);
      playerGlow.intensity = 22;
      playerGlow.distance = 12;
      playerGlow.decay = 1.2;
    } else {
      const camDist = 2.9;
      const cx = viewerX + Math.sin(viewerYaw) * camDist;
      const cz = viewerZ + Math.cos(viewerYaw) * camDist;
      camera.position.set(cx, viewerY + 1.95 + Math.sin(-viewerPitch) * 0.5, cz);
      camera.lookAt(viewerX, focusY + 0.15, viewerZ);
      playerGlow.color.setHex(0xfff1dc);
      playerGlow.position.set(viewerX + Math.sin(viewerYaw) * 1.4, viewerY + 2.2, viewerZ + Math.cos(viewerYaw) * 1.4);
      playerGlow.intensity = 18;
      playerGlow.distance = 14;
      playerGlow.decay = 1.25;
    }
    floorLightingRig.quality = gfxTier;
    updateFloorLightingTransition(floorLightingRig, floorTransitionState, camera.position.y, dt);
    ambient.color.setHex(0xd8e0ea);
    ambient.intensity = 0.72;
    hemi.intensity = Math.max(hemi.intensity, 1.05);
    ghostFog.density = Math.min(ghostFog.density, 0.022);
    flashlight.intensity = 0;
    flashlight.castShadow = false;
  } else {
    const eyeH = role === 'survivor' ? SURVIVOR_EYE_HEIGHT : GHOST_EYE_HEIGHT;
    if (viewerMoving && !floatingNow) {
      walkBobPhase += dt * (sprint ? 12.5 : 8.8);
    }
    const bob = floatingNow
      ? Math.sin(timeSec * 3.0) * 0.03
      : viewerMoving
        ? Math.sin(walkBobPhase) * 0.04
        : 0;
    const targetFov = floatingNow ? 80 : 75;
    if (currentFov !== targetFov) { currentFov = targetFov; camera.fov = targetFov; camera.updateProjectionMatrix(); }

    camera.position.set(viewerX, viewerY + eyeH + bob, viewerZ);
    camera.rotation.set(effectivePitch, viewerYaw, 0, 'YXZ');

    // Sync 5-floor atmospheric preset transitions from active camera Y (including Anti-Gravity hover)
    floorLightingRig.quality = gfxTier;
    const activePreset = updateFloorLightingTransition(floorLightingRig, floorTransitionState, camera.position.y, dt);

    if (role === 'survivor') {
      const mobileLight = isCoarsePointer();
      const proxCold = distToGhost < 14 ? Math.min(1, (14 - distToGhost) / 8) : 0;
      ambient.color.setHex(activePreset.hemiSky);
      if (proxCold > 0.02) ambient.color.lerp(tmpColdAmbient, proxCold * 0.45);
      ambient.intensity = mobileLight ? 0.42 : 0.30;

      // Subtle camera micro-tremor when Ghost is dangerously close (< 6m)
      if (distToGhost < 6 && !isFrozen) {
        const shake = ((6 - distToGhost) / 6) * 0.016;
        camera.position.x += Math.sin(timeSec * 37.0) * shake;
        camera.position.y += Math.cos(timeSec * 43.0) * shake * 0.7;
      }

      // Colder steel-blue fog shift as Ghost closes in
      if (proxCold > 0.02) {
        ghostFog.color.lerp(tmpColdFog, proxCold * 0.42);
      }

      // Physically scaled torch beam so corridors, stairs, keys, lockers & blood pools are crystal clear
      flashlight.color.setHex(0xfff1d8);
      flashlight.distance = mobileLight ? 42 : 38;
      flashlight.angle = 0.62;
      flashlight.penumbra = 0.58;
      flashlight.decay = 1.35;
      const baseBeam = mobileLight ? 210 : 180;
      flashlight.intensity = flashlightEnabled ? baseBeam + Math.sin(now * 0.031) * 10 : 0;
      flashlight.castShadow = flashlightEnabled && gfxTier !== 'low';
      playerGlow.color.setHex(0xfff1d8);
      playerGlow.position.set(viewerX, viewerY + 1.48, viewerZ);
      playerGlow.intensity = flashlightEnabled ? (mobileLight ? 6.2 : 4.8) : (mobileLight ? 1.55 : 0.95);
      playerGlow.distance = mobileLight ? 8.5 : 7.0;
      playerGlow.decay = 1.6;
    } else {
      // Crisp eerie hunter night-vision for Ghost (keeps floor transition tint while staying clearly readable!)
      ambient.color.setHex(0x7c8a96);
      ambient.intensity = isWallPhasing ? 1.55 : 1.2;
      hemi.intensity = Math.max(hemi.intensity, 1.25);
      ghostFog.density = Math.min(ghostFog.density, 0.02);
      renderer.toneMappingExposure = Math.max(renderer.toneMappingExposure, 1.26 + getQualityExposureOffset(gfxTier));

      flashlight.intensity = 0;
      flashlight.castShadow = false;
      playerGlow.color.setHex(isFrozen ? 0x7dd3fc : isWallPhasing ? 0xd8b4fe : ghostAntiGravNow ? 0xc084fc : 0xe8d8e0);
      playerGlow.position.set(viewerX, viewerY + 1.8, viewerZ);
      playerGlow.intensity = 22;
      playerGlow.distance = 28;
      playerGlow.decay = 1.0;
    }
  }

  // Audio hum + ghost-proximity stinger + background music ducking + Status Vignettes
  const humStrength = ghostAntiGravNow && (role === 'ghost' || distToGhost < 14) ? Math.max(0.18, 1 - distToGhost / 14) : 0;
  horrorAudio.setAntiGravHum(humStrength, timeSec);
  const isActiveSurvivorInView =
    online && role === 'survivor' && me?.status !== 'DEAD' && me?.status !== 'ESCAPED';
  horrorAudio.updateGhostProximity(distToGhost, isActiveSurvivorInView, timeSec);
  const ghostCloseDuck = isActiveSurvivorInView && distToGhost < 14 ? 0.16 : 0.28;
  const targetBgVol = !online && !soloMode ? 0.34 : humStrength > 0.15 ? 0.16 : ghostCloseDuck;
  horrorAudio.setBgVolume(targetBgVol);

  let nextVig = '0';
  if (isFrozen) nextVig = 'ice';
  else if (isHypnotized) nextVig = 'hypno';
  else if (isWallPhasing) nextVig = 'phase';
  else if (isInvisible) nextVig = 'veil';
  else if (role === 'ghost' && ghostAntiGravNow) nextVig = 'ag';
  else if (humStrength > 0.15) nextVig = 'ag_near';
  else if (isActiveSurvivorInView && distToGhost < 14) nextVig = 'terror';

  if (nextVig !== lastVignetteCss) {
    lastVignetteCss = nextVig;
    if (nextVig === '0') { statusVignette.style.opacity = '0'; }
    else if (nextVig === 'terror') {
      statusVignette.style.background = 'radial-gradient(circle,transparent 48%,rgba(127,29,29,0.28) 84%,rgba(69,10,10,0.62) 100%)';
    }
    else if (nextVig === 'ice') {
      statusVignette.style.opacity = '0.85';
      statusVignette.style.background = 'radial-gradient(circle,transparent 35%,rgba(56,189,248,0.48) 80%,rgba(2,132,199,0.75) 100%)';
    } else if (nextVig === 'hypno') {
      statusVignette.style.opacity = '0.88';
      statusVignette.style.background = 'radial-gradient(circle,rgba(147,51,234,0.18) 28%,rgba(126,34,206,0.58) 72%,rgba(88,28,135,0.88) 100%)';
    } else if (nextVig === 'phase') {
      statusVignette.style.opacity = '0.35';
      statusVignette.style.background = 'radial-gradient(circle,transparent 55%,rgba(168,85,247,0.34) 88%,rgba(107,33,168,0.52) 100%)';
    } else if (nextVig === 'veil') {
      statusVignette.style.opacity = '0.6';
      statusVignette.style.background = 'radial-gradient(circle,transparent 45%,rgba(94,234,212,0.28) 88%,rgba(15,118,110,0.48) 100%)';
    } else {
      statusVignette.style.opacity = nextVig === 'ag' ? '0.38' : '0.42';
      statusVignette.style.background = 'radial-gradient(circle,transparent 52%,rgba(126,34,206,0.3) 84%,rgba(153,27,27,0.46) 100%)';
    }
  }
  if (nextVig === 'terror') {
    const closeness = Math.max(0, Math.min(1, (14 - distToGhost) / 10));
    const beatRate = 1.05 + closeness * 1.15;
    const phase = (timeSec * beatRate) % 1.0;
    const lub = Math.exp(-Math.pow((phase - 0.14) / 0.06, 2));
    const dub = Math.exp(-Math.pow((phase - 0.30) / 0.055, 2)) * 0.72;
    const op = (0.14 + closeness * 0.34) + (lub + dub) * (0.16 + closeness * 0.28);
    statusVignette.style.opacity = Math.min(0.86, op).toFixed(3);
  }

  // Server / Solo Notice Banner (private per-player ability notices never leak to other players!)
  const healedMeOnline = Boolean(online && me && latestRoom && latestRoom.healPulseUntil > serverTime && latestRoom.lastHealedIds.includes(me.id));
  const myPrivateNotice = online && me?.privateNotice && serverTime < me.privateNoticeUntil ? me.privateNotice : '';
  const nextNotice = healedMeOnline
    ? 'HEALED +35 HP! (Medic Aura)'
    : online
      ? (myPrivateNotice || (latestRoom?.notice ?? ''))
      : (soloClock < soloNoticeUntil ? soloNotice : '');
  if (nextNotice !== lastNoticeText) {
    lastNoticeText = nextNotice;
    if (nextNotice) {
      noticeBanner.style.display = 'block';
      noticeBanner.textContent = nextNotice;
      noticeBanner.style.borderColor = healedMeOnline ? '#34d399' : appMode === 'MAP_EXPLORE' ? '#2dd4bf' : '#f59e0b';
      noticeBanner.style.color = healedMeOnline ? '#a7f3d0' : appMode === 'MAP_EXPLORE' ? '#ccfbf1' : '#fde68a';
    } else {
      noticeBanner.style.display = 'none';
    }
  }

  // Interactive [F] Prompt
  let nextPromptText = '';
  if (activeSpot) {
    nextPromptText = `HIDDEN (${activeSpot.label}) — [F] Exit`;
  } else if (online && role === 'survivor') {
    const nearKey = latestRoom?.keys.find((k) => !k.pickedUpBy && Math.abs(viewerY - k.y) < 1.8 && Math.hypot(viewerX - k.x, viewerZ - k.z) <= KEY_INTERACT_RANGE);
    const nearEsc = latestRoom?.escapeDoors.find((d) => Math.abs(viewerY - d.y) < 1.8 && Math.hypot(viewerX - d.x, viewerZ - d.z) <= ESCAPE_INTERACT_RANGE);
    if (nearKey) nextPromptText = `[F] Pick up ${nearKey.label}`;
    else if (nearEsc) nextPromptText = nearEsc.unlocked ? `[F] ESCAPE (${nearEsc.label})!` : viewerHasKey ? `[F] Unlock ${nearEsc.label}` : `Locked Escape Door — Find a Key`;
  }
  if (!nextPromptText && !activeSpot) {
    const nearSpot = findNearestHidingSpot(viewerX, viewerY, viewerZ, role === 'ghost' ? INSPECT_INTERACT_RANGE : HIDE_INTERACT_RANGE, role === 'survivor' ? occupiedSpots : undefined);
    const nearDoor = findNearestDoor(viewerX, viewerY, viewerZ, DOOR_INTERACT_RANGE);
    const spotDist = nearSpot ? Math.hypot(viewerX - nearSpot.x, viewerZ - nearSpot.z) : Infinity;
    const doorDist = nearDoor ? Math.hypot(viewerX - nearDoor.x, viewerZ - nearDoor.z) : Infinity;
    if (nearDoor && doorDist < spotDist) nextPromptText = activeOpenDoors.has(nearDoor.id) ? '[F] Close Door' : '[F] Open Door';
    else if (nearSpot) nextPromptText = role === 'ghost' ? `[F] Inspect ${nearSpot.label}` : `[F] Hide in ${nearSpot.label}`;
  }
  if (nextPromptText !== lastPromptText) {
    lastPromptText = nextPromptText;
    interactPrompt.style.display = nextPromptText ? 'block' : 'none';
    interactPrompt.textContent = nextPromptText;
  }

  // Top-left HUD (desktop full info + live ping / mobile compact F0–F4 + ping pill!)
  const floorNum = getFloorFromY(viewerY);
  const pingTag = online && network.pingMs !== null ? `${network.pingMs}ms` : '';
  const compactFloor = pingTag ? `F${floorNum} • ${pingTag}` : `F${floorNum}`;
  if (floorBadge.textContent !== compactFloor) floorBadge.textContent = compactFloor;
  const classTag = online && me?.role === 'survivor' && me.survivorClass ? ` [${getSurvivorClassLabel(me.survivorClass)}]` : '';
  const stateTag = isFrozen ? ' [FROZEN]' : isHypnotized ? ' [HYPNOTIZED]' : isInvisible ? ' [INVISIBLE]' : isWallPhasing ? ' [WALL PHASE]' : activeSpot ? ' [HIDDEN]' : '';
  const hudPing = pingTag ? ` • ${pingTag}` : '';
  const nextHudText = online
    ? `ONLINE 4v1${hudPing} • ${FLOOR_NAMES[floorNum]} (y=${viewerY.toFixed(1)}m)\nRole: ${role.toUpperCase()}${classTag}${stateTag}`
    : `MAP EXPLORE (OFFLINE) • ${FLOOR_NAMES[floorNum]} (y=${viewerY.toFixed(1)}m)\nMode: Free Roam${exploreNoclip ? ' [NOCLIP]' : ''}${activeSpot ? ' [HIDDEN]' : ''}`;
    : `OFFLINE SHOWCASE • ${FLOOR_NAMES[floorNum]} (y=${viewerY.toFixed(1)}m)\nChar: ${role === 'ghost' ? 'THE PALE NUN (Relic Cross)' : SURVIVOR_LABELS[soloSurvivorRigKind]} • View: ${exploreCamMode.toUpperCase()}${exploreNoclip ? ' [NOCLIP]' : ''}`;
  if (nextHudText !== lastHudText) {
    lastHudText = nextHudText;
    hud.textContent = nextHudText;
  }

  // Ability Hotbar with live Cooldowns & Uses Left
  let nextAbilityHtml = '';
  const card = (label: string, cd: number, uses: number, active: boolean, accent: string) => {
    const usesStr = uses >= 0 ? ` <span style="color:#94a3b8">(${uses} left)</span>` : '';
    const state = active ? `<b style="color:${accent}">ACTIVE</b>` : cd <= 0 ? `<b style="color:${accent}">READY</b>` : `${cd.toFixed(0)}s`;
    return `<div style="padding:6px 10px;border-radius:6px;background:rgba(6,12,12,.86);border:1px solid ${active || cd <= 0 ? accent : '#334155'}">${label} ${state}${usesStr}</div>`;
  };

  if (appMode === 'MAP_EXPLORE') {
    const repLeft = exploreReplica ? Math.max(0, exploreReplica.expiresAt / 1000 - soloClock) : 0;
    nextAbilityHtml =
      `<div class="er-ability-card" style="border-color:#a78bfa">` +
        `<b style="color:#ddd6fe">Tab — ${role === 'ghost' ? 'Switch to Survivor' : 'Switch to The Pale Nun'}</b>` +
        `<span>M: Swap Survivor (${getSurvivorClassLabel(soloSurvivorRigKind)})</span>` +
      `</div>` +
      `<div class="er-ability-card" style="border-color:#38bdf8">` +
        `<b style="color:#7dd3fc">V — Camera (${exploreCamMode.toUpperCase()})</b>` +
        `<span>1P / 3P / FRONT inspect view</span>` +
      `</div>` +
      `<div class="er-ability-card" style="border-color:#2dd4bf">` +
        `<b style="color:#5eead4">F — Door / Hiding Spot</b>` +
        `<span>Open doors or test lockers</span>` +
        `<b style="color:#5eead4">${role === 'ghost' ? 'LMB — Swing Relic Cross' : 'E — Preview Class VFX'}</b>` +
        `<span>F: Door / Locker</span>` +
      `</div>` +
      `<button type="button" data-action="torch" class="er-ability-torch${localFlashlightToggle ? ' on' : ''}">` +
        `[T] TORCH: <b>${localFlashlightToggle ? 'ON' : 'OFF'}</b>` +
      `</button>` +
      `<div class="er-ability-card" style="border-color:${repLeft > 0 ? '#8ffcff' : '#334155'}">` +
        `<b style="color:#8ffcff">3 / R — Clone Preview (${getSurvivorClassLabel(soloSurvivorRigKind)})</b>` +
        `<span>${repLeft > 0 ? `ACTIVE ${Math.floor(repLeft / 60)}:${Math.floor(repLeft % 60).toString().padStart(2, '0')}` : 'Press R or panel • M: swap rig'}</span>` +
        `<b style="color:#8ffcff">3 / R — Clone Preview</b>` +
        `<span>${repLeft > 0 ? `ACTIVE ${Math.floor(repLeft / 60)}:${Math.floor(repLeft % 60).toString().padStart(2, '0')}` : '120s hologram clone'}</span>` +
      `</div>`;
  } else if (role === 'survivor') {
    const sClass = online && me?.survivorClass ? me.survivorClass : soloSurvivorRigKind;
    const cd0 = online && me ? me.cooldowns[0] : 0;
    const u0 = online && me ? me.usesLeft[0] : -1;
    const clsName = sClass === 'tracker' ? 'RADAR' : sClass === 'medic' ? 'HEAL' : sClass === 'veil' ? 'VEIL' : 'FREEZE';
    const isActive = isInvisible || (sClass === 'medic' && Boolean(online && latestRoom && latestRoom.healPulseUntil > serverTime));
    const elig = online && me?.abilityEligibility ? me.abilityEligibility : null;
    if (sClass === 'tracker') {
      nextAbilityHtml =
        `<div title="Always tracking Ghost on squad map" style="padding:6px 10px;border-radius:6px;background:rgba(6,12,12,.86);border:1px solid #2dd4bf">[PASSIVE] ${clsName} <b style="color:#2dd4bf">ALWAYS ON</b></div>` +
        `<div style="padding:6px 10px;border-radius:6px;background:rgba(6,12,12,.86);border:1px solid #334155">[F] INTERACT</div>`;
    } else if (elig && !elig.eligible && !isActive) {
      nextAbilityHtml =
        `<div title="${elig.message}" style="padding:6px 10px;border-radius:6px;background:rgba(15,10,12,.88);border:1px solid #7f1d1d;color:#cbd5e1;opacity:0.86">[E] ${clsName} <b style="color:#fca5a5">LOCKED</b> <span style="color:#94a3b8">(${elig.message})</span></div>` +
        `<div style="padding:6px 10px;border-radius:6px;background:rgba(6,12,12,.86);border:1px solid #334155">[F] INTERACT</div>`;
    } else {
      nextAbilityHtml =
        card(`[E] ${clsName}`, cd0, u0, isActive, '#2dd4bf') +
        `<div style="padding:6px 10px;border-radius:6px;background:rgba(6,12,12,.86);border:1px solid #334155">[F] INTERACT</div>`;
    }
    const replica = online && me ? latestRoom?.replicas.find((candidate) => candidate.ownerId === me.id) : undefined;
    const replicaSeconds = replica ? Math.max(0, replica.expiresAt / 1000 - serverTime) : 0;
    const replicaCd = online && me ? me.replicaCooldown : 0;
    const replicaState = replicaSeconds > 0
      ? `<b style="color:#8ffcff">ACTIVE ${Math.ceil(replicaSeconds / 60).toString().padStart(2, '0')}:${Math.ceil(replicaSeconds % 60).toString().padStart(2, '0')}</b>`
      : replicaCd > 0
        ? `<b style="color:#f59e0b">RECHARGE ${Math.ceil(replicaCd)}s</b>`
        : '<b style="color:#8ffcff">READY</b>';
    nextAbilityHtml +=
      `<button type="button" data-action="torch" class="er-ability-torch${localFlashlightToggle ? ' on' : ''}">` +
        `[T] TORCH: <b>${localFlashlightToggle ? 'ON' : 'OFF'}</b>` +
      `</button>` +
      `<div class="er-ability-card" style="border-color:${replicaSeconds > 0 ? '#8ffcff' : '#334155'}">` +
        `<b style="color:#8ffcff">3 / R — Decoy Replica</b>` +
        `<span>${replicaSeconds > 0 ? 'Active for ' + Math.ceil(replicaSeconds) + 's' : '1 active replica • 35s cooldown'} • ${replicaState}</span>` +
        `<small>Spawn a still hologram copy here for 2 minutes to confuse the Ghost.</small>` +
      `</div>`;
  } else {
    const sync = online ? network.getGhostAbilitySync() : null;
    const maxCharges = sync?.maxChargesPerMatch ?? 2;
    const tpCharges = sync?.teleportChargesLeft ?? (online && me ? me.teleportChargesLeft : 2);
    const hypCharges = sync?.hypnotizeChargesLeft ?? (online && me ? me.hypnotizeChargesLeft : 2);
    const ghostLimitedCard = (key: string, name: string, instruction: string, uses: number, accent: string) => {
      const exhausted = uses <= 0;
      const statusText = exhausted ? `0/${maxCharges} (MATCH USED)` : `${uses}/${maxCharges} left`;
      return (
        `<div class="er-ability-card" style="border-color:${exhausted ? '#334155' : accent};opacity:${exhausted ? '0.68' : '1'}">` +
          `<b style="color:${exhausted ? '#94a3b8' : accent}">${key} — ${name}</b>` +
          `<span>${statusText}</span>` +
          `<small>${instruction}</small>` +
        `</div>`
      );
    };
    const wCd = online && me ? me.weaponCooldown : 0;
    nextAbilityHtml =
      `<div class="er-ability-card" style="border-color:${wCd > 0 ? '#334155' : '#fb7185'}">` +
        `<b style="color:#fb7185">LMB — Relic Cross Strike</b>` +
        `<span>Charges: ∞ • ${wCd > 0 ? `cooldown ${wCd.toFixed(1)}s` : 'ready'}</span>` +
        `<small>Strike a Survivor up close with the Relic Cross (25 HP / hit, 4 hits to kill).</small>` +
      `</div>` +
      ghostLimitedCard('1', 'Survivor Teleport', 'Teleport 2m from the nearest living Survivor (max 2 per match).', tpCharges, '#a855f7') +
      ghostLimitedCard('2', 'Hypnotize Survivor', 'Aim at a visible living Survivor to hypnotize them (max 2 per match).', hypCharges, '#e879f9') +
      `<div class="er-ability-card"><b>WASD / Left Stick — Move (1.5x Speed)</b><span>Charges: ∞</span><small>Move the Ghost at Predatory Speed.</small></div>` +
      `<div class="er-ability-card"><b>F — Inspect / Open Locker</b><span>Charges: ∞</span><small>Inspect or open a nearby locker/hiding spot.</small></div>`;
  }
  if (nextAbilityHtml !== lastAbilityHtml) {
    lastAbilityHtml = nextAbilityHtml;
    abilityBar.innerHTML = nextAbilityHtml;
  }

  // Toggle Touch HUD & immersive mobile fullscreen mode cleanly (hides extra tab/HUD info on mobile!)
  const inPlayView = (online && me?.status !== 'DEAD') || soloMode;
  const mobilePlay = isCoarsePointer() && inPlayView;
  torchQuickBtn.style.display =
    inPlayView && role === 'survivor' && (!online || me?.status === 'ALIVE' || me?.status === 'HIDDEN')
      ? 'inline-flex'
      : 'none';
  if (document.body.classList.contains('er-mobile-play') !== mobilePlay) {
    document.body.classList.toggle('er-mobile-play', mobilePlay);
    if (!mobilePlay) settingsDrawer.classList.remove('open');
  }
  const showTouchHud = touchControlsEnabled && inPlayView;
  touchLayer.style.display = showTouchHud ? 'block' : 'none';
  abilityBar.style.display = showTouchHud || mobilePlay ? 'none' : inPlayView ? 'flex' : 'none';
  if (showTouchHud) {
    let nextTouchHtml = '';
    if (appMode === 'MAP_EXPLORE') {
      const repLeft = exploreReplica ? Math.max(0, exploreReplica.expiresAt / 1000 - soloClock) : 0;
      const repSub = repLeft > 0
        ? `${Math.floor(repLeft / 60)}:${Math.floor(repLeft % 60).toString().padStart(2, '0')}`
        : '120s';
      nextTouchHtml =
        (exploreNoclip
          ? `<div class="er-touch-row">` +
              `<button type="button" class="er-tbtn" data-action="rise" aria-label="Fly Up">UP<small>FLY</small></button>` +
              `<button type="button" class="er-tbtn" data-action="descend" aria-label="Fly Down">DOWN<small>FLY</small></button>` +
            `</div>`
          : '') +
        `<div class="er-touch-row">` +
          `<button type="button" class="er-tbtn amber${localFlashlightToggle ? ' active' : ''}" data-action="light" aria-label="Toggle Flashlight">LIGHT<small>${localFlashlightToggle ? 'ON' : 'OFF'}</small></button>` +
          `<button type="button" class="er-tbtn ghost-ab" data-action="explore_swap" aria-label="Switch Character">CHAR<small>${role === 'ghost' ? 'NUN' : getSurvivorClassLabel(soloSurvivorRigKind).slice(0, 4)}</small></button>` +
          `<button type="button" class="er-tbtn" data-action="explore_cam" aria-label="Switch Camera View">CAM<small>${exploreCamMode.toUpperCase()}</small></button>` +
          `<button type="button" class="er-tbtn${exploreNoclip ? ' active' : ''}" data-action="noclip" aria-label="Toggle Noclip">FLY<small>${exploreNoclip ? 'ON' : 'OFF'}</small></button>` +
        `</div>` +
        `<div class="er-touch-row">` +
          `<button type="button" class="er-tbtn amber${localFlashlightToggle ? ' active' : ''}" data-action="light" aria-label="Toggle Flashlight">LIGHT<small>${localFlashlightToggle ? 'ON' : 'OFF'}</small></button>` +
          `<button type="button" class="er-tbtn clone${repLeft > 0 ? ' active' : ''}" data-action="replica" aria-label="Decoy Replica Preview">CLONE<small>${repSub}</small></button>` +
          `<button type="button" class="er-tbtn primary surv-use" data-action="interact" aria-label="Interact">USE<small>F</small></button>` +
        `</div>`;
    } else if (role === 'survivor') {
      const sClass = online && me?.survivorClass ? me.survivorClass : soloSurvivorRigKind;
      const cd0 = online && me ? me.cooldowns[0] : 0;
      const u0 = online && me ? me.usesLeft[0] : -1;
      const clsLbl = sClass === 'tracker' ? 'RADAR' : sClass === 'medic' ? 'HEAL' : sClass === 'veil' ? 'VEIL' : 'FREEZE';
      const elig = online && me?.abilityEligibility ? me.abilityEligibility : null;
      const locked = Boolean(sClass !== 'tracker' && elig && !elig.eligible && cd0 <= 0);
      const abSub =
        sClass === 'tracker'
          ? 'ON'
          : cd0 > 0
            ? `${Math.ceil(cd0)}s`
            : locked
              ? 'LOCK'
              : u0 >= 0
                ? `${u0} left`
                : 'RDY';
      const abClass = locked ? 'er-tbtn locked' : cd0 > 0 ? 'er-tbtn cooldown' : 'er-tbtn';
      const replica = online && me ? latestRoom?.replicas.find((candidate) => candidate.ownerId === me.id) : undefined;
      const replicaSeconds = replica ? Math.max(0, replica.expiresAt / 1000 - serverTime) : 0;
      const replicaCd = online && me ? me.replicaCooldown : 0;
      const replicaSub = replicaSeconds > 0
        ? `${Math.floor(replicaSeconds / 60)}:${Math.floor(replicaSeconds % 60).toString().padStart(2, '0')}`
        : replicaCd > 0 ? `${Math.ceil(replicaCd)}s` : 'RDY';
      const replicaCls = replicaSeconds > 0 ? ' active' : replicaCd > 0 ? ' cooldown' : '';
      nextTouchHtml =
        `<div class="er-touch-row">` +
          `<button type="button" class="er-tbtn amber${localFlashlightToggle ? ' active' : ''}" data-action="light" aria-label="Toggle Flashlight">LIGHT<small>${localFlashlightToggle ? 'ON' : 'OFF'}</small></button>` +
          `<button type="button" class="er-tbtn${touchSprintToggle ? ' active' : ''}" data-action="sprint" aria-label="Toggle Sprint">RUN<small>${touchSprintToggle ? 'ON' : 'OFF'}</small></button>` +
        `</div>` +
        `<div class="er-touch-row">` +
          `<button type="button" class="er-tbtn clone${replicaCls}" data-action="replica" aria-label="Decoy Replica">CLONE<small>${replicaSub}</small></button>` +
          `<button type="button" class="${abClass}" data-action="surv_ab" aria-label="${clsLbl}">${clsLbl}<small>${abSub}</small></button>` +
          `<button type="button" class="er-tbtn primary surv-use" data-action="interact" aria-label="Interact">USE<small>F</small></button>` +
        `</div>`;
    } else {
      const sync = online ? network.getGhostAbilitySync() : null;
      const maxCharges = sync?.maxChargesPerMatch ?? 2;
      const tpUses = sync?.teleportChargesLeft ?? (online && me ? me.teleportChargesLeft : 2);
      const hypUses = sync?.hypnotizeChargesLeft ?? (online && me ? me.hypnotizeChargesLeft : 2);
      const wCd = online && me ? me.weaponCooldown : 0;
      const tpSub = tpUses <= 0 ? `0/${maxCharges} USED` : `${tpUses}/${maxCharges}`;
      const hypSub = hypUses <= 0 ? `0/${maxCharges} USED` : `${hypUses}/${maxCharges}`;
      nextTouchHtml =
        `<div class="er-touch-row">` +
          `<button type="button" class="er-tbtn${touchSprintToggle ? ' active' : ''}" data-action="sprint" aria-label="Toggle Sprint">RUN<small>${touchSprintToggle ? 'ON' : 'OFF'}</small></button>` +
          `<button type="button" class="er-tbtn ghost-ab${tpUses <= 0 ? ' locked' : ''}" data-action="tp" aria-label="Survivor Teleport">TP<small>${tpSub}</small></button>` +
          `<button type="button" class="er-tbtn ghost-ab${hypUses <= 0 ? ' locked' : ''}" data-action="hypno" aria-label="Hypnotize Survivor">HYPNO<small>${hypSub}</small></button>` +
        `</div>` +
        `<div class="er-touch-row">` +
          `<button type="button" class="er-tbtn" data-action="interact" aria-label="Inspect Locker or Open Door">USE<small>F</small></button>` +
          `<button type="button" class="er-tbtn primary${wCd > 0 ? ' cooldown' : ''}" data-action="knife" aria-label="Relic Cross Strike">STRIKE<small>${wCd > 0 ? wCd.toFixed(1) + 's' : 'CROSS'}</small></button>` +
        `</div>`;
    }
    if (nextTouchHtml !== lastTouchButtonsKey) {
      lastTouchButtonsKey = nextTouchHtml;
      touchActions.innerHTML = nextTouchHtml;
    }
  }

  renderer.render(scene, camera);

  // Screen-space EXIT waypoint beacon for living Survivors when holding key or door unlocked (never shown to Ghost!)
  const wpDoor = online && me?.role === 'survivor' && (me.status === 'ALIVE' || me.status === 'HIDDEN')
    ? latestRoom?.escapeDoors[0] ?? null
    : null;
  if (wpDoor && (me?.hasKey || wpDoor.unlocked)) {
    exitProjVec.set(wpDoor.x, wpDoor.y + 2.2, wpDoor.z);
    exitProjVec.project(camera);
    const distM = Math.round(Math.hypot(wpDoor.x - viewerX, wpDoor.y - viewerY, wpDoor.z - viewerZ));
    const behind = exitProjVec.z > 1;
    let sx = (exitProjVec.x * 0.5 + 0.5) * window.innerWidth;
    let sy = (-exitProjVec.y * 0.5 + 0.5) * window.innerHeight;
    if (behind) {
      sx = window.innerWidth - sx;
      sy = window.innerHeight * 0.5;
    }
    const padX = 76;
    const padY = 66;
    const clampedX = Math.max(padX, Math.min(window.innerWidth - padX, sx));
    const clampedY = Math.max(padY, Math.min(window.innerHeight - padY, sy));
    const arrow = behind
      ? (clampedX < window.innerWidth * 0.5 ? '← ' : '→ ')
      : clampedX <= padX + 1
        ? '← '
        : clampedX >= window.innerWidth - padX - 1
          ? '→ '
          : '◆ ';
    exitWaypoint.style.display = 'block';
    exitWaypoint.style.left = `${clampedX}px`;
    exitWaypoint.style.top = `${clampedY}px`;
    exitWaypoint.textContent = `${arrow}${wpDoor.unlocked ? 'ESCAPE' : 'EXIT'} F${wpDoor.floor} • ${distM}m`;
  } else {
    exitWaypoint.style.display = 'none';
  }
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  applyGraphicsTier(gfxTier);
  syncVisualViewport();
});

requestAnimationFrame(animate);
