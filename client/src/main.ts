import * as THREE from 'three';
import { buildArena, resolveCircleCollisions } from './arena';
import { type AbilitySlot, tickCooldowns, tryTrigger } from './abilities';
import { createPlushGhostRig, createSurvivorRig } from './characters';
import { MatchClient } from './net';
import type { RoomSnapshot } from '../../shared/protocol';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0e14);
scene.fog = new THREE.FogExp2(0x0b0e14, 0.024);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
document.body.style.margin = '0';
document.body.style.overflow = 'hidden';
document.body.appendChild(renderer.domElement);

const camera = new THREE.PerspectiveCamera(
  60,
  window.innerWidth / window.innerHeight,
  0.1,
  120
);

let yaw = 0;
let pitch = 0;
const sensitivity = 0.0024;

renderer.domElement.addEventListener('click', () => {
  if (renderer.domElement.requestPointerLock) {
    renderer.domElement.requestPointerLock();
  }
});

window.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement === renderer.domElement) {
    yaw -= e.movementX * sensitivity;
    pitch = Math.max(-1.1, Math.min(1.1, pitch - e.movementY * sensitivity));
  }
});

scene.add(new THREE.AmbientLight(0x1b2230, 0.55));
const hemi = new THREE.HemisphereLight(0x6b7c93, 0x1a1d24, 1.35);
scene.add(hemi);
const walls = buildArena(scene);

// Survivor (WASD + E for flare)
const survivorRig = createSurvivorRig();
const survivor = survivorRig.group;
survivor.position.set(-5, 0, 4);
scene.add(survivor);
const playerGlow = new THREE.PointLight(0x8ab4f8, 12, 9, 1.5);
scene.add(playerGlow);

const flashlight = new THREE.SpotLight(0xfff4dc, 180, 42, Math.PI / 4.2, 0.65, 1.1);
flashlight.castShadow = true;
scene.add(flashlight);
scene.add(flashlight.target);

// Ghost (Arrow keys + Space for dash)
const ghostRig = createPlushGhostRig();
const ghost = ghostRig.group;
ghost.position.set(7, 0, -5);
scene.add(ghost);

const remoteRigs = new Map<string, { rig: ReturnType<typeof createSurvivorRig>; role: 'survivor' | 'ghost' }>();
let latestRoom: RoomSnapshot | null = null;
const lobby = document.createElement('div');
lobby.style.cssText = 'position:fixed;inset:0;display:grid;place-items:center;background:rgba(3,5,10,.82);z-index:5;color:#e5e7eb;font:14px monospace;';
lobby.innerHTML = `
  <form id="createJoin" style="display:grid;gap:8px;width:280px;background:#111827;padding:20px;border:1px solid #374151;border-radius:10px">
    <strong>HORROR 4v1</strong>
    <input name="name" placeholder="Your name" maxlength="16" required>
    <input name="code" placeholder="Room code (join)">
    <select name="role"><option value="survivor">Survivor</option><option value="ghost">Ghost</option></select>
    <select name="ghostId"><option value="plush_doll">Plush doll</option><option value="wraith">Wraith</option></select>
    <button type="submit" name="action" value="create">Create room</button>
    <button type="submit" name="action" value="join">Join room</button>
    <small id="connectionStatus" role="status">Connecting to the game server…</small>
    <small id="roomStatus" role="status"></small>
    <button type="button" id="retry" style="display:none">Wake Server / Reconnect</button>
  </form>
  <section id="roomView" style="display:none;gap:10px;width:300px;background:#111827;padding:20px;border:1px solid #374151;border-radius:10px">
    <strong>ROOM LOBBY</strong>
    <span>Room code: <b id="roomCode"></b></span>
    <small id="playerCount"></small>
    <ul id="playerList" style="margin:0;padding-left:20px"></ul>
    <small id="roomConnectionStatus" role="status"></small>
    <button type="button" id="start">Start Match</button>
    <button type="button" id="retryRoom" style="display:none">Wake Server / Reconnect</button>
  </section>`;
document.body.appendChild(lobby);
const createJoin = lobby.querySelector('#createJoin') as HTMLFormElement;
const roomView = lobby.querySelector('#roomView') as HTMLElement;
const connectionStatus = lobby.querySelector('#connectionStatus') as HTMLElement;
const roomConnectionStatus = lobby.querySelector('#roomConnectionStatus') as HTMLElement;
const retryButtons = [lobby.querySelector('#retry'), lobby.querySelector('#retryRoom')] as HTMLButtonElement[];
const submitButtons = [...createJoin.querySelectorAll('button[type="submit"]')] as HTMLButtonElement[];
const startButton = lobby.querySelector('#start') as HTMLButtonElement;
let connected = false;
let network: MatchClient;
const retry = () => network.reconnect();
retryButtons.forEach((button) => button.addEventListener('click', retry));
createJoin.addEventListener('submit', (event) => {
  event.preventDefault();
  const data = new FormData(createJoin);
  const role = data.get('role') as 'survivor' | 'ghost';
  const ghostId = data.get('ghostId') as 'plush_doll' | 'wraith';
  const action = (event.submitter as HTMLButtonElement | null)?.value ?? 'create';
  if (action === 'create') network.createRoom(String(data.get('name')), role, ghostId);
  else network.joinRoom(String(data.get('code')), String(data.get('name')), role, ghostId);
});
startButton.addEventListener('click', () => network.startMatch());

network = new MatchClient(
  import.meta.env.VITE_WS_URL
    ?? import.meta.env.VITE_SERVER_URL
    ?? 'wss://escape-room-4.onrender.com',
  (room) => {
    latestRoom = room;
    createJoin.style.display = 'none';
    roomView.style.display = 'grid';
    (lobby.querySelector('#roomCode') as HTMLElement).textContent = room.code;
    (lobby.querySelector('#playerCount') as HTMLElement).textContent = `${room.players.length}/5 players connected`;
    const playerList = lobby.querySelector('#playerList') as HTMLUListElement;
    playerList.replaceChildren(...room.players.map((player) => {
      const item = document.createElement('li');
      item.textContent = `${player.name} — ${player.role}${player.id === room.hostId ? ' (Host)' : ''}`;
      return item;
    }));
    startButton.style.display = room.hostId === network.playerId ? 'block' : 'none';
    startButton.disabled = !connected;
  },
  (state, message) => {
    connected = state === 'connected';
    connectionStatus.textContent = message;
    roomConnectionStatus.textContent = message;
    submitButtons.forEach((button) => { button.disabled = !connected; });
    startButton.disabled = !connected;
    retryButtons.forEach((button) => { button.style.display = state === 'disconnected' ? 'block' : 'none'; });
  },
  (message) => {
    connectionStatus.textContent = message;
    roomConnectionStatus.textContent = message;
  },
);

// HUD overlay
const hud = document.createElement('div');
hud.style.cssText =
  'position:fixed;top:12px;left:12px;color:#e5e7eb;font:13px/1.4 monospace;background:rgba(0,0,0,.65);padding:10px 12px;border-radius:6px;';
document.body.appendChild(hud);

const keys = new Set<string>();
window.addEventListener('keydown', (e) => keys.add(e.code));
window.addEventListener('keyup', (e) => keys.delete(e.code));

let activeRole: 'survivor' | 'ghost' = 'survivor';
const flareSlot: AbilitySlot = { id: 'survivor_flare', cooldownSec: 8, remainingSec: 0 };
const dashSlot: AbilitySlot = { id: 'ghost_dash', cooldownSec: 5, remainingSec: 0 };

let flareTimer = 0;
let dashTimer = 0;
const ghostDir = new THREE.Vector3(0, 0, 1);

const flareLight = new THREE.PointLight(0xff5a2a, 0, 16, 1.8);
scene.add(flareLight);

let lastTime = performance.now();

function animate(now: number): void {
  requestAnimationFrame(animate);
  const dt = Math.min((now - lastTime) / 1000, 0.05);
  lastTime = now;

  if (latestRoom) {
    const seen = new Set<string>();
    for (const p of latestRoom.players) {
      seen.add(p.id);
      if (p.id === network.playerId) continue;
      let entry = remoteRigs.get(p.id);
      if (!entry) { const rig = p.role === 'ghost' ? createPlushGhostRig() : createSurvivorRig(); scene.add(rig.group); entry = { rig, role: p.role }; remoteRigs.set(p.id, entry); }
      entry.rig.group.position.lerp(new THREE.Vector3(p.x, p.y, p.z), 0.35);
      entry.rig.group.rotation.y = THREE.MathUtils.lerp(entry.rig.group.rotation.y, p.yaw, 0.35);
      entry.rig.group.visible = latestRoom.phase !== 'IN_MATCH' || p.status === 'ALIVE';
      entry.rig.updateAnimation(0, now / 1000);
    }
    for (const [id, entry] of remoteRigs) if (!seen.has(id)) { scene.remove(entry.rig.group); remoteRigs.delete(id); }
    const me = latestRoom.players.find(p => p.id === network.playerId);
    if (me) { lobby.style.display = latestRoom.phase === 'LOBBY' ? 'grid' : 'none'; survivor.visible = me.role !== 'survivor' || latestRoom.phase !== 'IN_MATCH'; ghost.visible = me.role !== 'ghost' || latestRoom.phase !== 'IN_MATCH'; }
    network.sendInput({ moveX: 0, moveZ: 0, yaw, sprint: keys.has('ShiftLeft'), abilitySlot: keys.has('KeyE') ? 0 : keys.has('Space') ? 0 : null });
  }

  if (keys.has('Tab')) {
    keys.delete('Tab');
    activeRole = activeRole === 'survivor' ? 'ghost' : 'survivor';
    yaw = 0;
    pitch = 0;
  }

  tickCooldowns([flareSlot, dashSlot], dt);

  // Camera-relative movement for the active role. The inactive role keeps its
  // original local test controls so both characters remain easy to exercise.
  if (document.pointerLockElement !== renderer.domElement) {
    if (keys.has('KeyQ')) yaw += 2.2 * dt;
    if (keys.has('KeyR')) yaw -= 2.2 * dt;
  }
  const forwardX = -Math.sin(yaw);
  const forwardZ = -Math.cos(yaw);
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);

  let sMoveX: number;
  let sMoveZ: number;
  if (activeRole === 'survivor') {
    const inputForward = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
    const inputStrafe = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
    sMoveX = inputForward * forwardX + inputStrafe * rightX;
    sMoveZ = inputForward * forwardZ + inputStrafe * rightZ;
  } else {
    sMoveX = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
    sMoveZ = (keys.has('KeyS') ? 1 : 0) - (keys.has('KeyW') ? 1 : 0);
  }
  const sLen = Math.hypot(sMoveX, sMoveZ);
  if (sLen > 0) {
    sMoveX /= sLen;
    sMoveZ /= sLen;
    if (activeRole !== 'survivor') survivor.rotation.y = Math.atan2(sMoveX, sMoveZ);
    survivor.position.x += sMoveX * 5.2 * dt;
    survivor.position.z += sMoveZ * 5.2 * dt;
    resolveCircleCollisions(survivor.position, 0.55, walls);
  }

  if (keys.has('KeyE') && tryTrigger(flareSlot)) {
    flareTimer = 2.5;
  }
  if (flareTimer > 0) {
    flareTimer -= dt;
    flareLight.position.set(survivor.position.x, 2.2, survivor.position.z);
    flareLight.intensity = 22 * (flareTimer / 2.5);
  } else {
    flareLight.intensity = 0;
  }

  playerGlow.position.set(survivor.position.x, 2.0, survivor.position.z);

  // Flashlight follows the survivor's first-person eyes + subtle horror flicker
  const cosPitch = Math.cos(pitch);
  flashlight.position.set(survivor.position.x, survivor.position.y + 1.68, survivor.position.z);
  flashlight.target.position.set(
    survivor.position.x + forwardX * cosPitch * 10,
    survivor.position.y + 1.68 + Math.sin(pitch) * 10,
    survivor.position.z + forwardZ * cosPitch * 10
  );
  flashlight.intensity = 170 + Math.sin(now * 0.031) * 25;

  // Ghost movement: camera-relative when ghost is the active role, otherwise
  // retain the arrow-key local test controls.
  let gMoveX: number;
  let gMoveZ: number;
  if (activeRole === 'ghost') {
    const inputForward = (keys.has('ArrowUp') ? 1 : 0) - (keys.has('ArrowDown') ? 1 : 0);
    const inputStrafe = (keys.has('ArrowRight') ? 1 : 0) - (keys.has('ArrowLeft') ? 1 : 0);
    gMoveX = inputForward * forwardX + inputStrafe * rightX;
    gMoveZ = inputForward * forwardZ + inputStrafe * rightZ;
  } else {
    gMoveX = (keys.has('ArrowRight') ? 1 : 0) - (keys.has('ArrowLeft') ? 1 : 0);
    gMoveZ = (keys.has('ArrowDown') ? 1 : 0) - (keys.has('ArrowUp') ? 1 : 0);
  }
  const gLen = Math.hypot(gMoveX, gMoveZ);
  if (gLen > 0) {
    ghostDir.set(gMoveX / gLen, 0, gMoveZ / gLen);
    ghost.rotation.y = Math.atan2(ghostDir.x, ghostDir.z);
  }

  if (keys.has('Space') && tryTrigger(dashSlot)) {
    dashTimer = 0.32;
  }
  const ghostSpeed = dashTimer > 0 ? 15.5 : 5.8;
  if (dashTimer > 0) dashTimer -= dt;

  if (gLen > 0 || dashTimer > 0) {
    const dir = dashTimer > 0 ? ghostDir : new THREE.Vector3(gMoveX, 0, gMoveZ);
    ghost.position.x += dir.x * ghostSpeed * dt;
    ghost.position.z += dir.z * ghostSpeed * dt;
    resolveCircleCollisions(ghost.position, 0.6, walls);
  }

  const timeSec = now / 1000;
  survivorRig.updateAnimation(sLen * 5.2, timeSec);
  ghostRig.updateAnimation(gLen > 0 || dashTimer > 0 ? ghostSpeed : 0, timeSec);

  const isSurvivorView = activeRole === 'survivor';
  survivor.visible = !isSurvivorView;
  ghost.visible = isSurvivorView;

  const viewerPos = isSurvivorView ? survivor.position : ghost.position;
  const eyeHeight = isSurvivorView ? 1.68 : 1.92;
  const isMoving = sLen > 0.05 || (activeRole === 'ghost' && (gLen > 0.05 || dashTimer > 0));
  const bob = isMoving ? Math.sin(now * 0.014) * 0.06 : 0;

  camera.fov = 75;
  camera.updateProjectionMatrix();
  camera.position.set(viewerPos.x, viewerPos.y + eyeHeight + bob, viewerPos.z);

  const lookDist = 10;
  const targetX = camera.position.x - Math.sin(yaw) * cosPitch * lookDist;
  const targetY = camera.position.y + Math.sin(pitch) * lookDist;
  const targetZ = camera.position.z - Math.cos(yaw) * cosPitch * lookDist;
  camera.lookAt(targetX, targetY, targetZ);

  const dist = survivor.position.distanceTo(ghost.position);
  hud.textContent =
    `Role Cam: ${activeRole.toUpperCase()} (Tab) | Dist: ${dist.toFixed(1)}m\n` +
    `Survivor [WASD]: Flare [E] ${flareSlot.remainingSec.toFixed(1)}s\n` +
    `Ghost [Arrows]: Dash [Space] ${dashSlot.remainingSec.toFixed(1)}s`;

  renderer.render(scene, camera);
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

requestAnimationFrame(animate);
