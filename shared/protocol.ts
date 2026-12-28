export type Role = 'survivor' | 'ghost';
export type GhostId = 'nun_phantom';
export type SurvivorClass = 'tracker' | 'medic' | 'veil' | 'warden';
export type PlayerStatus = 'ALIVE' | 'HIDDEN' | 'DEAD' | 'ESCAPED';
export type MatchPhase = 'LOBBY' | 'COUNTDOWN' | 'IN_MATCH' | 'END_SCREEN';

export interface PlayerInput {
  moveX: number;
  moveY: number;
  moveZ: number;
  yaw: number;
  pitch: number;
  sprint: boolean;
  abilitySlot: 0 | 1 | null;
  /** Client-side selection only; the server always re-validates the target. */
  abilityTargetId: string | null;
  castReplica: boolean;
  fire: boolean;
  interact: boolean;
  /** Optional monotonically increasing input sequence number for smooth reconciliation. */
  seq?: number;
}

export type AbilityEligibilityReason =
  | 'READY'
  | 'PASSIVE_ALWAYS_ON'
  | 'FULL_HP'
  | 'HP_BELOW_50'
  | 'NO_GHOST_NEAR'
  | 'NO_LINE_OF_SIGHT'
  | 'COOLDOWN'
  | 'NO_CHARGES'
  | 'HIDDEN'
  | 'DEAD';

export interface AbilityEligibility {
  eligible: boolean;
  reason: AbilityEligibilityReason;
  message: string;
}

export interface DeathRemains {
  id: string;
  playerId: string;
  victimName: string;
  survivorClass: SurvivorClass;
  x: number;
  y: number;
  z: number;
  yaw: number;
  floorY: number;
  diedAt: number;
  bloodRadius: number;
}

export interface DecoyReplica {
  id: string;
  ownerId: string;
  ownerName: string;
  survivorClass: SurvivorClass;
  x: number;
  y: number;
  z: number;
  yaw: number;
  floorIndex: 0 | 1 | 2 | 3 | 4;
  spawnedAt: number;
  expiresAt: number;
}

export interface PlayerSnapshot {
  id: string;
  name: string;
  role: Role | null;
  ghostId: GhostId | null;
  survivorClass: SurvivorClass | null;
  status: PlayerStatus;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  hp: number;
  maxHp: number;
  stamina: number;
  cooldowns: [number, number, number, number, number];
  usesLeft: [number, number, number, number, number];
  teleportChargesLeft: number;
  hypnotizeChargesLeft: number;
  maxChargesPerMatch: number;
  weaponCooldown: number;
  knifeSwingUntil: number;
  abilityEligibility: AbilityEligibility;
  canFreezeGhost: boolean;
  flareActive: boolean;
  dashActive: boolean;
  antiGravActive: boolean;
  antiGravTime: number;
  hiddenSpotId: string | null;
  flashlightOn: boolean;
  hasKey: boolean;
  invisibleUntil: number;
  frozenUntil: number;
  hypnotizedUntil: number;
  hypnotizedByX: number;
  hypnotizedByY: number;
  hypnotizedByZ: number;
  wallPhaseUntil: number;
  teleportPendingUntil: number;
  radarPulseUntil: number;
  replicaCooldown: number;
  replicaExpiresAt: number;
  privateNotice: string | null;
  privateNoticeUntil: number;
  lastInputSeq?: number;
}

export type GhostAbilityAction = 'teleport' | 'hypnotize' | 'knife' | 'replica' | 'unknown';

export interface AbilityFeedback {
  actorId: string;
  action: GhostAbilityAction;
  accepted: boolean;
  reason: string;
  message: string;
  at: number;
}

export type EscapeMode = 'ALL_ALIVE_OR_TIMER' | 'ALL_ALIVE_STRICT';
export type MatchOutcome = 'GHOST_WINS' | 'SURVIVORS_WIN' | null;

export interface DroppedKeyPos {
  x: number;
  y: number;
  z: number;
  floor: number;
}

export interface KeyStateSnapshot {
  pickedUp: boolean;
  holderId: string | null;
  droppedAt: DroppedKeyPos | null;
}

export interface EscapeDoorStateSnapshot {
  unlocked: boolean;
  unlockedBy: string | null;
  escapedIds: string[];
  extractionEndsAt: number | null;
  matchOutcome: MatchOutcome;
  winReason: string | null;
}

export interface KeySnapshot {
  id: string;
  label: string;
  x: number;
  y: number;
  z: number;
  floor: number;
  pickedUpBy: string | null;
}

export interface EscapeDoorSnapshot {
  id: string;
  label: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  floor: number;
  unlocked: boolean;
}

export interface ProjectileSnapshot {
  id: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

export type WorldEvent =
  | { kind: 'heal_pulse'; id: string; x: number; y: number; z: number; radius: number; until: number }
  | { kind: 'teleport_warn'; id: string; x: number; y: number; z: number; until: number }
  | { kind: 'lure_sound'; id: string; x: number; y: number; z: number; sound: 'footsteps' | 'door' | 'whisper'; until: number }
  | { kind: 'hit_spark'; id: string; x: number; y: number; z: number; until: number }
  | { kind: 'replica_shatter'; id: string; x: number; y: number; z: number; until: number }
  | { kind: 'blood_burst'; id: string; x: number; y: number; z: number; lethal: boolean; until: number };

export interface RoomSnapshot {
  code: string;
  phase: MatchPhase;
  tick: number;
  serverTime: number;
  hostId: string;
  players: PlayerSnapshot[];
  replicas: DecoyReplica[];
  remains: DeathRemains[];
  winner: 'SURVIVORS' | 'GHOST' | null;
  openedSpotId: string | null;
  openedSpotTimer: number;
  openDoors: string[];
  keys: KeySnapshot[];
  escapeDoors: EscapeDoorSnapshot[];
  keyState: KeyStateSnapshot;
  escapeDoor: EscapeDoorStateSnapshot;
  projectiles: ProjectileSnapshot[];
  events: WorldEvent[];
  healPulseUntil: number;
  lastHealedIds: string[];
  notice: string | null;
  noticeUntil: number;
  abilityFeedback: AbilityFeedback | null;
}

export type HighPriorityEvent =
  | { kind: 'knife_strike'; actorId: string; hit: boolean; targetId?: string; lethal?: boolean; x: number; y: number; z: number }
  | { kind: 'player_killed'; victimId: string; victimName: string; x: number; y: number; z: number; floorY: number }
  | { kind: 'ability_cast'; actorId: string; ability: string; accepted: boolean }
  | { kind: 'key_pickup'; actorId: string; actorName: string }
  | { kind: 'key_dropped'; floor: number; x: number; y: number; z: number }
  | { kind: 'door_unlocked'; actorId: string; floor: number }
  | { kind: 'door_toggle'; doorId: string; open: boolean };

export type ClientMessage =
  | { type: 'CREATE_ROOM'; name: string }
  | { type: 'JOIN_ROOM'; code: string; name: string }
  | { type: 'START_MATCH' }
  | { type: 'INPUT'; input: PlayerInput }
  | { type: 'RESTART_ROOM' }
  | { type: 'PING'; t: number };

export type ServerMessage =
  | { type: 'WELCOME'; playerId: string }
  | { type: 'ERROR'; message: string }
  | { type: 'PONG'; t: number }
  | { type: 'EVENT'; event: HighPriorityEvent }
  | { type: 'SNAPSHOT'; room: RoomSnapshot };
