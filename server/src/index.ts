import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import crypto from 'node:crypto';
import type {
  AbilityEligibility,
  AbilityFeedback,
  ClientMessage,
  DecoyReplica,
  DeathRemains,
  DroppedKeyPos,
  EscapeDoorSnapshot,
  EscapeMode,
  GhostId,
  HighPriorityEvent,
  KeySnapshot,
  MatchOutcome,
  MatchPhase,
  PlayerInput,
  PlayerSnapshot,
  ProjectileSnapshot,
  Role,
  RoomSnapshot,
  ServerMessage,
  SurvivorClass,
  WorldEvent,
} from '../../shared/protocol.js';
import {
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
  MAX_GHOST_Y,
  SURVIVOR_BASE_SPEED,
  SURVIVOR_EYE_HEIGHT,
  SURVIVOR_RADIUS,
  SURVIVOR_SPAWNS,
  findNearestDoor,
  findNearestHidingSpot,
  getFloorFromY,
  getSupportHeight,
  hasLineOfSight,
  isPointBlockedBySolid,
  resolveWallCollisions,
  stepCharacterPhysics,
  unstickEntityFromDoorAndWalls,
} from '../../shared/map.js';

const port = Number(process.env.PORT ?? 8080);
const dt = 1 / 20;
const MIN_PLAYERS_TO_START = 2;
const MAX_PLAYERS = 5;
const SURVIVOR_MAX_HP = 100;
const KNIFE_DAMAGE = 25;         // Exact 4-hit elimination: 100 -> 75 -> 50 -> 25 -> 0
const KNIFE_REACH = 2.6;         // Close-range melee reach
const KNIFE_COOLDOWN = 1.1;      // Per-swing cooldown prevents mashing
const KNIFE_MIN_DOT = 0.35;      // Forward facing/cone check
const HIT_INVULN_TIME = 0.45;    // Brief post-hit invulnerability/recoil
const MEDIC_HEAL_AMOUNT = 35;
const MEDIC_HEAL_RADIUS = 5.5;
const VEIL_NEAR_RANGE = 18.0;
const WARDEN_FREEZE_RANGE = 18.0;
const ESCAPE_MODE: EscapeMode = 'ALL_ALIVE_OR_TIMER'; // 'ALL_ALIVE_OR_TIMER' | 'ALL_ALIVE_STRICT'
const EXTRACTION_WINDOW_SEC = 28.0;
const GHOST_ID: GhostId = 'nun_phantom';
const SURVIVOR_CLASSES: SurvivorClass[] = ['tracker', 'medic', 'veil', 'warden'];
const GHOST_MAX_CHARGES_PER_MATCH = 2;
const TELEPORT_TELEGRAPH_SEC = 0.6;
const HYPNOTIZE_DURATION_SEC = 10.0;
const REPLICA_DURATION_MS = 120_000;
const REPLICA_COOLDOWN_SEC = 35.0;

const DEFAULT_ELIGIBILITY: AbilityEligibility = {
  eligible: false,
  reason: 'COOLDOWN',
  message: 'Unassigned',
};

type ServerProjectile = ProjectileSnapshot & {
  ownerId: string;
  traveled: number;
  maxDist: number;
  damage: number;
};

type Player = PlayerSnapshot & {
  ws: WebSocket;
  input: PlayerInput;
  vy: number;
  hit: number;
  antiGrav: number;
  pendingAbility: 0 | 1 | null;
  pendingFire: boolean;
  pendingInteract: boolean;
  pendingReplica: boolean;
  // Authoritative per-match lifetime charge counters (never regenerate during a match).
  teleportChargesLeft: number;
  hypnotizeChargesLeft: number;
  teleportTarget: { x: number; y: number; z: number } | null;
  replicaCooldown: number;
  replicaExpiresAt: number;
};

type Room = {
  code: string;
  hostId: string;
  phase: MatchPhase;
  tick: number;
  timeSec: number;
  countdown: number;
  winner: RoomSnapshot['winner'];
  openedSpotId: string | null;
  openedSpotTimer: number;
  openDoors: Set<string>;
  keys: KeySnapshot[];
  escapeDoors: EscapeDoorSnapshot[];
  lastKeySpawnId: string | null;
  lastEscapeDoorId: string | null;
  keyHolderId: string | null;
  droppedKey: DroppedKeyPos | null;
  doorUnlockedBy: string | null;
  escapedIds: string[];
  extractionEndsAt: number | null;
  matchOutcome: MatchOutcome;
  winReason: string | null;
  projectiles: ServerProjectile[];
  remains: DeathRemains[];
  events: WorldEvent[];
  healPulseUntil: number;
  lastHealedIds: string[];
  notice: string | null;
  noticeUntil: number;
  abilityFeedback: AbilityFeedback | null;
  recentGhostIds: string[];
  replicas: DecoyReplica[];
  players: Map<string, Player>;
  deleteTimer?: ReturnType<typeof setTimeout>;
};

const rooms = new Map<string, Room>();

const httpServer = http.createServer((_req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ ok: true, service: 'horror-4v1-ws', rooms: rooms.size }));
});

const wss = new WebSocketServer({ server: httpServer, perMessageDeflate: false });

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function emitEvent(r: Room, event: HighPriorityEvent, targetId?: string): void {
  const payload = JSON.stringify({ type: 'EVENT', event } satisfies ServerMessage);
  for (const p of r.players.values()) {
    if (targetId && p.id !== targetId) continue;
    if (p.ws.readyState === WebSocket.OPEN) p.ws.send(payload);
  }
}

const blankInput = (): PlayerInput => ({
  moveX: 0,
  moveY: 0,
  moveZ: 0,
  yaw: 0,
  pitch: 0,
  sprint: false,
  abilitySlot: null,
  abilityTargetId: null,
  castReplica: false,
  fire: false,
  interact: false,
});

function genCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c = '';
  for (let i = 0; i < 4; i++) c += chars[crypto.randomInt(chars.length)];
  return rooms.has(c) ? genCode() : c;
}

function send(ws: WebSocket, msg: ServerMessage) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function pushNotice(r: Room, text: string, duration = 2.8) {
  r.notice = text;
  r.noticeUntil = r.timeSec + duration;
}

/** Private per-player notification (only delivered to that player's WebSocket). */
function pushPlayerNotice(r: Room, p: Player, text: string, duration = 2.0) {
  p.privateNotice = text;
  p.privateNoticeUntil = r.timeSec + duration;
}

function setAbilityFeedback(
  r: Room,
  actorId: string,
  action: AbilityFeedback['action'],
  accepted: boolean,
  reason: string,
  message: string,
): void {
  r.abilityFeedback = {
    actorId,
    action,
    accepted,
    reason,
    message,
    at: Number(r.timeSec.toFixed(2)),
  };
  // Notify ONLY the player who tapped the ability — never broadcast to the whole room!
  if (!accepted) {
    const actor = r.players.get(actorId);
    if (actor) pushPlayerNotice(r, actor, message, 1.8);
  }
  emitEvent(r, { kind: 'ability_cast', actorId, ability: action, accepted }, actorId);
}

function syncGhostLifetimeCharges(p: Player): void {
  p.teleportChargesLeft = Math.max(0, Math.min(GHOST_MAX_CHARGES_PER_MATCH, p.teleportChargesLeft));
  p.hypnotizeChargesLeft = Math.max(0, Math.min(GHOST_MAX_CHARGES_PER_MATCH, p.hypnotizeChargesLeft));
  p.usesLeft[0] = p.teleportChargesLeft;
  p.usesLeft[1] = p.hypnotizeChargesLeft;
  p.cooldowns[0] = 0;
  p.cooldowns[1] = 0;
}

function shuffle<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function initialUsesLeft(role: Role | null, sClass: SurvivorClass | null): [number, number, number, number, number] {
  if (role === 'ghost') {
    // [Survivor Teleport (2/match), Hypnotize Survivor (2/match), unused, unused, unused]
    return [2, 2, -1, -1, -1];
  }
  // Survivors: Slot 0 is class active ability
  if (sClass === 'veil' || sClass === 'warden') return [3, -1, -1, -1, -1];
  return [-1, -1, -1, -1, -1];
}

/** Selects exactly 1 Key & 1 Hidden Escape Door randomly (avoiding previous match's slots). */
function rollSingleKeyAndEscapeDoor(r: Room): void {
  const keyPool = KEY_SPAWNS.filter((k) => k.id !== r.lastKeySpawnId);
  const chosenKey = (keyPool.length > 0 ? keyPool : KEY_SPAWNS)[
    crypto.randomInt(keyPool.length > 0 ? keyPool.length : KEY_SPAWNS.length)
  ];
  r.lastKeySpawnId = chosenKey.id;
  r.keys = [{ ...chosenKey, pickedUpBy: null }];
  r.keyHolderId = null;
  r.droppedKey = null;

  const doorPool = ESCAPE_DOOR_DEFS.filter(
    (d) =>
      d.id !== r.lastEscapeDoorId &&
      (d.floor !== chosenKey.floor || Math.hypot(d.x - chosenKey.x, d.z - chosenKey.z) >= 5.0)
  );
  const safeDoorPool = doorPool.length > 0 ? doorPool : ESCAPE_DOOR_DEFS;
  const chosenDoor = safeDoorPool[crypto.randomInt(safeDoorPool.length)];
  r.lastEscapeDoorId = chosenDoor.id;
  r.escapeDoors = [{ ...chosenDoor, unlocked: false }];
  r.doorUnlockedBy = null;
  r.escapedIds = [];
  r.extractionEndsAt = null;
  r.matchOutcome = null;
  r.winReason = null;
}

function escapeSurvivor(r: Room, p: Player, ss: Player[]): void {
  if (p.status === 'ESCAPED' || p.status === 'DEAD') return;
  p.status = 'ESCAPED';
  p.flashlightOn = false;
  p.invisibleUntil = 0;
  p.hypnotizedUntil = 0;
  p.hiddenSpotId = null;
  if (!r.escapedIds.includes(p.id)) r.escapedIds.push(p.id);

  const aliveUnescaped = ss.filter((s) => s.status === 'ALIVE' || s.status === 'HIDDEN').length;
  if (aliveUnescaped > 0 && ESCAPE_MODE === 'ALL_ALIVE_OR_TIMER' && r.extractionEndsAt === null) {
    r.extractionEndsAt = Number((r.timeSec + EXTRACTION_WINDOW_SEC).toFixed(2));
    pushNotice(
      r,
      `${p.name} ESCAPED! ${aliveUnescaped} remaining — ${Math.round(EXTRACTION_WINDOW_SEC)}s exit window!`,
      4.5
    );
  } else if (aliveUnescaped > 0) {
    pushNotice(r, `${p.name} ESCAPED! (${r.escapedIds.length}/${ss.length} escaped)`, 3.0);
  }
  evaluateMatchOutcome(r, ss);
}

function evaluateMatchOutcome(r: Room, ss: Player[]): void {
  if (r.phase !== 'IN_MATCH' || ss.length === 0) return;
  const aliveCount = ss.filter((s) => s.status === 'ALIVE' || s.status === 'HIDDEN').length;
  const escapedCount = ss.filter((s) => s.status === 'ESCAPED').length;

  if (aliveCount === 0 && escapedCount === 0) {
    r.phase = 'END_SCREEN';
    r.winner = 'GHOST';
    r.matchOutcome = 'GHOST_WINS';
    r.winReason = 'All Survivors were eliminated.';
    pushNotice(r, 'All Survivors eliminated! GHOST WINS!', 8.0);
    return;
  }
  if (escapedCount >= 1 && aliveCount === 0) {
    r.phase = 'END_SCREEN';
    r.winner = 'SURVIVORS';
    r.matchOutcome = 'SURVIVORS_WIN';
    r.winReason = `${escapedCount}/${ss.length} Survivors escaped!`;
    pushNotice(r, `SURVIVORS WIN! (${escapedCount}/${ss.length} escaped)`, 8.0);
    return;
  }
  if (
    ESCAPE_MODE === 'ALL_ALIVE_OR_TIMER' &&
    escapedCount >= 1 &&
    r.extractionEndsAt !== null &&
    r.timeSec >= r.extractionEndsAt
  ) {
    const miaNames: string[] = [];
    for (const s of ss) {
      if (s.status === 'ALIVE' || s.status === 'HIDDEN') {
        s.status = 'DEAD';
        s.flashlightOn = false;
        miaNames.push(s.name);
      }
    }
    r.phase = 'END_SCREEN';
    r.winner = 'SURVIVORS';
    r.matchOutcome = 'SURVIVORS_WIN';
    r.winReason = miaNames.length
      ? `${escapedCount}/${ss.length} escaped • MIA: ${miaNames.join(', ')}`
      : `${escapedCount}/${ss.length} Survivors escaped!`;
    pushNotice(r, `SURVIVORS WIN! (${escapedCount}/${ss.length} escaped)`, 8.0);
  }
}

function spawnFor(role: Role | null, index: number) {
  return role === 'ghost' ? GHOST_SPAWN : SURVIVOR_SPAWNS[index % SURVIVOR_SPAWNS.length];
}

function assignRandomRolesAndKits(r: Room): void {
  const all = [...r.players.values()];
  if (all.length === 0) return;

  // Prune disconnected IDs from recentGhostIds
  r.recentGhostIds = r.recentGhostIds.filter((pid) => r.players.has(pid));

  // Fairness / anti-repeat: prefer players who haven't been Ghost recently
  let eligible = all.filter((p) => !r.recentGhostIds.includes(p.id));
  if (eligible.length === 0 && all.length > 1) {
    const lastGhostId = r.recentGhostIds[r.recentGhostIds.length - 1];
    eligible = all.filter((p) => p.id !== lastGhostId);
  }
  if (eligible.length === 0) eligible = all;

  const ghostPlayer = eligible[crypto.randomInt(eligible.length)];
  // Track recentGhostIds (most recent at end), capped to players.size - 1
  r.recentGhostIds = r.recentGhostIds.filter((pid) => pid !== ghostPlayer.id);
  r.recentGhostIds.push(ghostPlayer.id);
  const maxHistory = Math.max(1, all.length - 1);
  if (r.recentGhostIds.length > maxHistory) {
    r.recentGhostIds = r.recentGhostIds.slice(r.recentGhostIds.length - maxHistory);
  }

  ghostPlayer.role = 'ghost';
  ghostPlayer.ghostId = GHOST_ID;
  ghostPlayer.survivorClass = null;

  const survivors = shuffle(all.filter((p) => p.id !== ghostPlayer.id));
  const shuffledClasses = shuffle(SURVIVOR_CLASSES);
  survivors.forEach((s, idx) => {
    s.role = 'survivor';
    s.ghostId = null;
    s.survivorClass = shuffledClasses[idx % shuffledClasses.length];
  });
}

function createPlayer(id: string, ws: WebSocket, name: string, index: number): Player {
  const sp = SURVIVOR_SPAWNS[index % SURVIVOR_SPAWNS.length];
  return {
    id,
    ws,
    name: name.trim().slice(0, 16) || `Player_${id}`,
    role: null,
    ghostId: null,
    survivorClass: null,
    status: 'ALIVE',
    x: sp.x,
    y: sp.y,
    z: sp.z,
    vy: 0,
    yaw: sp.yaw,
    pitch: 0,
    hp: 100,
    maxHp: SURVIVOR_MAX_HP,
    stamina: 100,
    cooldowns: [0, 0, 0, 0, 0],
    usesLeft: [-1, -1, -1, -1, -1],
    maxChargesPerMatch: GHOST_MAX_CHARGES_PER_MATCH,
    weaponCooldown: 0,
    knifeSwingUntil: 0,
    abilityEligibility: { ...DEFAULT_ELIGIBILITY },
    canFreezeGhost: false,
    flareActive: false,
    dashActive: false,
    antiGravActive: false,
    antiGravTime: 0,
    hiddenSpotId: null,
    flashlightOn: false,
    hasKey: false,
    invisibleUntil: 0,
    frozenUntil: 0,
    hypnotizedUntil: 0,
    hypnotizedByX: 0,
    hypnotizedByY: 0,
    hypnotizedByZ: 0,
    wallPhaseUntil: 0,
    teleportPendingUntil: 0,
    radarPulseUntil: 0,
    replicaCooldown: 0,
    replicaExpiresAt: 0,
    privateNotice: null,
    privateNoticeUntil: 0,
    hit: 0,
    antiGrav: 0,
    pendingAbility: null,
    pendingFire: false,
    pendingInteract: false,
    pendingReplica: false,
    teleportChargesLeft: GHOST_MAX_CHARGES_PER_MATCH,
    hypnotizeChargesLeft: GHOST_MAX_CHARGES_PER_MATCH,
    teleportTarget: null,
    input: blankInput(),
  };
}

function snapshot(r: Room, recipientId?: string): RoomSnapshot {
  const maskLobby = r.phase === 'LOBBY';
  const recipient = recipientId ? r.players.get(recipientId) : null;
  const isGhostViewer = recipient?.role === 'ghost' && r.phase === 'IN_MATCH';
  const activeDoor = r.escapeDoors[0] ?? null;

  // Never leak exact coordinates of unfound key or locked hidden door to the Ghost!
  const visibleKeys = isGhostViewer ? [] : r.keys;
  const visibleEscapeDoors = isGhostViewer
    ? r.escapeDoors.filter((d) => d.unlocked)
    : r.escapeDoors;

  return {
    code: r.code,
    phase: r.phase,
    tick: r.tick,
    serverTime: Number(r.timeSec.toFixed(2)),
    hostId: r.hostId,
    winner: r.winner,
    openedSpotId: r.openedSpotId,
    openedSpotTimer: Number(r.openedSpotTimer.toFixed(2)),
    openDoors: [...r.openDoors],
    keys: visibleKeys,
    escapeDoors: visibleEscapeDoors,
    keyState: {
      pickedUp: Boolean(r.keyHolderId),
      holderId: r.keyHolderId,
      droppedAt: isGhostViewer ? null : r.droppedKey,
    },
    escapeDoor: {
      unlocked: Boolean(activeDoor?.unlocked),
      unlockedBy: r.doorUnlockedBy,
      escapedIds: r.escapedIds,
      extractionEndsAt: r.extractionEndsAt,
      matchOutcome: r.matchOutcome,
      winReason: r.winReason,
    },
    projectiles: r.projectiles.map(({ ownerId, traveled, maxDist, damage, ...pr }) => pr),
    remains: r.remains,
    events: r.events,
    healPulseUntil: Number(r.healPulseUntil.toFixed(2)),
    lastHealedIds: r.timeSec < r.healPulseUntil ? r.lastHealedIds : [],
    notice: r.notice && r.timeSec < r.noticeUntil ? r.notice : null,
    noticeUntil: Number(r.noticeUntil.toFixed(2)),
    abilityFeedback:
      r.abilityFeedback && (!recipientId || r.abilityFeedback.actorId === recipientId)
        ? r.abilityFeedback
        : null,
    replicas: r.replicas.map((rep) => ({
      ...rep,
      x: round2(rep.x),
      y: round2(rep.y),
      z: round2(rep.z),
      yaw: round2(rep.yaw),
    })),
    players: [...r.players.values()].map(
      ({
        ws,
        input,
        vy,
        hit,
        antiGrav,
        pendingAbility,
        pendingFire,
        pendingInteract,
        pendingReplica,
        teleportTarget,
        ...p
      }) => {
        const showPrivate = !recipientId || p.id === recipientId;
        const privateNotice =
          showPrivate && p.privateNotice && r.timeSec < p.privateNoticeUntil
            ? p.privateNotice
            : null;
        const privateNoticeUntil = showPrivate ? round2(p.privateNoticeUntil) : 0;
        const rounded = {
          ...p,
          x: round2(p.x),
          y: round2(p.y),
          z: round2(p.z),
          yaw: round2(p.yaw),
          pitch: round2(p.pitch),
          hp: round2(p.hp),
          stamina: round2(p.stamina),
          antiGravTime: round2(p.antiGravTime),
          privateNotice,
          privateNoticeUntil,
        };
        return maskLobby
          ? { ...rounded, privateNotice: null, privateNoticeUntil: 0, role: null, ghostId: null, survivorClass: null }
          : { ...rounded, ghostId: p.role === 'ghost' ? GHOST_ID : null };
      }
    ),
  };
}

function broadcast(r: Room) {
  for (const p of r.players.values()) {
    if (p.ws.readyState === WebSocket.OPEN) {
      p.ws.send(JSON.stringify({ type: 'SNAPSHOT', room: snapshot(r, p.id) } satisfies ServerMessage));
    }
  }
}

function resetMatchEntities(r: Room, clearRoles = false, rerollObjectives = true) {
  let survivorIndex = 0;
  r.timeSec = 0;
  r.openedSpotId = null;
  r.openedSpotTimer = 0;
  r.openDoors.clear();
  if (clearRoles) {
    r.keys = [];
    r.escapeDoors = [];
    r.keyHolderId = null;
    r.droppedKey = null;
    r.doorUnlockedBy = null;
    r.escapedIds = [];
    r.extractionEndsAt = null;
    r.matchOutcome = null;
    r.winReason = null;
  } else if (rerollObjectives) {
    rollSingleKeyAndEscapeDoor(r);
  }
  r.projectiles = [];
  r.replicas = [];
  r.remains = [];
  r.events = [];
  r.healPulseUntil = 0;
  r.lastHealedIds = [];
  r.notice = null;
  r.noticeUntil = 0;
  r.abilityFeedback = null;

  for (const p of r.players.values()) {
    if (clearRoles) {
      p.role = null;
      p.ghostId = null;
      p.survivorClass = null;
    }
    const sp = spawnFor(p.role, survivorIndex);
    if (p.role !== 'ghost') survivorIndex++;
    Object.assign(p, {
      x: sp.x,
      y: sp.y,
      z: sp.z,
      vy: 0,
      yaw: sp.yaw,
      pitch: 0,
      status: 'ALIVE',
      hp: p.role === 'ghost' ? 999 : SURVIVOR_MAX_HP,
      maxHp: p.role === 'ghost' ? 999 : SURVIVOR_MAX_HP,
      stamina: 100,
      cooldowns: [0, 0, 0, 0, 0] as [number, number, number, number, number],
      usesLeft: initialUsesLeft(p.role, p.survivorClass),
      maxChargesPerMatch: GHOST_MAX_CHARGES_PER_MATCH,
      weaponCooldown: 0,
      knifeSwingUntil: 0,
      abilityEligibility:
        p.role === 'survivor' && p.survivorClass === 'tracker'
          ? { eligible: true, reason: 'PASSIVE_ALWAYS_ON', message: 'Always tracking Ghost' }
          : { eligible: true, reason: 'READY', message: 'Ready' },
      canFreezeGhost: false,
      hit: 0,
      antiGrav: 0,
      flareActive: false,
      dashActive: false,
      antiGravActive: false,
      antiGravTime: 0,
      hiddenSpotId: null,
      flashlightOn: p.role === 'survivor',
      hasKey: false,
      invisibleUntil: 0,
      frozenUntil: 0,
      hypnotizedUntil: 0,
      wallPhaseUntil: 0,
      teleportPendingUntil: 0,
      radarPulseUntil: 0,
      replicaCooldown: 0,
      replicaExpiresAt: 0,
      privateNotice: null,
      privateNoticeUntil: 0,
      pendingAbility: null,
      pendingFire: false,
      pendingInteract: false,
      pendingReplica: false,
      teleportChargesLeft: GHOST_MAX_CHARGES_PER_MATCH,
      hypnotizeChargesLeft: GHOST_MAX_CHARGES_PER_MATCH,
      teleportTarget: null,
      input: blankInput(),
    });
  }
}

function damageSurvivor(r: Room, s: Player, amount: number): void {
  if (s.hit > 0 || s.status === 'DEAD' || s.status === 'ESCAPED') return;
  s.hp = Math.max(0, s.hp - amount);
  s.hit = HIT_INVULN_TIME;
  // Taking damage snaps Survivor out of hypnosis!
  if (s.hypnotizedUntil > r.timeSec) s.hypnotizedUntil = 0;
  const lethal = s.hp <= 0;
  r.events.push({
    kind: 'blood_burst',
    id: crypto.randomUUID().slice(0, 6),
    x: s.x,
    y: s.y + 1.15,
    z: s.z,
    lethal,
    until: r.timeSec + 0.75,
  });
  if (lethal) {
    s.status = 'DEAD';
    s.hiddenSpotId = null;
    s.flashlightOn = false;
    s.invisibleUntil = 0;
    s.hypnotizedUntil = 0;
    // If the victim held the single key, drop it at their exact death floor position!
    const floorY = getSupportHeight(s.x, s.z, s.y, SURVIVOR_RADIUS);
    if (s.hasKey || r.keyHolderId === s.id) {
      s.hasKey = false;
      r.keyHolderId = null;
      const keyFloor = getFloorFromY(floorY);
      r.droppedKey = { x: s.x, y: floorY, z: s.z, floor: keyFloor };
      if (r.keys[0]) {
        r.keys[0].pickedUpBy = null;
        r.keys[0].x = s.x;
        r.keys[0].y = floorY;
        r.keys[0].z = s.z;
        r.keys[0].floor = keyFloor;
      } else {
        r.keys = [{ id: 'dropped_key', label: 'Dropped Key', x: s.x, y: floorY, z: s.z, floor: keyFloor, pickedUpBy: null }];
      }
      pushNotice(r, `${s.name} dropped the Key on Floor ${keyFloor}!`, 3.6);
      emitEvent(r, { kind: 'key_dropped', floor: keyFloor, x: round2(s.x), y: round2(floorY), z: round2(s.z) });
    }
    // Spawn persistent horror corpse + expanding blood pool at exact kill coordinates
    if (!r.remains.some((rem) => rem.playerId === s.id)) {
      r.remains.push({
        id: `rem_${s.id}_${Math.floor(r.timeSec * 100)}`,
        playerId: s.id,
        victimName: s.name,
        survivorClass: s.survivorClass ?? 'tracker',
        x: round2(s.x),
        y: round2(s.y),
        z: round2(s.z),
        yaw: round2(s.yaw),
        floorY: round2(floorY),
        diedAt: round2(r.timeSec),
        bloodRadius: 1.15,
      });
    }
    emitEvent(r, { kind: 'player_killed', victimId: s.id, victimName: s.name, x: round2(s.x), y: round2(s.y + 1.15), z: round2(s.z), floorY: round2(floorY) });
    pushNotice(r, `${s.name} was eliminated!`);
  }
}

function evaluateSurvivorAbilityEligibility(
  r: Room,
  p: Player,
  gs: Player[]
): { eligibility: AbilityEligibility; canFreezeGhost: boolean } {
  if (p.status === 'DEAD' || p.status === 'ESCAPED') {
    return {
      eligibility: { eligible: false, reason: 'DEAD', message: 'Eliminated' },
      canFreezeGhost: false,
    };
  }
  if (p.survivorClass === 'tracker') {
    // Always-on passive ghost tracking (no cooldown/charge lockout!)
    return {
      eligibility: { eligible: true, reason: 'PASSIVE_ALWAYS_ON', message: 'Always tracking Ghost' },
      canFreezeGhost: false,
    };
  }
  if (p.status === 'HIDDEN') {
    return {
      eligibility: { eligible: false, reason: 'HIDDEN', message: 'Exit hiding spot to use' },
      canFreezeGhost: false,
    };
  }

  const g = gs[0] ?? null;
  const distToGhost = g ? Math.hypot(g.x - p.x, g.y - p.y, g.z - p.z) : Infinity;

  if (p.survivorClass === 'medic') {
    if (p.cooldowns[0] > 0) {
      return {
        eligibility: { eligible: false, reason: 'COOLDOWN', message: `Cooldown (${Math.ceil(p.cooldowns[0])}s)` },
        canFreezeGhost: false,
      };
    }
    if (p.hp >= SURVIVOR_MAX_HP) {
      return {
        eligibility: { eligible: false, reason: 'FULL_HP', message: 'Full HP (100/100)' },
        canFreezeGhost: false,
      };
    }
    if (p.hp < 50) {
      return {
        eligibility: { eligible: false, reason: 'HP_BELOW_50', message: 'Need ≥50 HP to heal' },
        canFreezeGhost: false,
      };
    }
    return {
      eligibility: { eligible: true, reason: 'READY', message: `Heal +${MEDIC_HEAL_AMOUNT} HP (${MEDIC_HEAL_RADIUS}m)` },
      canFreezeGhost: false,
    };
  }

  if (p.survivorClass === 'veil') {
    if (p.usesLeft[0] <= 0) {
      return {
        eligibility: { eligible: false, reason: 'NO_CHARGES', message: 'No charges left (0/3)' },
        canFreezeGhost: false,
      };
    }
    if (p.cooldowns[0] > 0) {
      return {
        eligibility: { eligible: false, reason: 'COOLDOWN', message: `Cooldown (${Math.ceil(p.cooldowns[0])}s)` },
        canFreezeGhost: false,
      };
    }
    if (distToGhost > VEIL_NEAR_RANGE) {
      return {
        eligibility: { eligible: false, reason: 'NO_GHOST_NEAR', message: `Ghost must be ≤${VEIL_NEAR_RANGE}m` },
        canFreezeGhost: false,
      };
    }
    return {
      eligibility: { eligible: true, reason: 'READY', message: '10s Stealth (Ghost near)' },
      canFreezeGhost: false,
    };
  }

  if (p.survivorClass === 'warden') {
    const hasLOS = Boolean(
      g &&
      distToGhost <= WARDEN_FREEZE_RANGE &&
      hasLineOfSight(
        p.x,
        p.y + SURVIVOR_EYE_HEIGHT,
        p.z,
        g.x,
        g.y + GHOST_EYE_HEIGHT,
        g.z,
        r.openDoors
      )
    );
    const canFreeze = hasLOS && p.usesLeft[0] > 0 && p.cooldowns[0] <= 0;
    if (p.usesLeft[0] <= 0) {
      return {
        eligibility: { eligible: false, reason: 'NO_CHARGES', message: 'No charges left (0/3)' },
        canFreezeGhost: false,
      };
    }
    if (p.cooldowns[0] > 0) {
      return {
        eligibility: { eligible: false, reason: 'COOLDOWN', message: `Cooldown (${Math.ceil(p.cooldowns[0])}s)` },
        canFreezeGhost: false,
      };
    }
    if (!hasLOS) {
      return {
        eligibility: { eligible: false, reason: 'NO_LINE_OF_SIGHT', message: `Need Ghost LOS ≤${WARDEN_FREEZE_RANGE}m` },
        canFreezeGhost: false,
      };
    }
    return {
      eligibility: { eligible: true, reason: 'READY', message: 'Freeze Ghost 10s!' },
      canFreezeGhost: canFreeze,
    };
  }

  return { eligibility: { ...DEFAULT_ELIGIBILITY }, canFreezeGhost: false };
}

function lookVector(yaw: number, pitch: number): { x: number; y: number; z: number } {
  const cp = Math.cos(pitch);
  return {
    x: -Math.sin(yaw) * cp,
    y: Math.sin(pitch),
    z: -Math.cos(yaw) * cp,
  };
}

function handleReplicaCast(r: Room, p: Player): void {
  if (p.role !== 'survivor' || p.hp <= 0 || (p.status !== 'ALIVE' && p.status !== 'HIDDEN')) {
    setAbilityFeedback(r, p.id, 'replica', false, 'INVALID_STATE', 'Decoy Replica requires a living Survivor.');
    return;
  }
  if (p.replicaCooldown > 0) {
    setAbilityFeedback(r, p.id, 'replica', false, 'COOLDOWN', `Decoy Replica recharges in ${Math.ceil(p.replicaCooldown)}s.`);
    return;
  }

  const nowMs = Math.round(r.timeSec * 1000);
  const groundedY = getSupportHeight(p.x, p.z, p.y, SURVIVOR_RADIUS);
  const floorIndex = Math.max(0, Math.min(4, Math.round(groundedY / 4))) as DecoyReplica['floorIndex'];
  const replica: DecoyReplica = {
    id: `replica_${p.id}_${nowMs}`,
    ownerId: p.id,
    ownerName: p.name,
    survivorClass: p.survivorClass ?? 'tracker',
    x: p.x,
    y: groundedY,
    z: p.z,
    yaw: p.yaw,
    floorIndex,
    spawnedAt: nowMs,
    expiresAt: nowMs + REPLICA_DURATION_MS,
  };
  // One active decoy per Survivor: a valid recast replaces the old entity.
  r.replicas = r.replicas.filter((existing) => existing.ownerId !== p.id);
  r.replicas.push(replica);
  p.replicaCooldown = REPLICA_COOLDOWN_SEC;
  p.replicaExpiresAt = replica.expiresAt;
  setAbilityFeedback(r, p.id, 'replica', true, 'REPLICA_SPAWNED', 'Decoy Replica spawned for 2 minutes.');
}

function handleSurvivorAbility(r: Room, p: Player, gs: Player[], ss: Player[]): void {
  const { eligibility } = evaluateSurvivorAbilityEligibility(r, p, gs);
  p.abilityEligibility = eligibility;

  if (p.survivorClass === 'tracker') {
    // Always-on passive tracker — optional soft radar pulse ping with zero lockout
    p.radarPulseUntil = r.timeSec + 2.5;
    return;
  }

  if (!eligibility.eligible) {
    pushPlayerNotice(r, p, eligibility.message, 1.8);
    return;
  }

  if (p.survivorClass === 'medic') {
    // Heal Medic + nearby Survivors within 5.5m, clamped to 100 HP (25s cooldown)
    p.cooldowns[0] = 25.0;
    const healedIds: string[] = [];
    for (const s of ss) {
      if (s.status !== 'ALIVE' && s.status !== 'HIDDEN') continue;
      const dist = Math.hypot(s.x - p.x, s.y - p.y, s.z - p.z);
      if (dist <= MEDIC_HEAL_RADIUS) {
        s.hp = Math.min(SURVIVOR_MAX_HP, s.hp + MEDIC_HEAL_AMOUNT);
        healedIds.push(s.id);
      }
    }
    r.healPulseUntil = r.timeSec + 2.2;
    r.lastHealedIds = healedIds;
    r.events.push({
      kind: 'heal_pulse',
      id: crypto.randomUUID().slice(0, 6),
      x: p.x,
      y: p.y + 0.15,
      z: p.z,
      radius: MEDIC_HEAL_RADIUS,
      until: r.timeSec + 2.2,
    });
    pushPlayerNotice(r, p, `Medic Heal cast (${healedIds.length} healed, +${MEDIC_HEAL_AMOUNT} HP)!`, 2.4);
    return;
  }

  if (p.survivorClass === 'veil') {
    p.usesLeft[0] -= 1;
    p.cooldowns[0] = 30.0;
    p.invisibleUntil = r.timeSec + 10.0;
    p.flashlightOn = false;
    pushPlayerNotice(r, p, 'Veil active — invisible to Ghost for 10s!', 2.2);
    return;
  }

  if (p.survivorClass === 'warden') {
    const g = gs[0];
    if (!g) return;
    p.usesLeft[0] -= 1;
    p.cooldowns[0] = 30.0;
    g.frozenUntil = r.timeSec + 10.0;
    g.antiGrav = 0;
    g.antiGravActive = false;
    g.teleportTarget = null;
    g.teleportPendingUntil = 0;
    pushNotice(r, `GHOST FROZEN for 10s by ${p.name}!`, 3.0);
  }
}

function findTeleportLandingNear(
  r: Room,
  ghost: Player,
  target: Player
): { x: number; y: number; z: number } {
  const baseAngle = Math.hypot(ghost.x - target.x, ghost.z - target.z) > 0.25
    ? Math.atan2(ghost.z - target.z, ghost.x - target.x)
    : Math.atan2(-Math.cos(target.yaw), -Math.sin(target.yaw));
  const offsets = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6, 7, -7, 8];
  const stepAngle = (Math.PI * 2) / 16;

  // Prefer 2.0m away with clear line of sight to the Survivor
  for (const requireLOS of [true, false]) {
    for (const radius of [2.0, 1.65, 1.35]) {
      for (const k of offsets) {
        const ang = baseAngle + k * stepAngle;
        const cx = target.x + Math.cos(ang) * radius;
        const cz = target.z + Math.sin(ang) * radius;
        if (Math.abs(cx) > 19.0 || Math.abs(cz) > 15.0) continue;
        const cy = getSupportHeight(cx, cz, target.y, GHOST_RADIUS);
        if (Math.abs(cy - target.y) > 1.4) continue;
        // Validate full Ghost capsule clearance (radius 0.52m), not just center point!
        const probe = { x: cx, y: cy, z: cz };
        resolveWallCollisions(probe, GHOST_RADIUS, r.openDoors, false);
        if (Math.hypot(probe.x - cx, probe.z - cz) > 0.16) continue;
        const settledY = getSupportHeight(probe.x, probe.z, cy, GHOST_RADIUS);
        if (Math.abs(settledY - target.y) > 1.4) continue;
        if (
          isPointBlockedBySolid(probe.x, settledY + 1.0, probe.z, r.openDoors) ||
          isPointBlockedBySolid(probe.x, settledY + 1.7, probe.z, r.openDoors)
        ) {
          continue;
        }
        if (
          requireLOS &&
          !hasLineOfSight(probe.x, settledY + 1.2, probe.z, target.x, target.y + 1.2, target.z, r.openDoors)
        ) {
          continue;
        }
        return { x: probe.x, y: settledY, z: probe.z };
      }
    }
  }
  return { x: target.x, y: target.y, z: target.z };
}

function handleGhostAbility(r: Room, p: Player, slot: 0 | 1, ss: Player[]): void {
  if (p.frozenUntil > r.timeSec) {
    setAbilityFeedback(r, p.id, slot === 0 ? 'teleport' : 'hypnotize', false, 'FROZEN', 'Ghost is frozen.');
    return;
  }

  syncGhostLifetimeCharges(p);

  // Slot 0: Survivor Teleport — no aim required, works from anywhere, lands 2m from nearest Survivor!
  if (slot === 0) {
    if (p.teleportPendingUntil > r.timeSec) {
      setAbilityFeedback(r, p.id, 'teleport', false, 'CAST_IN_PROGRESS', 'Survivor Teleport is already arriving.');
      return;
    }
    if (p.teleportChargesLeft <= 0) {
      setAbilityFeedback(r, p.id, 'teleport', false, 'NO_CHARGES', 'Survivor Teleport exhausted (0/2 — match used).');
      return;
    }
    const eligible = ss.filter((s) => s.status === 'ALIVE' || s.status === 'HIDDEN');
    if (eligible.length === 0) {
      setAbilityFeedback(r, p.id, 'teleport', false, 'INVALID_TARGET', 'No living Survivors left to teleport to.');
      return;
    }
    const visibleAlive = eligible.filter((s) => s.status === 'ALIVE' && s.invisibleUntil <= r.timeSec);
    const pool = visibleAlive.length > 0 ? visibleAlive : eligible;
    pool.sort(
      (a, b) =>
        Math.hypot(a.x - p.x, a.y - p.y, a.z - p.z) -
        Math.hypot(b.x - p.x, b.y - p.y, b.z - p.z)
    );
    const nearest = pool[0];
    const landing = findTeleportLandingNear(r, p, nearest);

    p.teleportChargesLeft = Math.max(0, p.teleportChargesLeft - 1);
    p.teleportTarget = landing;
    p.teleportPendingUntil = r.timeSec + TELEPORT_TELEGRAPH_SEC;
    syncGhostLifetimeCharges(p);
    r.events.push({
      kind: 'teleport_warn',
      id: crypto.randomUUID().slice(0, 6),
      x: landing.x,
      y: landing.y,
      z: landing.z,
      until: r.timeSec + TELEPORT_TELEGRAPH_SEC + 0.25,
    });
    setAbilityFeedback(r, p.id, 'teleport', true, 'TELEPORT_QUEUED', `Teleporting near ${nearest.name} (${p.teleportChargesLeft}/${GHOST_MAX_CHARGES_PER_MATCH} left)…`);
    return;
  }

  const target = ss.find((s) => s.id === p.input.abilityTargetId) ?? null;

  if (p.hypnotizeChargesLeft <= 0) {
    setAbilityFeedback(r, p.id, 'hypnotize', false, 'NO_CHARGES', 'Hypnotize Survivor exhausted (0/2 — match used).');
    return;
  }
  if (!target || target.status !== 'ALIVE' || target.invisibleUntil > r.timeSec) {
    setAbilityFeedback(r, p.id, 'hypnotize', false, 'INVALID_TARGET', 'Aim at a visible, living Survivor.');
    return;
  }

  const look = lookVector(p.yaw, p.pitch);
  const dx = target.x - p.x;
  const dy = target.y + 1.0 - (p.y + GHOST_EYE_HEIGHT);
  const dz = target.z - p.z;
  const dist = Math.hypot(dx, dy, dz);
  const dot = dist > 0.01 ? (dx * look.x + dy * look.y + dz * look.z) / dist : -1;
  const hasLOS = hasLineOfSight(
    p.x,
    p.y + GHOST_EYE_HEIGHT,
    p.z,
    target.x,
    target.y + 1.1,
    target.z,
    r.openDoors
  );
  if (dist > 12.0 || dot < 0.72 || !hasLOS) {
    setAbilityFeedback(r, p.id, 'hypnotize', false, 'INVALID_TARGET', 'Target must be within 12m and in clear line of sight.');
    return;
  }

  p.hypnotizeChargesLeft = Math.max(0, p.hypnotizeChargesLeft - 1);
  target.hypnotizedUntil = r.timeSec + HYPNOTIZE_DURATION_SEC;
  target.hypnotizedByX = p.x;
  target.hypnotizedByY = p.y;
  target.hypnotizedByZ = p.z;
  syncGhostLifetimeCharges(p);
  setAbilityFeedback(r, p.id, 'hypnotize', true, 'HYPNOTIZED', `${target.name} is hypnotized for 10s (${p.hypnotizeChargesLeft}/${GHOST_MAX_CHARGES_PER_MATCH} left).`);
}

function handleGhostFire(r: Room, g: Player, ss: Player[]): void {
  if (g.frozenUntil > r.timeSec) {
    setAbilityFeedback(r, g.id, 'knife', false, 'FROZEN', 'Ghost is frozen.');
    return;
  }
  if (g.weaponCooldown > 0) {
    setAbilityFeedback(r, g.id, 'knife', false, 'COOLDOWN', `Knife / Scythe Strike recharges in ${g.weaponCooldown.toFixed(1)}s.`);
    return;
  }
  g.weaponCooldown = KNIFE_COOLDOWN; // 1.1s per-swing cooldown
  g.knifeSwingUntil = r.timeSec + 0.32;

  const fwdX = -Math.sin(g.yaw);
  const fwdZ = -Math.cos(g.yaw);

  let bestReplica: DecoyReplica | null = null;
  let bestReplicaDist = Infinity;
  for (const replica of r.replicas) {
    const dx = replica.x - g.x;
    const dy = replica.y - g.y;
    const dz = replica.z - g.z;
    if (Math.abs(dy) > 1.8) continue;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > KNIFE_REACH) continue;
    const hDist = Math.hypot(dx, dz);
    if (hDist > 0.55) {
      const dot = (dx * fwdX + dz * fwdZ) / hDist;
      if (dot < KNIFE_MIN_DOT) continue;
    }
    if (!hasLineOfSight(g.x, g.y + GHOST_EYE_HEIGHT, g.z, replica.x, replica.y + 1.1, replica.z, r.openDoors)) continue;
    if (dist < bestReplicaDist) {
      bestReplicaDist = dist;
      bestReplica = replica;
    }
  }

  let bestTarget: Player | null = null;
  let bestDist = Infinity;
  for (const s of ss) {
    if (s.status !== 'ALIVE' || s.hit > 0) continue;
    const dx = s.x - g.x;
    const dy = s.y - g.y;
    const dz = s.z - g.z;
    if (Math.abs(dy) > 1.8) continue;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > KNIFE_REACH) continue;

    const hDist = Math.hypot(dx, dz);
    if (hDist > 0.55) {
      const dot = (dx * fwdX + dz * fwdZ) / hDist;
      if (dot < KNIFE_MIN_DOT) continue; // Forward facing/cone validation
    }
    if (!hasLineOfSight(g.x, g.y + GHOST_EYE_HEIGHT, g.z, s.x, s.y + 1.1, s.z, r.openDoors)) {
      continue;
    }
    if (dist < bestDist) {
      bestDist = dist;
      bestTarget = s;
    }
  }

  if (bestReplica && bestReplicaDist <= bestDist) {
    r.replicas = r.replicas.filter((replica) => replica.id !== bestReplica!.id);
    const replicaOwner = r.players.get(bestReplica.ownerId);
    if (replicaOwner) replicaOwner.replicaExpiresAt = 0;
    r.events.push({
      kind: 'replica_shatter',
      id: bestReplica.id,
      x: bestReplica.x,
      y: bestReplica.y + 1.1,
      z: bestReplica.z,
      until: r.timeSec + 0.7,
    });
    setAbilityFeedback(r, g.id, 'replica', true, 'REPLICA_HIT', 'The Knife / Scythe Strike shattered a Decoy Replica.');
    return;
  }

  if (bestTarget) {
    damageSurvivor(r, bestTarget, KNIFE_DAMAGE); // Exact 25 HP per hit (4-hit kill)
    r.events.push({
      kind: 'hit_spark',
      id: crypto.randomUUID().slice(0, 6),
      x: bestTarget.x,
      y: bestTarget.y + 1.15,
      z: bestTarget.z,
      until: r.timeSec + 0.35,
    });
    emitEvent(r, {
      kind: 'knife_strike',
      actorId: g.id,
      hit: true,
      targetId: bestTarget.id,
      lethal: bestTarget.hp <= 0,
      x: round2(bestTarget.x),
      y: round2(bestTarget.y + 1.15),
      z: round2(bestTarget.z),
    });
    setAbilityFeedback(r, g.id, 'knife', true, 'HIT_CONFIRMED', `Knife / Scythe Strike hit ${bestTarget.name} for 25 HP.`);
  } else {
    emitEvent(r, {
      kind: 'knife_strike',
      actorId: g.id,
      hit: false,
      x: round2(g.x),
      y: round2(g.y + 1.2),
      z: round2(g.z),
    }, g.id);
    setAbilityFeedback(r, g.id, 'knife', false, 'NO_VALID_TARGET', 'Face a Survivor up close before striking.');
  }
}

function handleInteract(r: Room, p: Player, survivors: Player[]): void {
  if (p.role === 'survivor') {
    if (p.status === 'HIDDEN' && p.hiddenSpotId) {
      const spot = HIDING_SPOTS.find((s) => s.id === p.hiddenSpotId);
      p.status = 'ALIVE';
      p.hiddenSpotId = null;
      p.flashlightOn = p.invisibleUntil <= r.timeSec;
      if (spot) {
        p.x = spot.exitX;
        p.y = spot.exitY;
        p.z = spot.exitZ;
        p.vy = 0;
        p.yaw = spot.yaw;
        r.openedSpotId = spot.id;
        r.openedSpotTimer = 0.85;
      }
      return;
    }
    if (p.status !== 'ALIVE') return;

    // 1. Check nearby Key pickup (single key — unfound or dropped)
    for (const k of r.keys) {
      if (k.pickedUpBy) continue;
      if (Math.abs(p.y - k.y) > 1.8) continue;
      if (Math.hypot(p.x - k.x, p.z - k.z) <= KEY_INTERACT_RANGE) {
        k.pickedUpBy = p.id;
        r.keyHolderId = p.id;
        r.droppedKey = null;
        p.hasKey = true;
        emitEvent(r, { kind: 'key_pickup', actorId: p.id, actorName: p.name });
        pushNotice(r, `${p.name} found the Key! Find the hidden escape door!`, 3.6);
        return;
      }
    }

    // 2. Check nearby Hidden Escape Door
    for (const ed of r.escapeDoors) {
      if (Math.abs(p.y - ed.y) > 1.8) continue;
      if (Math.hypot(p.x - ed.x, p.z - ed.z) <= ESCAPE_INTERACT_RANGE) {
        if (!ed.unlocked) {
          if (p.hasKey) {
            ed.unlocked = true;
            r.doorUnlockedBy = p.id;
            p.hasKey = false;
            r.keyHolderId = null;
            emitEvent(r, { kind: 'door_unlocked', actorId: p.id, floor: ed.floor });
            pushNotice(r, `${p.name} UNLOCKED the Escape Door (F${ed.floor})! ESCAPE NOW!`, 4.5);
          } else {
            pushPlayerNotice(r, p, 'Hidden Escape Door locked — find the Key first!', 2.2);
          }
          return;
        } else {
          escapeSurvivor(r, p, survivors);
          return;
        }
      }
    }

    // 3. Door or Hiding Spot (whichever is closer)
    const occupied = new Set<string>();
    for (const s of survivors) {
      if (s.status === 'HIDDEN' && s.hiddenSpotId) occupied.add(s.hiddenSpotId);
    }
    const spot = findNearestHidingSpot(p.x, p.y, p.z, HIDE_INTERACT_RANGE, occupied);
    const door = findNearestDoor(p.x, p.y, p.z, DOOR_INTERACT_RANGE);
    const spotDist = spot ? Math.hypot(p.x - spot.x, p.z - spot.z) : Infinity;
    const doorDist = door ? Math.hypot(p.x - door.x, p.z - door.z) : Infinity;
    if (door && doorDist < spotDist) {
      const opening = !r.openDoors.has(door.id);
      if (opening) {
        r.openDoors.add(door.id);
      } else {
        r.openDoors.delete(door.id);
        for (const other of r.players.values()) {
          if (other.status === 'ALIVE') {
            unstickEntityFromDoorAndWalls(other, other.role === 'ghost' ? GHOST_RADIUS : SURVIVOR_RADIUS, r.openDoors, door);
          }
        }
      }
      emitEvent(r, { kind: 'door_toggle', doorId: door.id, open: opening });
      return;
    }
    if (!spot) return;
    p.status = 'HIDDEN';
    p.hiddenSpotId = spot.id;
    p.flashlightOn = false;
    p.x = spot.insideX;
    p.y = spot.insideY;
    p.z = spot.insideZ;
    p.vy = 0;
    p.yaw = spot.yaw;
    r.openedSpotId = spot.id;
    r.openedSpotTimer = 0.7;
    return;
  }

  // Ghost interact (door or inspect hiding spot)
  if (p.frozenUntil > r.timeSec) return;
  const spot = findNearestHidingSpot(p.x, p.y, p.z, INSPECT_INTERACT_RANGE);
  const door = findNearestDoor(p.x, p.y, p.z, DOOR_INTERACT_RANGE);
  const spotDist = spot ? Math.hypot(p.x - spot.x, p.z - spot.z) : Infinity;
  const doorDist = door ? Math.hypot(p.x - door.x, p.z - door.z) : Infinity;
  if (door && doorDist < spotDist) {
    const opening = !r.openDoors.has(door.id);
    if (opening) {
      r.openDoors.add(door.id);
    } else {
      r.openDoors.delete(door.id);
      for (const other of r.players.values()) {
        if (other.status === 'ALIVE') {
          unstickEntityFromDoorAndWalls(other, other.role === 'ghost' ? GHOST_RADIUS : SURVIVOR_RADIUS, r.openDoors, door);
        }
      }
    }
    emitEvent(r, { kind: 'door_toggle', doorId: door.id, open: opening });
    return;
  }
  if (!spot) return;
  r.openedSpotId = spot.id;
  r.openedSpotTimer = 1.6;
  for (const s of survivors) {
    if (s.status === 'HIDDEN' && s.hiddenSpotId === spot.id) {
      s.status = 'ALIVE';
      s.hiddenSpotId = null;
      s.flashlightOn = s.invisibleUntil <= r.timeSec;
      s.x = spot.exitX;
      s.y = spot.exitY;
      s.z = spot.exitZ;
      s.vy = 0;
      damageSurvivor(r, s, KNIFE_DAMAGE);
    }
  }
}

function step(r: Room) {
  r.tick++;
  if (r.phase === 'COUNTDOWN') {
    r.countdown -= dt;
    if (r.countdown <= 0) {
      r.phase = 'IN_MATCH';
      resetMatchEntities(r, false, false);
    }
    return;
  }
  if (r.phase !== 'IN_MATCH') return;

  r.timeSec += dt;
  r.events = r.events.filter((e) => e.until > r.timeSec);
  const nowMs = Math.round(r.timeSec * 1000);
  const expiredReplicaIds = new Set(r.replicas.filter((replica) => replica.expiresAt <= nowMs).map((replica) => replica.id));
  r.replicas = r.replicas.filter((replica) => replica.expiresAt > nowMs);
  if (expiredReplicaIds.size > 0) {
    for (const p of r.players.values()) {
      if (p.replicaExpiresAt > 0 && expiredReplicaIds.has(`replica_${p.id}_${p.replicaExpiresAt - REPLICA_DURATION_MS}`)) {
        p.replicaExpiresAt = 0;
      }
    }
  }

  if (r.openedSpotTimer > 0) {
    r.openedSpotTimer = Math.max(0, r.openedSpotTimer - dt);
    if (r.openedSpotTimer === 0) r.openedSpotId = null;
  }

  const ps = [...r.players.values()];
  const gs = ps.filter((p) => p.role === 'ghost');
  const ss = ps.filter((p) => p.role === 'survivor');
  const primaryGhost = gs[0] ?? null;

  for (const p of ps) {
    for (let k = 0; k < 5; k++) p.cooldowns[k] = Math.max(0, p.cooldowns[k] - dt);
    p.weaponCooldown = Math.max(0, p.weaponCooldown - dt);
    p.replicaCooldown = Math.max(0, p.replicaCooldown - dt);
    p.hit = Math.max(0, p.hit - dt);
    if (p.antiGrav > 0) p.antiGrav = Math.max(0, p.antiGrav - dt);
    p.antiGravActive = p.role === 'ghost' && p.antiGrav > 0;
    p.antiGravTime = p.antiGravActive ? p.antiGrav : 0;

    // Keep Ghost per-match lifetime charges authoritative every snapshot.
    if (p.role === 'ghost') {
      syncGhostLifetimeCharges(p);

      // Finish pending dark-smoke teleport arrival
      if (p.teleportTarget && r.timeSec >= p.teleportPendingUntil) {
        p.x = p.teleportTarget.x;
        p.y = p.teleportTarget.y;
        p.z = p.teleportTarget.z;
        p.vy = 0;
        p.teleportTarget = null;
        p.teleportPendingUntil = 0;
      }
    }

    if (p.role === 'survivor') {
      // Automatically restore flashlight when Veil invisibility ends
      if (p.status === 'ALIVE' && p.invisibleUntil <= r.timeSec) {
        p.flashlightOn = true;
      }
    }

    if (p.status === 'DEAD' || p.status === 'ESCAPED') {
      p.pendingAbility = null;
      p.pendingFire = false;
      p.pendingInteract = false;
      continue;
    }

    const i = p.input;
    p.yaw = Number.isFinite(i.yaw) ? i.yaw : p.yaw;
    p.pitch = Number.isFinite(i.pitch) ? Math.max(-1.2, Math.min(1.2, i.pitch)) : p.pitch;

    if (p.pendingInteract) {
      p.pendingInteract = false;
      handleInteract(r, p, ss);
    }

    if (p.pendingReplica) {
      p.pendingReplica = false;
      handleReplicaCast(r, p);
    }

    if (p.status === 'HIDDEN') {
      p.pendingAbility = null;
      p.pendingFire = false;
      p.flashlightOn = false;
      p.stamina = Math.min(100, p.stamina + 14 * dt);
      continue;
    }

    if (p.pendingAbility !== null) {
      const slot = p.pendingAbility;
      p.pendingAbility = null;
      if (p.role === 'survivor' && slot === 0) {
        handleSurvivorAbility(r, p, gs, ss);
      } else if (p.role === 'ghost') {
        handleGhostAbility(r, p, slot, ss);
      }
    }

    if (p.pendingFire) {
      p.pendingFire = false;
      if (p.role === 'ghost') handleGhostFire(r, p, ss);
    }

    // Frozen Ghost cannot move!
    if (p.role === 'ghost' && p.frozenUntil > r.timeSec) {
      p.antiGravActive = false;
      continue;
    }

    // Hypnotized Survivor walks slowly toward the Ghost!
    let nx = 0;
    let nz = 0;
    let moveY = 0;
    let speed = p.role === 'ghost' ? GHOST_BASE_SPEED : SURVIVOR_BASE_SPEED;
    const isHypnotized = p.role === 'survivor' && p.hypnotizedUntil > r.timeSec;

    if (isHypnotized && primaryGhost) {
      p.hypnotizedByX = primaryGhost.x;
      p.hypnotizedByY = primaryGhost.y;
      p.hypnotizedByZ = primaryGhost.z;
      const dx = primaryGhost.x - p.x;
      const dz = primaryGhost.z - p.z;
      const d = Math.hypot(dx, dz) || 1;
      nx = dx / d;
      nz = dz / d;
      speed = 2.6;
    } else {
      const m = Math.hypot(i.moveX, i.moveZ);
      nx = m > 1 ? i.moveX / m : i.moveX;
      nz = m > 1 ? i.moveZ / m : i.moveZ;
      moveY = p.antiGravActive ? Math.max(-1, Math.min(1, i.moveY)) : 0;

      const sprint = i.sprint && m > 0.05 && p.stamina > 2;
      p.stamina = Math.max(0, Math.min(100, p.stamina + (sprint ? -24 : 16) * dt));
      if (p.role === 'ghost') {
        speed = sprint ? 9.6 : GHOST_BASE_SPEED; // 1.5x base survivor speed!
      } else {
        speed = sprint ? 6.8 : SURVIVOR_BASE_SPEED;
      }
    }

    const radius = p.role === 'ghost' ? GHOST_RADIUS : SURVIVOR_RADIUS;
    // Ghost has no legacy wall-phase/anti-gravity ability in the reset kit.
    stepCharacterPhysics(p, nx, moveY, nz, speed, radius, dt, false, r.openDoors, false);

    if (p.role === 'ghost') {
      p.y = Math.max(0, Math.min(MAX_GHOST_Y, p.y));
    }

    // Walking directly through an unlocked Hidden Escape Door escapes the Survivor!
    if (p.role === 'survivor' && p.status === 'ALIVE') {
      for (const ed of r.escapeDoors) {
        if (ed.unlocked && Math.abs(p.y - ed.y) < 1.6 && Math.hypot(p.x - ed.x, p.z - ed.z) < 1.35) {
          escapeSurvivor(r, p, ss);
          break;
        }
      }
    }
  }

  // Step authoritative Ghost spectral projectiles (38 HP damage on hit!)
  const remaining: ServerProjectile[] = [];
  for (const pr of r.projectiles) {
    const stepX = pr.vx * dt;
    const stepY = pr.vy * dt;
    const stepZ = pr.vz * dt;
    const subSteps = 3;
    let alive = true;

    for (let sIdx = 0; sIdx < subSteps && alive; sIdx++) {
      pr.x += stepX / subSteps;
      pr.y += stepY / subSteps;
      pr.z += stepZ / subSteps;
      pr.traveled += Math.hypot(stepX, stepY, stepZ) / subSteps;

      if (pr.traveled >= pr.maxDist || isPointBlockedBySolid(pr.x, pr.y, pr.z, r.openDoors)) {
        r.events.push({
          kind: 'hit_spark',
          id: crypto.randomUUID().slice(0, 6),
          x: pr.x,
          y: pr.y,
          z: pr.z,
          until: r.timeSec + 0.35,
        });
        alive = false;
        break;
      }

      for (const s of ss) {
        if (s.status !== 'ALIVE') continue;
        if (
          Math.hypot(pr.x - s.x, pr.z - s.z) < 0.72 &&
          pr.y >= s.y - 0.1 &&
          pr.y <= s.y + 2.05
        ) {
          damageSurvivor(r, s, pr.damage);
          alive = false;
          break;
        }
      }
    }
    if (alive) remaining.push(pr);
  }
  r.projectiles = remaining;

  // Authoritative Win/Loss & Extraction Countdown check
  evaluateMatchOutcome(r, ss);

  // Recompute authoritative Survivor ability eligibility & Warden LOS status each tick
  for (const s of ss) {
    const res = evaluateSurvivorAbilityEligibility(r, s, gs);
    s.abilityEligibility = res.eligibility;
    s.canFreezeGhost = res.canFreezeGhost;
  }
}

wss.on('connection', (ws, req) => {
  // Eliminate TCP Nagle buffering delay for immediate real-time packet delivery
  try {
    req.socket?.setNoDelay?.(true);
  } catch { /* ignore */ }
  const id = crypto.randomUUID().slice(0, 8);
  let room: Room | null = null;
  console.log(`[WS_OPEN] player=${id}`);
  send(ws, { type: 'WELCOME', playerId: id });
  ws.on('error', (error) => console.error(`[WS_ERROR] player=${id}`, error));

  ws.on('message', (raw) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(String(raw)) as ClientMessage;
    } catch (error) {
      console.error(`[WS_ERROR] player=${id} invalid message`, error);
      send(ws, { type: 'ERROR', message: 'Invalid message from client.' });
      return;
    }

    if (msg.type === 'PING') {
      send(ws, { type: 'PONG', t: msg.t });
      return;
    }

    if (msg.type === 'CREATE_ROOM') {
      const cleanName = typeof msg.name === 'string' ? msg.name.trim().slice(0, 16) : '';
      if (!cleanName) {
        send(ws, { type: 'ERROR', message: 'Please enter a display name.' });
        return;
      }
      // Prevent one WebSocket from registering twice across rooms or inside a room
      if (room) {
        for (const [pid, existing] of room.players) {
          if (pid === id || existing.ws === ws) room.players.delete(pid);
        }
        if (room.players.size > 0) {
          if (!room.players.has(room.hostId)) room.hostId = room.players.keys().next().value!;
          broadcast(room);
        } else {
          rooms.delete(room.code);
        }
        room = null;
      }
      room = {
        code: genCode(),
        hostId: id,
        phase: 'LOBBY',
        tick: 0,
        timeSec: 0,
        countdown: 0,
        winner: null,
        openedSpotId: null,
        openedSpotTimer: 0,
        openDoors: new Set(),
        keys: [],
        escapeDoors: [],
        lastKeySpawnId: null,
        lastEscapeDoorId: null,
        keyHolderId: null,
        droppedKey: null,
        doorUnlockedBy: null,
        escapedIds: [],
        extractionEndsAt: null,
        matchOutcome: null,
        winReason: null,
        projectiles: [],
        remains: [],
        events: [],
        healPulseUntil: 0,
        lastHealedIds: [],
        notice: null,
        noticeUntil: 0,
        abilityFeedback: null,
        recentGhostIds: [],
        replicas: [],
        players: new Map(),
      };
      room.players.set(id, createPlayer(id, ws, cleanName, 0));
      rooms.set(room.code, room);
      console.log(`[CREATE_ROOM] player=${id} room=${room.code} name=${cleanName}`);
      broadcast(room);
      return;
    }

    if (msg.type === 'JOIN_ROOM') {
      const cleanName = typeof msg.name === 'string' ? msg.name.trim().slice(0, 16) : '';
      if (!cleanName) {
        send(ws, { type: 'ERROR', message: 'Please enter a display name.' });
        return;
      }
      const roomCode = (typeof msg.code === 'string' ? msg.code : '').trim().toUpperCase();
      console.log(`[JOIN_ROOM] player=${id} room=${roomCode} name=${cleanName}`);
      const joinedRoom = rooms.get(roomCode);
      if (!joinedRoom) {
        send(ws, { type: 'ERROR', message: 'Room not found.' });
        return;
      }
      if (joinedRoom.phase !== 'LOBBY') {
        send(ws, { type: 'ERROR', message: 'Match already in progress. Wait for the host to return to lobby.' });
        return;
      }
      if (joinedRoom.players.size >= MAX_PLAYERS) {
        send(ws, { type: 'ERROR', message: `Room is full (${MAX_PLAYERS}/${MAX_PLAYERS}).` });
        return;
      }
      if (joinedRoom.deleteTimer) {
        clearTimeout(joinedRoom.deleteTimer);
        delete joinedRoom.deleteTimer;
      }
      // Prevent duplicate registration for the same WebSocket connection
      if (room && room !== joinedRoom) {
        for (const [pid, existing] of room.players) {
          if (pid === id || existing.ws === ws) room.players.delete(pid);
        }
        if (room.players.size > 0) {
          if (!room.players.has(room.hostId)) room.hostId = room.players.keys().next().value!;
          broadcast(room);
        } else {
          rooms.delete(room.code);
        }
      }
      for (const [pid, existing] of joinedRoom.players) {
        if (pid === id || existing.ws === ws) joinedRoom.players.delete(pid);
      }
      room = joinedRoom;
      room.players.set(id, createPlayer(id, ws, cleanName, room.players.size));
      broadcast(room);
      return;
    }

    if (!room) return;
    const me = room.players.get(id);
    if (!me) return;

    if (msg.type === 'START_MATCH') {
      if (room.hostId !== id) {
        send(ws, { type: 'ERROR', message: 'Only the host can start the match.' });
        return;
      }
      if (room.phase !== 'LOBBY') {
        send(ws, { type: 'ERROR', message: 'Match already started.' });
        return;
      }
      if (room.players.size < MIN_PLAYERS_TO_START) {
        send(ws, { type: 'ERROR', message: `At least ${MIN_PLAYERS_TO_START} players are required to start.` });
        return;
      }
      assignRandomRolesAndKits(room);
      resetMatchEntities(room, false, true);
      room.phase = 'COUNTDOWN';
      room.countdown = 2;
      console.log(
        `[START_MATCH] room=${room.code} players=${room.players.size} assignments=${[...room.players.values()]
          .map((p) => `${p.name}:${p.role}(${p.role === 'ghost' ? p.ghostId : p.survivorClass})`)
          .join(',')}`
      );
      broadcast(room);
    } else if (msg.type === 'RESTART_ROOM') {
      if (room.hostId !== id) {
        send(ws, { type: 'ERROR', message: 'Only the host can return the room to lobby.' });
        return;
      }
      room.phase = 'LOBBY';
      room.winner = null;
      resetMatchEntities(room, true);
      console.log(`[RESTART_ROOM] room=${room.code}`);
      broadcast(room);
    } else if (msg.type === 'INPUT' && room.phase === 'IN_MATCH') {
      // Dead or escaped players are strictly frozen at their final coordinates
      if (me.status === 'DEAD' || me.status === 'ESCAPED') return;
      const inp = msg.input;
      if (Number.isFinite(inp.seq)) me.lastInputSeq = Math.floor(inp.seq!);
      me.input = {
        moveX: Math.max(-1, Math.min(1, Number.isFinite(inp.moveX) ? inp.moveX : 0)),
        moveY: Math.max(-1, Math.min(1, Number.isFinite(inp.moveY) ? inp.moveY : 0)),
        moveZ: Math.max(-1, Math.min(1, Number.isFinite(inp.moveZ) ? inp.moveZ : 0)),
        yaw: Number.isFinite(inp.yaw) ? inp.yaw : me.yaw,
        pitch: Number.isFinite(inp.pitch) ? inp.pitch : me.pitch,
        sprint: Boolean(inp.sprint),
        abilitySlot: null,
        abilityTargetId: typeof inp.abilityTargetId === 'string' ? inp.abilityTargetId.slice(0, 64) : null,
        castReplica: Boolean(inp.castReplica),
        fire: false,
        interact: false,
        seq: Number.isFinite(inp.seq) ? Math.floor(inp.seq!) : undefined,
      };
      if (inp.abilitySlot !== null) {
        const requestedSlot = Number(inp.abilitySlot);
        if (requestedSlot === 0 || requestedSlot === 1) {
          me.pendingAbility = requestedSlot;
        } else {
          setAbilityFeedback(room, me.id, 'unknown', false, 'INVALID_ABILITY', 'Ghost kit only accepts LMB, Key 1, and Key 2.');
        }
      }
      if (inp.castReplica) me.pendingReplica = true;
      if (inp.fire) me.pendingFire = true;
      if (inp.interact) me.pendingInteract = true;
    }
  });

  ws.on('close', () => {
    if (!room) return;
    room.replicas = room.replicas.filter((replica) => replica.ownerId !== id);
    for (const [pid, existing] of room.players) {
      if (pid === id || existing.ws === ws) room.players.delete(pid);
    }
    if (!room.players.size) {
      room.deleteTimer = setTimeout(() => {
        if (rooms.get(room!.code) === room && room!.players.size === 0) rooms.delete(room!.code);
      }, 25_000);
    } else {
      if (!room.players.has(room.hostId)) room.hostId = room.players.keys().next().value!;
      broadcast(room);
    }
  });
});

setInterval(() => {
  for (const r of rooms.values()) {
    step(r);
    if (r.phase === 'COUNTDOWN' || r.phase === 'IN_MATCH' || r.phase === 'END_SCREEN') {
      broadcast(r);
    }
  }
}, 50);

httpServer.listen(port, '0.0.0.0', () => console.log(`4v1 server running on port ${port}`));
