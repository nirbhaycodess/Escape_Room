export type Role = 'survivor' | 'ghost';
export type GhostId = 'plush_doll' | 'wraith';
export type PlayerStatus = 'ALIVE' | 'DOWNED' | 'ESCAPED';
export type MatchPhase = 'LOBBY' | 'COUNTDOWN' | 'IN_MATCH' | 'END_SCREEN';
export interface PlayerInput { moveX: number; moveZ: number; yaw: number; sprint: boolean; abilitySlot: 0 | 1 | null; }
export interface PlayerSnapshot { id: string; name: string; role: Role; ghostId: GhostId; status: PlayerStatus; x: number; y: number; z: number; yaw: number; hp: number; stamina: number; cooldowns: [number, number]; flareActive: boolean; dashActive: boolean; }
export interface RoomSnapshot { code: string; phase: MatchPhase; tick: number; hostId: string; players: PlayerSnapshot[]; winner: 'SURVIVORS' | 'GHOST' | null; }
export type ClientMessage =
  | { type: 'CREATE_ROOM'; name: string; role: Role; ghostId: GhostId }
  | { type: 'JOIN_ROOM'; code: string; name: string; role: Role; ghostId: GhostId }
  | { type: 'SELECT_LOADOUT'; role: Role; ghostId: GhostId }
  | { type: 'START_MATCH' } | { type: 'INPUT'; input: PlayerInput } | { type: 'RESTART_ROOM' };
export type ServerMessage = { type: 'WELCOME'; playerId: string } | { type: 'ERROR'; message: string } | { type: 'SNAPSHOT'; room: RoomSnapshot };
