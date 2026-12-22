import type { ClientMessage, GhostId, PlayerInput, Role, RoomSnapshot, ServerMessage } from '../../shared/protocol';
export class MatchClient {
  private ws: WebSocket; public playerId = ''; public room: RoomSnapshot | null = null;
  private pending: ClientMessage[] = [];
  private onUpdate: (room: RoomSnapshot | null) => void;
  private onError: (message: string) => void;
  constructor(url: string, onUpdate: (room: RoomSnapshot | null) => void, onError = (message: string) => alert(message)) {
    this.onUpdate = onUpdate;
    this.onError = onError;
    this.ws = new WebSocket(url);
    this.ws.addEventListener('open', () => { for (const msg of this.pending) this.ws.send(JSON.stringify(msg)); this.pending = []; });
    this.ws.addEventListener('error', () => this.onError('Cannot connect to the game server. Start server with: npm run dev'));
    this.ws.addEventListener('close', () => this.onError('Game server disconnected.'));
    this.ws.addEventListener('message', (event) => { const msg = JSON.parse(String(event.data)) as ServerMessage; if (msg.type === 'WELCOME') this.playerId = msg.playerId; else if (msg.type === 'SNAPSHOT') { this.room = msg.room; this.onUpdate(msg.room); } else this.onError(msg.message); });
  }
  send(msg: ClientMessage): void { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg)); else if (this.ws.readyState === WebSocket.CONNECTING) this.pending.push(msg); }
  createRoom(name: string, role: Role, ghostId: GhostId) { this.send({ type: 'CREATE_ROOM', name, role, ghostId }); }
  joinRoom(code: string, name: string, role: Role, ghostId: GhostId) { this.send({ type: 'JOIN_ROOM', code, name, role, ghostId }); }
  startMatch() { this.send({ type: 'START_MATCH' }); }
  restartRoom() { this.send({ type: 'RESTART_ROOM' }); }
  sendInput(input: PlayerInput) { this.send({ type: 'INPUT', input }); }
}
