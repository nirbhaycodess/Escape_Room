import * as THREE from 'three';
import { buildArena } from './arena';
import { createGhostRig, createMedicAngelRig, createNunGhostRig, createPlushGhostRig, createTrackerPirateRig, createVeilShinobiRig, createWardenRoboCatRig, type CharacterRig } from './characters';
import { createGhostRig, createMedicAngelRig, createNunGhostRig, createPlushGhostRig, createTrackerPirateRig, createVeilShinobiRig, createWardenRoboCatRig, lerpAngle, yawToModelRotationY, type CharacterRig } from './characters';
import { MatchClient } from './net';
import type { GhostId, RoomSnapshot, SurvivorClass, WorldEvent } from '../../shared/protocol';

const GHOST_LABELS: Record<GhostId, string> = {
  plush_doll: 'Cursed Plush Doll',
  nun_phantom: 'Demon Nun',
  wraith: 'Wraith',
};
const SURVIVOR_LABELS: Record<SurvivorClass, string> = {
  tracker: 'Tracker (Pirate)',
  medic: 'Medic (Healer Angel)',
  veil: 'Veil (Shinobi)',
  warden: 'Warden (Robo-Cat)',
};
import {
  ANTIGRAV_COOLDOWN,
  ANTIGRAV_DURATION,
  DOOR_INTERACT_RANGE,
  ESCAPE_DOOR_DEFS,
  ESCAPE_INTERACT_RANGE,
  GHOST_BASE_SPEED,
  GHOST_EYE_HEIGHT,
  GHOST_RADIUS,
  GHOST_SPAWN,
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
  isPointBlockedBySolid,
  raycastSolid,
  stepCharacterPhysics,
  type FloorIndex,
  type HidingSpot,
  type MotionState,
} from '../../shared/map';

// ---- Scene & Renderer (misty greenish-teal haunted mansion aesthetic) ----
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x091110);
scene.fog = new THREE.FogExp2(0x0b1514, 0.046);

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.25));
renderer.shadowMap.enabled = false;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
document.body.style.margin = '0';
document.body.style.overflow = 'hidden';
document.body.style.background = '#091110';
document.body.appendChild(renderer.domElement);

const camera = new THREE.PerspectiveCamera(74, window.innerWidth / window.innerHeight, 0.1, 80);
scene.add(camera);

const ambient = new THREE.AmbientLight(0x1f302e, 0.25);
scene.add(ambient);
const hemi = new THREE.HemisphereLight(0x52736e, 0x101310, 0.44);
scene.add(hemi);
const moonDir = new THREE.DirectionalLight(0x9bc4be, 0.28);
moonDir.position.set(-14, 26, -16);
scene.add(moonDir);
const ghostFog = scene.fog as THREE.FogExp2;

const arena = buildArena(scene);

// ---- First-Person Ghost Haunted Weapon (attached to camera!) ----
const weaponGroup = new THREE.Group();
const hilt = new THREE.Mesh(
  new THREE.CylinderGeometry(0.032, 0.04, 0.48, 8),
  new THREE.MeshStandardMaterial({ color: 0x26292a, roughness: 0.5, metalness: 0.7 })
);
hilt.rotation.x = 0.5;
const blade = new THREE.Mesh(
  new THREE.ConeGeometry(0.075, 0.46, 5),
  new THREE.MeshBasicMaterial({ color: 0xf43f5e })
);
blade.position.set(0, 0.28, -0.14);
blade.rotation.x = -0.8;
const coreOrb = new THREE.Mesh(
  new THREE.OctahedronGeometry(0.075, 0),
  new THREE.MeshBasicMaterial({ color: 0xc084fc })
);
coreOrb.position.set(0, 0.16, -0.05);
weaponGroup.add(hilt, blade, coreOrb);
weaponGroup.position.set(0.42, -0.34, -0.62);
weaponGroup.visible = false;
camera.add(weaponGroup);

let weaponSwingTimer = 0;

// ---- Web Audio Engine (Anti-Grav hum, door creaks, spatial Lure sounds, pings) ----
class HorrorAudio {
  private ctx: AudioContext | null = null;
  private humGain: GainNode | null = null;
  private humOscA: OscillatorNode | null = null;
  private humOscB: OscillatorNode | null = null;
  private humFilter: BiquadFilterNode | null = null;
  private unlocked = false;

  unlock(): void {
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

// ---- Characters & Lights ----
let soloSurvivorRigKind: 'warden' | 'veil' | 'tracker' | 'medic' = 'warden';
let survivorRig: CharacterRig = createWardenRoboCatRig();
let survivor = survivorRig.group;
const sState: MotionState = { x: SURVIVOR_SPAWNS[0].x, y: SURVIVOR_SPAWNS[0].y, z: SURVIVOR_SPAWNS[0].z, vy: 0 };
survivor.position.set(sState.x, sState.y, sState.z);
scene.add(survivor);

function setSoloSurvivorRig(kind: 'warden' | 'veil' | 'tracker' | 'medic'): void {
  soloSurvivorRigKind = kind;
  scene.remove(survivor);
  survivorRig =
    kind === 'warden'
      ? createWardenRoboCatRig()
      : kind === 'veil'
        ? createVeilShinobiRig()
        : kind === 'tracker'
          ? createTrackerPirateRig()
          : createMedicAngelRig();
  survivor = survivorRig.group;
  survivor.position.set(sState.x, sState.y, sState.z);
  scene.add(survivor);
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

const flashlight = new THREE.SpotLight(0xfff0d8, 165, 30, Math.PI / 4.6, 0.72, 1.3);
flashlight.castShadow = false;
scene.add(flashlight);
scene.add(flashlight.target);

const ghostRig = createNunGhostRig();
const ghost = ghostRig.group;
const gState: MotionState = { x: GHOST_SPAWN.x, y: GHOST_SPAWN.y, z: GHOST_SPAWN.z, vy: 0 };
ghost.position.set(gState.x, gState.y, gState.z);
scene.add(ghost);

const remoteRigs = new Map<string, { rig: CharacterRig; role: 'survivor' | 'ghost'; key: string }>();
let latestRoom: RoomSnapshot | null = null;

// ---- Pointer Lock & Camera ----
let yaw = 0;
let pitch = 0;
let smoothedStairPitch = 0;
let thirdPersonChase = false;
const sensitivity = 0.0024;
let hiddenYawOffset = 0;
let spectatorIndex = 0;
let soloGhostYaw = GHOST_SPAWN.yaw;
let soloSurvivorYaw = SURVIVOR_SPAWNS[0].yaw;

renderer.domElement.addEventListener('click', () => {
  horrorAudio.unlock();
  if (renderer.domElement.requestPointerLock) renderer.domElement.requestPointerLock();
});
renderer.domElement.addEventListener('contextmenu', (e) => e.preventDefault());

window.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement === renderer.domElement) {
    if (getCurrentHiddenSpot()) {
      hiddenYawOffset = Math.max(-0.42, Math.min(0.42, hiddenYawOffset - e.movementX * sensitivity));
      pitch = Math.max(-0.28, Math.min(0.28, pitch - e.movementY * sensitivity));
    } else {
      yaw -= e.movementX * sensitivity;
      pitch = Math.max(-1.15, Math.min(1.15, pitch - e.movementY * sensitivity));
    }
  }
});

// ---- Input ----
const keys = new Set<string>();
let queuedAbility: 0 | 1 | 2 | 3 | 4 | null = null;
let queuedInteract = false;
let queuedFire = false;

window.addEventListener('keydown', (e) => {
  horrorAudio.unlock();
  if (e.code === 'Tab' || e.code === 'Space') e.preventDefault();
  if (!e.repeat) {
    if (e.code === 'Tab') {
      const me = getLocalPlayerSnapshot();
      if (inOnlineMatch() && me?.status === 'DEAD') spectatorIndex++;
    }
    if (e.code === 'KeyF') queuedInteract = true;
    if (e.code === 'KeyV' && !getCurrentHiddenSpot()) thirdPersonChase = !thirdPersonChase;
    if (e.code === 'KeyE' && getActiveRole() === 'survivor') queuedAbility = 0;
    if (getActiveRole() === 'ghost') {
      if (e.code === 'Digit1' || e.code === 'Numpad1' || e.key === '1') queuedAbility = 0; // Teleport
      if (e.code === 'Digit2' || e.code === 'Numpad2' || e.key === '2') queuedAbility = 1; // Wall Phase
      if (e.code === 'Digit3' || e.code === 'Numpad3' || e.key === '3') queuedAbility = 2; // Hypnotize
      if (e.code === 'Digit4' || e.code === 'Numpad4' || e.key === '4') queuedAbility = 3; // Lure Sound
      if (e.code === 'KeyQ' || e.key === 'q' || e.key === 'Q') queuedAbility = 4;           // Anti-Gravity
    }
  }
  keys.add(e.code);
});

window.addEventListener('keyup', (e) => keys.delete(e.code));

renderer.domElement.addEventListener('mousedown', (e) => {
  horrorAudio.unlock();
  if (e.button === 0) {
    if (getActiveRole() === 'ghost') {
      queuedFire = true;
      weaponSwingTimer = 0.28;
      horrorAudio.playFireSfx();
    }
  } else if (e.button === 2 && getActiveRole() === 'ghost') {
    queuedAbility = 4; // Right-Click triggers Anti-Gravity
  }
});

// ---- UI Elements ----
const lobby = document.createElement('div');
lobby.style.cssText =
  'position:fixed;inset:0;display:grid;place-items:center;background:rgba(4,8,8,.82);z-index:10;color:#e5e7eb;font:13px ui-monospace,monospace;';
lobby.innerHTML = `
  <form id="createJoin" style="display:grid;gap:10px;width:330px;background:rgba(10,16,16,.96);padding:22px;border:1px solid #35524f;border-radius:10px;box-shadow:0 18px 50px rgba(0,0,0,.7)">
    <strong style="letter-spacing:.1em;font-size:15px;color:#d6ece6">ESCAPE ROOM — 4v1</strong>
    <small style="color:#8fb0a9;line-height:1.35">5-Floor Haunted Mansion • 2–5 Players • Roles &amp; Kits Assigned Randomly</small>
    <input name="name" placeholder="Your display name" maxlength="16" required autocomplete="off" style="padding:8px;background:#091110;color:#f1f5f9;border:1px solid #35524f;border-radius:5px">
    <input name="code" placeholder="4-letter room code (to join)" maxlength="4" autocomplete="off" style="padding:8px;background:#091110;color:#f1f5f9;border:1px solid #35524f;border-radius:5px;text-transform:uppercase;letter-spacing:.14em">
    <button type="submit" name="action" value="create" style="padding:9px;background:#0f766e;color:#fff;border:0;border-radius:5px;cursor:pointer;font-weight:bold">Create Lobby</button>
    <button type="submit" name="action" value="join" style="padding:9px;background:#1e293b;color:#f1f5f9;border:1px solid #475569;border-radius:5px;cursor:pointer">Join Lobby</button>
    <button type="button" id="exploreSolo" style="padding:7px;background:transparent;color:#99f6e4;border:1px dashed #35524f;border-radius:5px;cursor:pointer">Explore 5-Floor Mansion (Solo)</button>
    <small id="connectionStatus" role="status" style="color:#cbd5e1">Connecting to the game server…</small>
    <button type="button" id="retry" style="display:none;padding:6px;background:#7c2d12;color:#fff;border:0;border-radius:5px;cursor:pointer">Wake Server / Reconnect</button>
  </form>
  <section id="roomView" style="display:none;gap:10px;width:360px;background:rgba(10,16,16,.96);padding:22px;border:1px solid #35524f;border-radius:10px;box-shadow:0 18px 50px rgba(0,0,0,.7)">
    <div style="display:flex;justify-content:space-between;align-items:center">
      <strong style="letter-spacing:.08em;font-size:15px;color:#d6ece6">ROOM LOBBY</strong>
      <small id="playerCount" style="color:#99f6e4;font-weight:bold">0/5</small>
    </div>
    <div style="display:flex;align-items:center;gap:8px;padding:10px 12px;background:#091110;border:1px solid #2b4a46;border-radius:6px">
      <div style="flex:1">
        <div style="font-size:10px;color:#8fb0a9;letter-spacing:.08em">ROOM CODE</div>
        <b id="roomCode" style="color:#5eead4;font-size:22px;letter-spacing:.22em"></b>
      </div>
      <button type="button" id="copyCode" style="padding:7px 11px;background:#134e4a;color:#ccfbf1;border:1px solid #2dd4bf;border-radius:5px;cursor:pointer;font:700 11px ui-monospace,monospace">Copy Code</button>
    </div>
    <div id="lobbyStatus" role="status" style="padding:6px 10px;border-radius:5px;font-size:12px;background:#0c1717;border:1px solid #334155;color:#fbbf24">Waiting for at least 2 players...</div>
    <ul id="playerList" style="list-style:none;margin:0;padding:0;display:grid;gap:6px"></ul>
    <small id="waitHostNote" style="display:none;color:#94a3b8;text-align:center">Waiting for host to start the match...</small>
    <small id="roomConnectionStatus" role="status" style="color:#cbd5e1"></small>
    <button type="button" id="start" style="padding:9px;background:#dc2626;color:#fff;border:0;border-radius:5px;cursor:pointer;font-weight:bold">Start Match</button>
    <button type="button" id="retryRoom" style="display:none;padding:6px;background:#7c2d12;color:#fff;border:0;border-radius:5px;cursor:pointer">Wake Server / Reconnect</button>
  </section>`;
document.body.appendChild(lobby);

// Overlays
const hideOverlay = document.createElement('div');
hideOverlay.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:4;display:none;';
document.body.appendChild(hideOverlay);

const statusVignette = document.createElement('div');
statusVignette.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:3;opacity:0;transition:opacity 180ms ease;';
document.body.appendChild(statusVignette);

const reticle = document.createElement('div');
reticle.style.cssText =
  'position:fixed;left:50%;top:50%;width:14px;height:14px;transform:translate(-50%,-50%);pointer-events:none;z-index:6;display:none;border:2px solid rgba(244,63,94,0.85);border-radius:50%;box-shadow:0 0 8px rgba(244,63,94,0.7);';
document.body.appendChild(reticle);

const interactPrompt = document.createElement('div');
interactPrompt.style.cssText =
  'position:fixed;left:50%;bottom:118px;transform:translateX(-50%);pointer-events:none;z-index:6;display:none;background:rgba(8,14,14,.86);border:1px solid #5eead4;color:#ccfbf1;font:600 13px ui-monospace,monospace;padding:7px 14px;border-radius:6px;';
document.body.appendChild(interactPrompt);

const noticeBanner = document.createElement('div');
noticeBanner.style.cssText =
  'position:fixed;left:50%;top:64px;transform:translateX(-50%);pointer-events:none;z-index:7;display:none;background:rgba(9,16,16,.9);border:1px solid #f59e0b;color:#fde68a;font:700 14px ui-monospace,monospace;padding:7px 16px;border-radius:6px;';
document.body.appendChild(noticeBanner);

const matchBanner = document.createElement('div');
matchBanner.style.cssText =
  'position:fixed;left:50%;top:22%;transform:translateX(-50%);z-index:11;display:none;background:rgba(5,9,9,.94);border:1px solid #5eead4;color:#f8fafc;font:700 24px ui-monospace,monospace;padding:18px 30px;border-radius:10px;text-align:center;';
matchBanner.innerHTML = `<div id="bannerText"></div><div id="bannerSub" style="margin-top:8px;font:500 13px/1.5 ui-monospace,monospace;color:#cbd5e1"></div><button type="button" id="restartBtn" style="display:none;margin-top:14px;padding:8px 18px;background:#0f766e;color:#fff;border:0;border-radius:6px;cursor:pointer;font:700 13px ui-monospace,monospace">Return to Lobby</button>`;
document.body.appendChild(matchBanner);

const hud = document.createElement('div');
hud.style.cssText =
  'position:fixed;top:12px;left:12px;pointer-events:none;z-index:6;color:#d6ece6;font:12px/1.55 ui-monospace,monospace;background:rgba(4,9,9,.78);border:1px solid rgba(94,234,212,.22);padding:10px 13px;border-radius:8px;white-space:pre;';
document.body.appendChild(hud);

// Survivor HP Bar + Key badge
const hpWrap = document.createElement('div');
hpWrap.style.cssText =
  'position:fixed;top:12px;left:50%;transform:translateX(-50%);pointer-events:none;z-index:6;display:none;align-items:center;gap:10px;background:rgba(4,9,9,.82);border:1px solid rgba(94,234,212,.25);padding:7px 14px;border-radius:8px;font:700 12px ui-monospace,monospace;color:#f1f5f9;';
hpWrap.innerHTML = `<span id="hpLabel">HP 100/100</span><div style="width:140px;height:10px;background:#1e293b;border-radius:5px;overflow:hidden"><div id="hpFill" style="height:100%;width:100%;background:#10b981;transition:width 120ms ease"></div></div><span id="keyBadge" style="color:#fbbf24">KEY: —</span>`;
document.body.appendChild(hpWrap);

// Tracker Mini-Map Radar Canvas
const radarCanvas = document.createElement('canvas');
radarCanvas.width = 128;
radarCanvas.height = 128;
radarCanvas.style.cssText =
  'position:fixed;top:12px;right:12px;pointer-events:none;z-index:6;display:none;border-radius:50%;border:2px solid rgba(94,234,212,.55);background:rgba(4,12,12,.82);';
document.body.appendChild(radarCanvas);
const radarCtx = radarCanvas.getContext('2d')!;

// Ability Hotbar
const abilityBar = document.createElement('div');
abilityBar.style.cssText =
  'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);pointer-events:none;z-index:6;display:flex;gap:8px;font:12px ui-monospace,monospace;color:#f1f5f9;';
document.body.appendChild(abilityBar);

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

let soloMode = false;
let connected = false;
let network: MatchClient;
const playedLureIds = new Set<string>();

function updateStartButtonState(): void {
  const isHost = Boolean(latestRoom && latestRoom.hostId === network.playerId);
  const enoughPlayers = Boolean(latestRoom && latestRoom.players.length >= 2);
  startButton.style.display = isHost ? 'block' : 'none';
  waitHostNote.style.display = isHost ? 'none' : 'block';
  startButton.disabled = !connected || !enoughPlayers;
  startButton.style.opacity = startButton.disabled ? '0.5' : '1';
  startButton.style.cursor = startButton.disabled ? 'not-allowed' : 'pointer';
}

copyCodeButton.addEventListener('click', () => {
  const code = latestRoom?.code ?? '';
  if (!code) return;
  const markCopied = () => {
    copyCodeButton.textContent = 'Copied!';
    setTimeout(() => { copyCodeButton.textContent = 'Copy Code'; }, 1500);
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
  soloMode = true;
  lobby.style.display = 'none';
  horrorAudio.unlock();
});

retryButtons.forEach((b) => b.addEventListener('click', () => network.reconnect()));
restartBtn.addEventListener('click', () => network.restartRoom());

createJoin.addEventListener('submit', (event) => {
  event.preventDefault();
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
  network.startMatch();
});

network = new MatchClient(
  import.meta.env.VITE_WS_URL
    ?? import.meta.env.VITE_SERVER_URL
    ?? 'wss://escape-room-4.onrender.com',
  (room) => {
    const prevPhase = latestRoom?.phase;
    latestRoom = room;
    soloMode = false;
    if (room.phase === 'LOBBY' && prevPhase !== 'LOBBY') {
      playedLureIds.clear();
    }
    createJoin.style.display = 'none';
    roomView.style.display = 'grid';
    (lobby.querySelector('#roomCode') as HTMLElement).textContent = room.code;
    (lobby.querySelector('#playerCount') as HTMLElement).textContent = `${room.players.length}/5 players`;

    const ready = room.players.length >= 2;
    lobbyStatus.textContent = ready
      ? 'Ready to start — roles & kits assign randomly!'
      : 'Waiting for at least 2 players...';
    lobbyStatus.style.color = ready ? '#5eead4' : '#fbbf24';
    lobbyStatus.style.borderColor = ready ? '#0f766e' : '#92400e';

    const playerList = lobby.querySelector('#playerList') as HTMLUListElement;
    playerList.replaceChildren(
      ...room.players.map((p) => {
        const item = document.createElement('li');
        item.style.cssText =
          'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;background:#091110;border:1px solid #263d3b;border-radius:5px;';
        const nameWrap = document.createElement('span');
        nameWrap.style.cssText = 'display:flex;align-items:center;gap:6px;color:#f1f5f9;font-weight:600;';
        nameWrap.textContent = p.id === network.playerId ? `${p.name} (You)` : p.name;
        if (p.id === room.hostId) {
          const hostBadge = document.createElement('span');
          hostBadge.textContent = 'HOST';
          hostBadge.style.cssText =
            'padding:1px 5px;border-radius:3px;background:#0f766e;color:#ccfbf1;font-size:10px;font-weight:700;letter-spacing:.06em;';
          nameWrap.appendChild(hostBadge);
        }
        const statusBadge = document.createElement('span');
        if (room.phase === 'LOBBY' || !p.role) {
          statusBadge.textContent = 'UNASSIGNED';
          statusBadge.style.cssText = 'font-size:10px;color:#64748b;letter-spacing:.06em;';
        } else if (p.role === 'ghost') {
          statusBadge.textContent = 'GHOST';
          statusBadge.style.cssText = 'font-size:10px;color:#fb7185;font-weight:700;letter-spacing:.06em;';
        } else {
          statusBadge.textContent = p.survivorClass ? p.survivorClass.toUpperCase() : 'SURVIVOR';
          statusBadge.style.cssText = 'font-size:10px;color:#5eead4;font-weight:700;letter-spacing:.06em;';
        }
        item.append(nameWrap, statusBadge);
        return item;
      })
    );
    updateStartButtonState();
  },
  (state, message) => {
    connected = state === 'connected';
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
  }
);

// ---- Solo Mode State (full playable abilities for local testing!) ----
let activeRole: 'survivor' | 'ghost' = 'survivor';
let antiGravTimer = 0;
let soloGhostCd: [number, number, number, number, number] = [0, 0, 0, 0, 0];
let soloGhostUses: [number, number, number, number, number] = [2, 4, 3, -1, -1];
let soloTeleportHistory: number[] = [];
let soloTeleportPendingUntil = 0;
let soloTeleportTarget: { x: number; y: number; z: number } | null = null;
let soloWallPhaseUntil = 0;
let soloHypnoUntil = 0;
let soloWeaponCd = 0;
let soloLureCycle = 0;
let soloSurvRadarCd = 0;
let soloSurvRadarPulseUntil = 0;
let soloHealPulseUntil = 0;
let soloHasKey = false;
let soloNotice = '';
let soloNoticeUntil = 0;
let soloClock = 0;
const soloPickedKeys = new Set<string>();
const soloUnlockedDoors = new Set<string>();
type SoloProj = { id: string; x: number; y: number; z: number; vx: number; vy: number; vz: number; traveled: number };
let soloProjectiles: SoloProj[] = [];
let soloEvents: WorldEvent[] = [];
let localHiddenSpotId: string | null = null;
let localOpenedSpotId: string | null = null;
let localOpenedSpotTimer = 0;
const localOpenDoors = new Set<string>();
const remoteOpenDoors = new Set<string>();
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

function drawTrackerRadar(
  viewerX: number,
  viewerY: number,
  viewerZ: number,
  viewerYaw: number,
  ghostPos: THREE.Vector3 | null,
  range: number,
  timeSec: number
): void {
  const c = radarCtx;
  c.clearRect(0, 0, 128, 128);
  c.strokeStyle = 'rgba(94,234,212,0.28)';
  c.lineWidth = 1;
  for (const r of [22, 42, 60]) {
    c.beginPath();
    c.arc(64, 64, r, 0, Math.PI * 2);
    c.stroke();
  }
  c.beginPath();
  c.moveTo(64, 4); c.lineTo(64, 124);
  c.moveTo(4, 64); c.lineTo(124, 64);
  c.stroke();

  // Sweep line
  const ang = timeSec * 2.4;
  c.strokeStyle = 'rgba(94,234,212,0.55)';
  c.beginPath();
  c.moveTo(64, 64);
  c.lineTo(64 + Math.cos(ang) * 60, 64 + Math.sin(ang) * 60);
  c.stroke();

  // Player dot center
  c.fillStyle = '#5eead4';
  c.beginPath();
  c.arc(64, 64, 3.5, 0, Math.PI * 2);
  c.fill();

  if (!ghostPos) return;
  const dist = Math.hypot(ghostPos.x - viewerX, ghostPos.y - viewerY, ghostPos.z - viewerZ);
  if (dist > range) return;

  // Relative bearing to player facing direction
  const dx = ghostPos.x - viewerX;
  const dz = ghostPos.z - viewerZ;
  const cosY = Math.cos(viewerYaw);
  const sinY = Math.sin(viewerYaw);
  const localRight = dx * cosY - dz * sinY;
  const localFwd = -dx * sinY - dz * cosY;
  const scale = 58 / range;
  const rx = 64 + Math.max(-56, Math.min(56, localRight * scale));
  const ry = 64 - Math.max(-56, Math.min(56, localFwd * scale));

  const pulse = 5 + Math.sin(timeSec * 12) * 2.5;
  c.fillStyle = 'rgba(244,63,94,0.38)';
  c.beginPath();
  c.arc(rx, ry, pulse + 3, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = '#f43f5e';
  c.beginPath();
  c.arc(rx, ry, 4.5, 0, Math.PI * 2);
  c.fill();

  if (dist < 11 && timeSec - lastRadarPingAt > 1.35) {
    lastRadarPingAt = timeSec;
    horrorAudio.playRadarPing();
  }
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
let currentFov = 74;
const viewerPosVec = new THREE.Vector3();

function animate(now: number): void {
  requestAnimationFrame(animate);
  const dt = Math.min((now - lastTime) / 1000, 0.05);
  const timeSec = now / 1000;
  lastTime = now;

  if (!inOnlineMatch() && keys.has('Tab')) {
    keys.delete('Tab');
    activeRole = activeRole === 'survivor' ? 'ghost' : 'survivor';
    yaw = 0; pitch = 0; hiddenYawOffset = 0;
  }
  if (!inOnlineMatch() && keys.has('KeyM')) {
    keys.delete('KeyM');
    const order: Array<'warden' | 'veil' | 'tracker' | 'medic'> = ['warden', 'veil', 'tracker', 'medic'];
    const next = order[(order.indexOf(soloSurvivorRigKind) + 1) % order.length];
    setSoloSurvivorRig(next);
    pushSoloNotice(`Preview Survivor: ${next.toUpperCase()} (Tab: Ghost view, [1] TP to see up close)`, 3.2);
  }

  if (document.pointerLockElement !== renderer.domElement) {
    const turn = ((keys.has('KeyJ') ? 1 : 0) - (keys.has('KeyL') ? 1 : 0)) * 2.2 * dt;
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
  const fInput = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
  const rInput = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
  let moveX = fInput * forwardX + rInput * rightX;
  let moveZ = fInput * forwardZ + rInput * rightZ;
  const moveLen = Math.hypot(moveX, moveZ);
  if (moveLen > 1) { moveX /= moveLen; moveZ /= moveLen; }
  const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
  const moveY = (keys.has('Space') ? 1 : 0) - (keys.has('ControlLeft') || keys.has('ControlRight') || keys.has('KeyC') ? 1 : 0);

  let ghostWorldPos: THREE.Vector3 | null = null;
  let ghostAntiGravNow = false;
  let openedSpotId: string | null = null;
  const occupiedSpots = new Set<string>();
  let flashlightEnabled = true;
  let viewerX = 0, viewerY = 0, viewerZ = 0, viewerMoving = false;
  let chaseTarget: { x: number; y: number; z: number; yaw: number } | null = null;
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
        bannerSub.textContent = `${me.ghostId ? GHOST_LABELS[me.ghostId] : 'Ghost'} • Match starting…`;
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
      bannerText.textContent = latestRoom.winner === 'GHOST' ? 'GHOST WINS' : 'SURVIVORS WIN';
      bannerText.style.color = latestRoom.winner === 'GHOST' ? '#fb7185' : '#5eead4';
      bannerSub.textContent = latestRoom.players
        .filter((p) => p.role)
        .map((p) =>
          p.role === 'ghost'
            ? `${p.name}: Ghost (${p.ghostId ? GHOST_LABELS[p.ghostId] : 'Unknown'})`
            : `${p.name}: ${p.survivorClass ? SURVIVOR_LABELS[p.survivorClass] : 'Survivor'}`
        )
        .join('  •  ');
      restartBtn.style.display = latestRoom.hostId === network.playerId ? 'inline-block' : 'none';
      if (document.pointerLockElement === renderer.domElement) document.exitPointerLock();
    } else {
      lobby.style.display = 'none';
      matchBanner.style.display = 'none';
    }

    // Play any new spatial Lure sound events
    for (const ev of latestRoom.events as WorldEvent[]) {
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
      }
    }

    const seen = new Set<string>();
    for (const p of latestRoom.players) {
      if (latestRoom.phase === 'LOBBY' || !p.role) continue;
      seen.add(p.id);
      if (p.role === 'ghost') {
        ghostWorldPos = new THREE.Vector3(p.x, p.y, p.z);
        ghostAntiGravNow = p.antiGravActive;
      }
      if (p.status === 'HIDDEN' && p.hiddenSpotId) occupiedSpots.add(p.hiddenSpotId);
      if (p.id === network.playerId) continue;

      const sCls = p.survivorClass ?? 'warden';
      const gId = p.ghostId ?? 'nun_phantom';
      const rigKey = p.role === 'ghost' ? `ghost_${gId}` : `surv_${sCls}`;
      let entry = remoteRigs.get(p.id);
      if (!entry || entry.key !== rigKey) {
        if (entry) scene.remove(entry.rig.group);
        const rig =
          p.role === 'ghost'
            ? gId === 'wraith'
              ? createGhostRig()
              : gId === 'plush_doll'
                ? createPlushGhostRig()
                : createNunGhostRig()
            : sCls === 'medic'
              ? createMedicAngelRig()
              : sCls === 'tracker'
                ? createTrackerPirateRig()
                : sCls === 'veil'
                  ? createVeilShinobiRig()
                  : createWardenRoboCatRig();
        scene.add(rig.group);
        entry = { rig, role: p.role, key: rigKey };
        remoteRigs.set(p.id, entry);
      }
      entry.rig.group.position.lerp(new THREE.Vector3(p.x, p.y, p.z), 0.35);
      entry.rig.group.rotation.y = THREE.MathUtils.lerp(entry.rig.group.rotation.y, p.yaw, 0.35);
      entry.rig.group.rotation.y = lerpAngle(entry.rig.group.rotation.y, yawToModelRotationY(p.yaw), 0.35);
      entry.rig.group.scale.set(1, 1, 1);
      // Hide HIDDEN, DEAD, ESCAPED, and Veil-INVISIBLE survivors from Ghost!
      const isHiddenByVeil = p.role === 'survivor' && p.invisibleUntil > serverTime && me?.role === 'ghost';
      entry.rig.group.visible =
        latestRoom.phase !== 'IN_MATCH' || (p.status === 'ALIVE' && !isHiddenByVeil);
      const isHealPulseOn = latestRoom.healPulseUntil > serverTime;
      const isHealedTarget = isHealPulseOn && latestRoom.lastHealedIds.includes(p.id);
      updateHealedAuraFor(p.id, isHealedTarget && p.role === 'survivor' && p.status === 'ALIVE', p.x, p.y, p.z, timeSec);
      if (p.role === 'ghost' && me?.role === 'survivor') {
        const gDist = Math.hypot(p.x - me.x, p.z - me.z);
        const toGX = (p.x - me.x) / Math.max(0.01, gDist);
        const toGZ = (p.z - me.z) / Math.max(0.01, gDist);
        const dot = toGX * (-Math.sin(yaw)) + toGZ * (-Math.cos(yaw));
        const flashHit = Boolean(me.flashlightOn && gDist < 20 && dot > 0.88);
        entry.rig.updateAnimation(0, timeSec, { targetPos: survivor.position, flashlightHit: flashHit });
      } else {
        const ghostFrozenNow = Boolean(latestRoom.players.some((g) => g.role === 'ghost' && g.frozenUntil > serverTime));
        entry.rig.updateAnimation(0, timeSec, {
          targetPos: p.survivorClass === 'tracker' ? ghostWorldPos : null,
          healActive: p.survivorClass === 'medic' && isHealPulseOn,
          radarActive: p.survivorClass === 'tracker' && p.radarPulseUntil > serverTime,
          invisibleActive: p.survivorClass === 'veil' && p.invisibleUntil > serverTime,
          freezeActive: p.survivorClass === 'warden' && ghostFrozenNow,
        });
      }
    }
    for (const [id, entry] of remoteRigs) {
      if (!seen.has(id)) {
        scene.remove(entry.rig.group);
        remoteRigs.delete(id);
        updateHealedAuraFor(id, false, 0, 0, 0, timeSec);
      }
    }
  }

  if (online && me) {
    openedSpotId = latestRoom?.openedSpotId ?? null;
    remoteOpenDoors.clear();
    if (latestRoom?.openDoors) for (const id of latestRoom.openDoors) remoteOpenDoors.add(id);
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

    const mustSendNow = queuedAbility !== null || queuedInteract || queuedFire;
    if (mustSendNow || now - lastNetSend >= 45) {
      lastNetSend = now;
      network.sendInput({
        moveX: me.status === 'HIDDEN' ? 0 : moveX,
        moveY: me.role === 'ghost' && me.antiGravActive ? moveY : 0,
        moveZ: me.status === 'HIDDEN' ? 0 : moveZ,
        yaw,
        pitch,
        sprint,
        abilitySlot: queuedAbility,
        fire: queuedFire,
        interact: queuedInteract,
      });
      queuedAbility = null;
      queuedInteract = false;
      queuedFire = false;
    }

    survivor.visible = false;
    ghost.visible = false;

    isFrozen = me.role === 'ghost' && me.frozenUntil > serverTime;
    isHypnotized = me.role === 'survivor' && me.hypnotizedUntil > serverTime;
    isInvisible = me.role === 'survivor' && me.invisibleUntil > serverTime;
    isWallPhasing = me.role === 'ghost' && me.wallPhaseUntil > serverTime;
    viewerHasKey = me.hasKey;

    if (me.status === 'DEAD') {
      // Spectator camera follows alive teammates!
      // Spectator backside chase camera follows alive teammates!
      const alive = latestRoom!.players.filter((p) => p.role === 'survivor' && (p.status === 'ALIVE' || p.status === 'HIDDEN'));
      const target = alive.length ? alive[spectatorIndex % alive.length] : null;
      if (target) {
        viewerX = target.x; viewerY = target.y; viewerZ = target.z;
        chaseTarget = { x: target.x, y: target.y, z: target.z, yaw: target.yaw };
      }
    } else {
      const smoothPos = me.role === 'survivor' ? survivor.position : ghost.position;
      smoothPos.lerp(new THREE.Vector3(me.x, me.y, me.z), 0.42);
      viewerX = smoothPos.x; viewerY = smoothPos.y; viewerZ = smoothPos.z;
      if (thirdPersonChase && me.status === 'ALIVE') {
        chaseTarget = { x: viewerX, y: viewerY, z: viewerZ, yaw };
        const localObj = me.role === 'survivor' ? survivor : ghost;
        const localRig = me.role === 'survivor' ? survivorRig : ghostRig;
        localObj.visible = true;
        localObj.rotation.y = yawToModelRotationY(yaw);
        localObj.scale.set(1, 1, 1);
        localRig.updateAnimation(moveLen > 0.05 ? (me.role === 'ghost' ? GHOST_BASE_SPEED : SURVIVOR_BASE_SPEED) : 0, timeSec, {
          healActive: me.survivorClass === 'medic' && Boolean(latestRoom && latestRoom.healPulseUntil > serverTime),
          invisibleActive: me.survivorClass === 'veil' && me.invisibleUntil > serverTime,
        });
      }
    }

    viewerMoving = me.status === 'ALIVE' && !isFrozen && moveLen > 0.05;
    flashlightEnabled = me.role === 'survivor' && me.flashlightOn && !isInvisible;
    distToGhost = ghostWorldPos
      ? Math.hypot(viewerX - ghostWorldPos.x, viewerY - ghostWorldPos.y, viewerZ - ghostWorldPos.z)
      : 999;

    // Update HP & Key bar for Survivors
    if (me.role === 'survivor') {
      hpWrap.style.display = 'flex';
      hpLabel.textContent = me.status === 'DEAD' ? 'DEAD (SPECTATING)' : `HP ${Math.round(me.hp)}/100`;
      hpFill.style.width = `${Math.max(0, Math.min(100, me.hp))}%`;
      hpFill.style.background = me.hp > 60 ? '#10b981' : me.hp > 30 ? '#f59e0b' : '#ef4444';
      keyBadge.textContent = me.hasKey ? 'KEY: HELD' : 'KEY: —';
      keyBadge.style.color = me.hasKey ? '#fbbf24' : '#64748b';
    } else {
      hpWrap.style.display = 'none';
    }

    // Tracker Mini-Map Radar
    if (me.role === 'survivor' && me.survivorClass === 'tracker' && me.status !== 'DEAD') {
      radarCanvas.style.display = 'block';
      const range = me.radarPulseUntil > serverTime ? 28.0 : 16.0;
      drawTrackerRadar(viewerX, viewerY, viewerZ, yaw, ghostWorldPos, range, timeSec);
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
    // ---- SOLO EXPLORE MODE (ALL Ghost & Survivor keys work live!) ----
    soloClock += dt;
    for (let i = 0; i < 5; i++) soloGhostCd[i] = Math.max(0, soloGhostCd[i] - dt);
    soloWeaponCd = Math.max(0, soloWeaponCd - dt);
    soloSurvRadarCd = Math.max(0, soloSurvRadarCd - dt);
    if (antiGravTimer > 0) antiGravTimer = Math.max(0, antiGravTimer - dt);
    if (localOpenedSpotTimer > 0) {
      localOpenedSpotTimer = Math.max(0, localOpenedSpotTimer - dt);
      if (localOpenedSpotTimer === 0) localOpenedSpotId = null;
    }
    openedSpotId = localOpenedSpotId;
    soloEvents = soloEvents.filter((ev) => ev.until > soloClock);

    // Rolling 60s window for Solo Teleport
    soloTeleportHistory = soloTeleportHistory.filter((t) => soloClock - t < 60);
    soloGhostUses[0] = Math.max(0, 2 - soloTeleportHistory.length);
    soloGhostCd[0] =
      soloGhostUses[0] === 0 && soloTeleportHistory.length > 0
        ? Math.max(0, 60 - (soloClock - soloTeleportHistory[0]))
        : 0;

    if (soloTeleportTarget && soloClock >= soloTeleportPendingUntil) {
      gState.x = soloTeleportTarget.x;
      gState.y = soloTeleportTarget.y;
      gState.z = soloTeleportTarget.z;
      gState.vy = 0;
      soloTeleportTarget = null;
      soloTeleportPendingUntil = 0;
      pushSoloNotice('Teleported!');
    }

    if (queuedInteract) {
      queuedInteract = false;
      if (activeRole === 'survivor') {
        if (localHiddenSpotId) {
          const spot = HIDING_SPOTS.find((s) => s.id === localHiddenSpotId);
          localHiddenSpotId = null; hiddenYawOffset = 0;
          if (spot) { sState.x = spot.exitX; sState.y = spot.exitY; sState.z = spot.exitZ; sState.vy = 0; yaw = spot.yaw; localOpenedSpotId = spot.id; localOpenedSpotTimer = 0.85; }
          horrorAudio.playLockerSfx(false);
        } else {
          const nearKey = KEY_SPAWNS.find((k) => !soloPickedKeys.has(k.id) && Math.abs(sState.y - k.y) < 1.8 && Math.hypot(sState.x - k.x, sState.z - k.z) <= KEY_INTERACT_RANGE);
          const nearEsc = ESCAPE_DOOR_DEFS.find((d) => Math.abs(sState.y - d.y) < 1.8 && Math.hypot(sState.x - d.x, sState.z - d.z) <= ESCAPE_INTERACT_RANGE);
          if (nearKey) {
            soloPickedKeys.add(nearKey.id);
            soloHasKey = true;
            pushSoloNotice(`Picked up ${nearKey.label}!`, 3.0);
          } else if (nearEsc) {
            if (!soloUnlockedDoors.has(nearEsc.id) && soloHasKey) {
              soloUnlockedDoors.add(nearEsc.id);
              soloHasKey = false;
              pushSoloNotice(`Unlocked ${nearEsc.label}!`, 3.0);
            } else if (soloUnlockedDoors.has(nearEsc.id)) {
              pushSoloNotice('Escaped! (Solo preview)', 3.0);
            } else {
              pushSoloNotice('Locked — find a Key first!', 2.2);
            }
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
              localHiddenSpotId = spot.id; hiddenYawOffset = 0;
              sState.x = spot.insideX; sState.y = spot.insideY; sState.z = spot.insideZ; sState.vy = 0; yaw = spot.yaw;
              localOpenedSpotId = spot.id; localOpenedSpotTimer = 0.7;
              horrorAudio.playLockerSfx(true);
            }
          }
        }
      } else {
        const door = findNearestDoor(gState.x, gState.y, gState.z, DOOR_INTERACT_RANGE);
        const spot = findNearestHidingSpot(gState.x, gState.y, gState.z, INSPECT_INTERACT_RANGE);
        if (door && (!spot || Math.hypot(gState.x - door.x, gState.z - door.z) < Math.hypot(gState.x - spot.x, gState.z - spot.z))) {
          const open = !localOpenDoors.has(door.id);
          if (open) localOpenDoors.add(door.id); else localOpenDoors.delete(door.id);
          horrorAudio.playDoorSfx(open);
        } else if (spot) {
          localOpenedSpotId = spot.id; localOpenedSpotTimer = 1.6;
          horrorAudio.playLockerSfx(true);
        }
      }
    }

    // Handle ALL Solo abilities!
    if (queuedAbility !== null) {
      if (activeRole === 'survivor' && queuedAbility === 0 && soloSurvRadarCd <= 0) {
        soloSurvRadarCd = 25.0;
        soloSurvRadarPulseUntil = soloClock + 2.5;
        soloHealPulseUntil = soloClock + 2.4;
        soloEvents.push({ kind: 'heal_pulse', id: `heal_${soloClock}`, x: sState.x, y: sState.y + 0.15, z: sState.z, radius: 5.0, until: soloClock + 2.2 });
        horrorAudio.playRadarPing();
        pushSoloNotice('MEDIC HEAL +35 HP! (Emerald Aura Active)', 2.6);
      } else if (activeRole === 'ghost') {
        const cp = Math.cos(pitch);
        const lx = -Math.sin(yaw) * cp, ly = Math.sin(pitch), lz = -Math.cos(yaw) * cp;
        if (queuedAbility === 0 && soloTeleportHistory.length < 2 && !soloTeleportTarget) {
          soloTeleportHistory.push(soloClock);
          soloTeleportTarget = { x: sState.x, y: sState.y, z: sState.z };
          soloTeleportPendingUntil = soloClock + 0.6;
          soloEvents.push({ kind: 'teleport_warn', id: `tp_${soloClock}`, x: sState.x, y: sState.y, z: sState.z, until: soloClock + 0.85 });
          pushSoloNotice('Teleporting to Survivor…', 1.4);
        } else if (queuedAbility === 1 && soloGhostCd[1] <= 0 && soloGhostUses[1] > 0) {
          soloGhostUses[1] -= 1;
          soloGhostCd[1] = 20.0;
          soloWallPhaseUntil = soloClock + 2.5;
          pushSoloNotice('Wall Phase active (2.5s)!', 2.2);
        } else if (queuedAbility === 2 && soloGhostCd[2] <= 0 && soloGhostUses[2] > 0) {
          soloGhostUses[2] -= 1;
          soloGhostCd[2] = 60.0;
          soloHypnoUntil = soloClock + 10.0;
          pushSoloNotice('Hypnotize cast (10s)!', 2.4);
        } else if (queuedAbility === 3 && soloGhostCd[3] <= 0) {
          soloGhostCd[3] = 12.0;
          const hit = raycastSolid(gState.x, gState.y + GHOST_EYE_HEIGHT, gState.z, lx, ly, lz, 20.0, localOpenDoors);
          const sounds: Array<'footsteps' | 'door' | 'whisper'> = ['footsteps', 'door', 'whisper'];
          const snd = sounds[soloLureCycle++ % sounds.length];
          horrorAudio.playSpatialLure(snd, 0, 0.75);
          soloEvents.push({ kind: 'hit_spark', id: `lure_${soloClock}`, x: hit.x, y: hit.y, z: hit.z, until: soloClock + 0.7 });
          pushSoloNotice(`Lure emitted: ${snd}`, 2.0);
        } else if (queuedAbility === 4 && soloGhostCd[4] <= 0) {
          soloGhostCd[4] = ANTIGRAV_COOLDOWN;
          antiGravTimer = ANTIGRAV_DURATION;
          pushSoloNotice('Anti-Gravity active! (Space rise, C/Ctrl descend)', 2.4);
        }
      }
      queuedAbility = null;
    }

    // Ghost primary weapon projectile fire in Solo!
    if (queuedFire) {
      queuedFire = false;
      if (activeRole === 'ghost' && soloWeaponCd <= 0) {
        soloWeaponCd = 1.8;
        const cp = Math.cos(pitch);
        const lx = -Math.sin(yaw) * cp, ly = Math.sin(pitch), lz = -Math.cos(yaw) * cp;
        soloProjectiles.push({
          id: `p_${soloClock}`,
          x: gState.x + lx * 0.65,
          y: gState.y + GHOST_EYE_HEIGHT + ly * 0.5 - 0.12,
          z: gState.z + lz * 0.65,
          vx: lx * 34, vy: ly * 34, vz: lz * 34,
          traveled: 0,
        });
      }
    }

    // Step solo projectiles
    const nextProjs: SoloProj[] = [];
    for (const pr of soloProjectiles) {
      const sx = pr.vx * dt, sy = pr.vy * dt, sz = pr.vz * dt;
      pr.x += sx; pr.y += sy; pr.z += sz;
      pr.traveled += Math.hypot(sx, sy, sz);
      if (pr.traveled >= 26 || isPointBlockedBySolid(pr.x, pr.y, pr.z, localOpenDoors)) {
        soloEvents.push({ kind: 'hit_spark', id: `hk_${soloClock}_${pr.id}`, x: pr.x, y: pr.y, z: pr.z, until: soloClock + 0.35 });
      } else {
        nextProjs.push(pr);
      }
    }
    soloProjectiles = nextProjs;

    // Step Survivor (walks slowly toward Ghost if hypnotized in Solo!)
    if (!localHiddenSpotId) {
      let smx = activeRole === 'survivor' ? moveX : 0;
      let smz = activeRole === 'survivor' ? moveZ : 0;
      let sSpd = sprint ? 6.8 : SURVIVOR_BASE_SPEED;
      if (soloHypnoUntil > soloClock) {
        const dx = gState.x - sState.x, dz = gState.z - sState.z;
        const d = Math.hypot(dx, dz) || 1;
        smx = dx / d; smz = dz / d; sSpd = 2.6;
      }
      stepCharacterPhysics(sState, smx, 0, smz, sSpd, SURVIVOR_RADIUS, dt, false, localOpenDoors);
    }
    survivor.position.set(sState.x, sState.y, sState.z);
    if (activeRole === 'survivor') {
      soloSurvivorYaw = yaw;
    } else if (soloHypnoUntil > soloClock) {
      const dx = gState.x - sState.x, dz = gState.z - sState.z;
      if (Math.hypot(dx, dz) > 0.05) soloSurvivorYaw = Math.atan2(-dx, -dz);
    }
    survivor.rotation.y = yawToModelRotationY(soloSurvivorYaw);
    survivor.scale.set(1, 1, 1);
    if (localHiddenSpotId) occupiedSpots.add(localHiddenSpotId);

    isWallPhasing = activeRole === 'ghost' && soloWallPhaseUntil > soloClock;
    stepCharacterPhysics(
      gState,
      activeRole === 'ghost' ? moveX : 0,
      activeRole === 'ghost' && antiGravTimer > 0 ? moveY : 0,
      activeRole === 'ghost' ? moveZ : 0,
      sprint ? 9.6 : GHOST_BASE_SPEED,
      GHOST_RADIUS,
      dt,
      antiGravTimer > 0,
      localOpenDoors,
      isWallPhasing
    );
    ghost.position.set(gState.x, gState.y, gState.z);
    if (activeRole === 'ghost' && moveLen > 0.05) ghost.rotation.y = Math.atan2(moveX, moveZ);
    if (activeRole === 'ghost') soloGhostYaw = yaw;
    ghost.rotation.y = yawToModelRotationY(soloGhostYaw);
    ghost.scale.set(1, 1, 1);
    const soloFlashHit =
      activeRole === 'survivor' &&
      !localHiddenSpotId &&
      Math.hypot(gState.x - sState.x, gState.z - sState.z) < 20 &&
      ((gState.x - sState.x) * forwardX + (gState.z - sState.z) * forwardZ) /
        Math.max(0.01, Math.hypot(gState.x - sState.x, gState.z - sState.z)) >
        0.88;
    ghostRig.updateAnimation(
      activeRole === 'ghost' ? moveLen * GHOST_BASE_SPEED : 0,
      timeSec,
      activeRole === 'survivor' ? survivor.position : null,
      soloFlashHit
    );
    const soloHealOn = soloHealPulseUntil > soloClock;
    updateHealedAuraFor('solo_medic', soloHealOn && activeRole !== 'survivor', sState.x, sState.y, sState.z, timeSec);
    survivorRig.updateAnimation(
      activeRole === 'survivor' && !localHiddenSpotId ? moveLen * SURVIVOR_BASE_SPEED : 0,
      timeSec,
      {
        targetPos: soloSurvivorRigKind === 'tracker' ? ghost.position : null,
        healActive: soloSurvivorRigKind === 'medic' && soloHealOn,
        radarActive: soloSurvivorRigKind === 'tracker' && soloSurvRadarPulseUntil > soloClock,
        invisibleActive: soloSurvivorRigKind === 'veil' && soloHealOn,
        freezeActive: soloSurvivorRigKind === 'warden' && soloHealOn,
      }
    );

    survivor.visible = activeRole !== 'survivor' && !localHiddenSpotId;
    ghost.visible = activeRole === 'survivor';
    survivor.visible = !localHiddenSpotId && (activeRole !== 'survivor' || thirdPersonChase);
    ghost.visible = activeRole === 'survivor' || thirdPersonChase;
    ghostWorldPos = ghost.position;
    ghostAntiGravNow = antiGravTimer > 0;
    viewerHasKey = soloHasKey;

    viewerX = activeRole === 'survivor' ? sState.x : gState.x;
    viewerY = activeRole === 'survivor' ? sState.y : gState.y;
    viewerZ = activeRole === 'survivor' ? sState.z : gState.z;
    if (thirdPersonChase && !localHiddenSpotId) {
      chaseTarget = { x: viewerX, y: viewerY, z: viewerZ, yaw };
    }
    viewerMoving = moveLen > 0.05;
    flashlightEnabled = activeRole === 'survivor' && !localHiddenSpotId;
    distToGhost = survivor.position.distanceTo(ghost.position);

    if (activeRole === 'survivor') {
      hpWrap.style.display = 'flex';
      hpLabel.textContent = 'HP 100/100';
      hpFill.style.width = '100%';
      hpFill.style.background = '#10b981';
      keyBadge.textContent = soloHasKey ? 'KEY: HELD' : 'KEY: —';
      keyBadge.style.color = soloHasKey ? '#fbbf24' : '#64748b';
      radarCanvas.style.display = 'block';
      drawTrackerRadar(viewerX, viewerY, viewerZ, yaw, ghostWorldPos, soloSurvRadarPulseUntil > soloClock ? 28 : 16, timeSec);
    } else {
      hpWrap.style.display = 'none';
      radarCanvas.style.display = 'none';
    }

    viewerPosVec.set(viewerX, viewerY, viewerZ);
    arena.updateGameObjects(
      timeSec,
      soloClock,
      viewerPosVec,
      soloHasKey,
      KEY_SPAWNS.map((k) => ({ ...k, pickedUpBy: soloPickedKeys.has(k.id) ? 'solo' : null })),
      ESCAPE_DOOR_DEFS.map((d) => ({ ...d, unlocked: soloUnlockedDoors.has(d.id) })),
      soloProjectiles.map(({ traveled: _t, ...p }) => p),
      soloEvents
    );
  }

  // Update arena doors, lights, cobwebs, wisps, hiding spots
  const activeOpenDoors = online ? remoteOpenDoors : localOpenDoors;
  viewerPosVec.set(viewerX, viewerY, viewerZ);
  arena.update(dt, timeSec, viewerPosVec, ghostWorldPos, ghostAntiGravNow, openedSpotId, occupiedSpots, activeOpenDoors, role === 'ghost');

  // Ghost weapon viewmodel + reticle
  const showGhostWeapon = role === 'ghost' && (!online || me?.status !== 'DEAD');
  // Ghost weapon viewmodel + reticle (only in first-person)
  const showGhostWeapon = role === 'ghost' && !chaseTarget && (!online || me?.status !== 'DEAD');
  weaponGroup.visible = showGhostWeapon;
  reticle.style.display = showGhostWeapon && document.pointerLockElement === renderer.domElement ? 'block' : 'none';
  if (showGhostWeapon) {
    if (weaponSwingTimer > 0) weaponSwingTimer = Math.max(0, weaponSwingTimer - dt);
    const swing = Math.sin((weaponSwingTimer / 0.28) * Math.PI);
    weaponGroup.position.set(0.42 - swing * 0.14, -0.34 + Math.sin(timeSec * 3.0) * 0.015, -0.62 - swing * 0.16);
    weaponGroup.rotation.set(swing * 0.55, swing * 0.22, 0);
  }

  // Camera & Hiding Slats
  // Camera & Hiding Slats (single forward/yaw convention + stair slope pitch + backside chase view)
  const activeSpot = getCurrentHiddenSpot();
  updateHideOverlay(activeSpot);
  const cosPitch = Math.cos(pitch);
  const floatingNow = role === 'ghost' && ghostAntiGravNow;
  const targetStairPitch =
    !activeSpot && !floatingNow
      ? getStairSlopePitch(viewerX, viewerY, viewerZ, forwardX, forwardZ)
      : 0;
  smoothedStairPitch = THREE.MathUtils.lerp(smoothedStairPitch, targetStairPitch, Math.min(1, dt * 7.5));
  const effectivePitch = THREE.MathUtils.clamp(pitch + smoothedStairPitch, -1.25, 1.25);
  const cosPitch = Math.cos(effectivePitch);
  const lookX = -Math.sin(yaw) * cosPitch;
  const lookY = Math.sin(effectivePitch);
  const lookZ = -Math.cos(yaw) * cosPitch;

  if (activeSpot) {
    const viewYaw = activeSpot.yaw + hiddenYawOffset;
    const fx = -Math.sin(viewYaw), fz = -Math.cos(viewYaw);
    if (currentFov !== 58) { currentFov = 58; camera.fov = 58; camera.updateProjectionMatrix(); }
    camera.position.set(activeSpot.insideX, activeSpot.insideY + (activeSpot.type === 'under_bed' ? 0.56 : 1.54), activeSpot.insideZ);
    camera.lookAt(camera.position.x + fx * Math.cos(pitch) * 10, camera.position.y + Math.sin(pitch) * 10, camera.position.z + fz * Math.cos(pitch) * 10);
    flashlight.intensity = 10;
    flashlight.position.copy(camera.position);
    flashlight.target.position.set(camera.position.x + fx * 6, camera.position.y - 0.5, camera.position.z + fz * 6);
    playerGlow.intensity = 0.8;
  } else {
    const eyeH = role === 'survivor' ? SURVIVOR_EYE_HEIGHT : GHOST_EYE_HEIGHT;
    const floatingNow = role === 'ghost' && ghostAntiGravNow;
    const bob = viewerMoving ? Math.sin(now * 0.013) * 0.055 : 0;
    const bob = floatingNow
      ? Math.sin(timeSec * 3.2) * 0.055
      : viewerMoving
        ? Math.sin(now * 0.013) * 0.055
        : 0;
    const targetFov = floatingNow ? 82 : 74;
    if (currentFov !== targetFov) { currentFov = targetFov; camera.fov = targetFov; camera.updateProjectionMatrix(); }
    camera.position.set(viewerX, viewerY + eyeH + bob, viewerZ);
    camera.lookAt(camera.position.x - Math.sin(yaw) * cosPitch * 10, camera.position.y + Math.sin(pitch) * 10, camera.position.z - Math.cos(yaw) * cosPitch * 10);

    if (chaseTarget) {
      // Backside over-shoulder / spectator / Anti-Gravity chase camera clamped against walls & ceilings
      const tFx = -Math.sin(chaseTarget.yaw);
      const tFz = -Math.cos(chaseTarget.yaw);
      const anchorX = chaseTarget.x;
      const anchorY = chaseTarget.y + 1.48 + (floatingNow ? bob * 0.5 : 0);
      const anchorZ = chaseTarget.z;
      const followDist = 3.2;
      const followUp = 0.72 + (effectivePitch < 0 ? -effectivePitch * 0.55 : 0);
      const rawDirX = -tFx * followDist;
      const rawDirY = followUp;
      const rawDirZ = -tFz * followDist;
      const totalDist = Math.hypot(rawDirX, rawDirY, rawDirZ);
      const hit = raycastSolid(
        anchorX,
        anchorY,
        anchorZ,
        rawDirX / totalDist,
        rawDirY / totalDist,
        rawDirZ / totalDist,
        totalDist,
        activeOpenDoors
      );
      const dx = hit.x - anchorX;
      const dy = hit.y - anchorY;
      const dz = hit.z - anchorZ;
      const hitDist = Math.hypot(dx, dy, dz);
      const safeDist = Math.max(0.55, hitDist - 0.35);
      const inv = hitDist > 1e-4 ? safeDist / hitDist : 0;
      camera.position.set(anchorX + dx * inv, anchorY + dy * inv, anchorZ + dz * inv);
      camera.lookAt(
        anchorX + tFx * 2.6,
        anchorY - 0.1 + Math.sin(effectivePitch) * 2.6,
        anchorZ + tFz * 2.6
      );
    } else {
      // Strict first-person eye camera with local rig hidden so nothing blocks the lens
      camera.position.set(viewerX, viewerY + eyeH + bob, viewerZ);
      camera.lookAt(camera.position.x + lookX * 10, camera.position.y + lookY * 10, camera.position.z + lookZ * 10);
    }

    if (role === 'survivor') {
      // Dark oppressive horror lighting for Survivors (rely on flashlight!)
      ambient.color.setHex(0x1f302e);
      ambient.intensity = 0.25;
      hemi.color.setHex(0x52736e);
      hemi.groundColor.setHex(0x101310);
      hemi.intensity = 0.44;
      ghostFog.color.setHex(0x0b1514);
      ghostFog.density = 0.046;
      renderer.toneMappingExposure = 1.06;

      flashlight.position.copy(camera.position);
      flashlight.target.position.set(camera.position.x - Math.sin(yaw) * cosPitch * 12, camera.position.y + Math.sin(pitch) * 12, camera.position.z - Math.cos(yaw) * cosPitch * 12);
      flashlight.position.set(viewerX, viewerY + eyeH + bob, viewerZ);
      flashlight.target.position.set(viewerX + lookX * 12, viewerY + eyeH + bob + lookY * 12, viewerZ + lookZ * 12);
      flashlight.intensity = flashlightEnabled ? 165 + Math.sin(now * 0.031) * 12 : 0;
      playerGlow.color.setHex(0x9ec4be);
      playerGlow.position.set(viewerX, viewerY + 1.45, viewerZ);
      playerGlow.intensity = flashlightEnabled ? 3.2 : 0.7;
      playerGlow.distance = 5.2;
      playerGlow.decay = 1.9;
    } else {
      // Crisp eerie hunter night-vision for Ghost so every room, door & stair is clearly visible!
      ambient.color.setHex(0x7c8a96);
      ambient.intensity = isWallPhasing ? 1.55 : 1.2;
      hemi.color.setHex(0xb8c8d4);
      hemi.groundColor.setHex(0x3a2a30);
      hemi.intensity = 1.4;
      ghostFog.color.setHex(isFrozen ? 0x0d1f2d : isWallPhasing ? 0x1a1228 : 0x14171c);
      ghostFog.density = 0.017;
      renderer.toneMappingExposure = 1.3;

      flashlight.intensity = 0;
      playerGlow.color.setHex(isFrozen ? 0x7dd3fc : isWallPhasing ? 0xd8b4fe : ghostAntiGravNow ? 0xc084fc : 0xe8d8e0);
      playerGlow.position.set(viewerX, viewerY + 1.8, viewerZ);
      playerGlow.intensity = 22;
      playerGlow.distance = 28;
      playerGlow.decay = 1.0;
    }
  }

  // Audio hum + Status Vignettes
  const humStrength = ghostAntiGravNow && (role === 'ghost' || distToGhost < 14) ? Math.max(0.18, 1 - distToGhost / 14) : 0;
  horrorAudio.setAntiGravHum(humStrength, timeSec);

  let nextVig = '0';
  if (isFrozen) nextVig = 'ice';
  else if (isHypnotized) nextVig = 'hypno';
  else if (isWallPhasing) nextVig = 'phase';
  else if (isInvisible) nextVig = 'veil';
  else if (role === 'ghost' && ghostAntiGravNow) nextVig = 'ag';
  else if (humStrength > 0.15) nextVig = 'ag_near';

  if (nextVig !== lastVignetteCss) {
    lastVignetteCss = nextVig;
    if (nextVig === '0') { statusVignette.style.opacity = '0'; }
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

  // Server / Solo Notice Banner (with emerald HUD heal confirmation!)
  const healedMeOnline = Boolean(online && me && latestRoom && latestRoom.healPulseUntil > serverTime && latestRoom.lastHealedIds.includes(me.id));
  const nextNotice = healedMeOnline
    ? 'HEALED +35 HP! (Medic Aura)'
    : online
      ? (latestRoom?.notice ?? '')
      : (soloClock < soloNoticeUntil ? soloNotice : '');
  if (nextNotice !== lastNoticeText) {
    lastNoticeText = nextNotice;
    if (nextNotice) {
      noticeBanner.style.display = 'block';
      noticeBanner.textContent = nextNotice;
      noticeBanner.style.borderColor = healedMeOnline || soloHealPulseUntil > soloClock ? '#34d399' : '#f59e0b';
      noticeBanner.style.color = healedMeOnline || soloHealPulseUntil > soloClock ? '#a7f3d0' : '#fde68a';
    } else {
      noticeBanner.style.display = 'none';
    }
  }

  // Interactive [F] Prompt
  let nextPromptText = '';
  if (activeSpot) {
    nextPromptText = `HIDDEN (${activeSpot.label}) — [F] Exit`;
  } else if (role === 'survivor') {
    const nearKey = online
      ? latestRoom?.keys.find((k) => !k.pickedUpBy && Math.abs(viewerY - k.y) < 1.8 && Math.hypot(viewerX - k.x, viewerZ - k.z) <= KEY_INTERACT_RANGE)
      : KEY_SPAWNS.find((k) => !soloPickedKeys.has(k.id) && Math.abs(viewerY - k.y) < 1.8 && Math.hypot(viewerX - k.x, viewerZ - k.z) <= KEY_INTERACT_RANGE);
    const nearEsc = online
      ? latestRoom?.escapeDoors.find((d) => Math.abs(viewerY - d.y) < 1.8 && Math.hypot(viewerX - d.x, viewerZ - d.z) <= ESCAPE_INTERACT_RANGE)
      : ESCAPE_DOOR_DEFS.map((d) => ({ ...d, unlocked: soloUnlockedDoors.has(d.id) })).find((d) => Math.abs(viewerY - d.y) < 1.8 && Math.hypot(viewerX - d.x, viewerZ - d.z) <= ESCAPE_INTERACT_RANGE);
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

  // Top-left HUD
  const floorNum = getFloorFromY(viewerY);
  const classTag = online && me?.role === 'survivor' && me.survivorClass ? ` [${me.survivorClass.toUpperCase()}]` : '';
  const stateTag = isFrozen ? ' [FROZEN]' : isHypnotized ? ' [HYPNOTIZED]' : isInvisible ? ' [INVISIBLE]' : isWallPhasing ? ' [WALL PHASE]' : activeSpot ? ' [HIDDEN]' : '';
  const nextHudText =
    `${online ? 'ONLINE 4v1' : 'SOLO EXPLORE (Tab: switch)'} • ${FLOOR_NAMES[floorNum]} (y=${viewerY.toFixed(1)}m)\n` +
    `Role: ${role.toUpperCase()}${classTag}${stateTag}`;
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

  if (role === 'survivor') {
    const sClass = online && me?.survivorClass ? me.survivorClass : soloSurvivorRigKind;
    const cd0 = online && me ? me.cooldowns[0] : soloSurvRadarCd;
    const u0 = online && me ? me.usesLeft[0] : -1;
    const clsName = sClass === 'tracker' ? 'RADAR' : sClass === 'medic' ? 'HEAL' : sClass === 'veil' ? 'VEIL' : 'FREEZE';
    nextAbilityHtml =
      card(`[E] ${clsName}`, cd0, u0, isInvisible || (sClass === 'medic' && (online ? Boolean(latestRoom && latestRoom.healPulseUntil > serverTime) : soloHealPulseUntil > soloClock)), '#2dd4bf') +
      `<div style="padding:6px 10px;border-radius:6px;background:rgba(6,12,12,.86);border:1px solid #334155">[F] INTERACT</div>`;
  } else {
    const cd = online && me ? me.cooldowns : soloGhostCd;
    const ul = online && me ? me.usesLeft : soloGhostUses;
    nextAbilityHtml =
      card('[1] TP', cd[0], ul[0], false, '#a855f7') +
      card('[2] PHASE', cd[1], ul[1], isWallPhasing, '#c084fc') +
      card('[3] HYPNO', cd[2], ul[2], false, '#e879f9') +
      card('[4] LURE', cd[3], -1, false, '#94a3b8') +
      card('[Q/RMB] AG', cd[4], -1, ghostAntiGravNow, '#f43f5e') +
      card('[LMB] FIRE', online && me ? me.weaponCooldown : soloWeaponCd, -1, false, '#fb7185');
  }
  if (nextAbilityHtml !== lastAbilityHtml) {
    lastAbilityHtml = nextAbilityHtml;
    abilityBar.innerHTML = nextAbilityHtml;
  }

  renderer.render(scene, camera);
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

requestAnimationFrame(animate);
