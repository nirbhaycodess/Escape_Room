import type { ClientMessage, HighPriorityEvent, PlayerInput, RoomSnapshot, ServerMessage } from '../../shared/protocol';

function normalizeGhostIds(room: RoomSnapshot): RoomSnapshot {
  return {
    ...room,
    replicas: Array.isArray(room.replicas) ? room.replicas : [],
    players: room.players.map((player) => ({
      ...player,
      ghostId: player.role === 'ghost' ? 'nun_phantom' : null,
    })),
  };
}

export interface GhostAbilitySync {
  teleportChargesLeft: number;
  hypnotizeChargesLeft: number;
  maxChargesPerMatch: number;
}

type ConnectionState = 'connecting' | 'connected' | 'disconnected';
type ReconnectDetails = { code: string | null; name: string };

export function normalizeWebSocketUrl(value?: string): string {
  const url = (value?.trim() || 'ws://localhost:8080')
    .replace(/^https:/i, 'wss:')
    .replace(/^http:/i, 'ws:');
  return url.replace(/\/+$/, '');
}

export class MatchClient {
  private ws!: WebSocket;
  private readonly url: string;
  private pending: ClientMessage[] = [];
  private reconnectDetails: ReconnectDetails | null = null;
  public playerId = '';
  public pingMs: number | null = null;
  public room: RoomSnapshot | null = null;
  private onUpdate: (room: RoomSnapshot) => void;
  private onConnection: (state: ConnectionState, message: string) => void;
  private onError: (message: string) => void;
  private onReset?: () => void;
  private onEvent?: (event: HighPriorityEvent) => void;
  private onPing?: (pingMs: number) => void;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private destroyed = false;
  private paused = false;

  constructor(
    url: string,
    onUpdate: (room: RoomSnapshot) => void,
    onConnection: (state: ConnectionState, message: string) => void,
    onError: (message: string) => void,
    onReset?: () => void,
    onEvent?: (event: HighPriorityEvent) => void,
    onPing?: (pingMs: number) => void,
  ) {
    this.url = normalizeWebSocketUrl(url);
    this.onUpdate = onUpdate;
    this.onConnection = onConnection;
    this.onError = onError;
    this.onReset = onReset;
    this.onEvent = onEvent;
    this.onPing = onPing;
    this.connect();

    // 10s PING/PONG heartbeat measures live RTT pingMs & keeps free-tier hosts awake
    this.pingTimer = setInterval(() => {
      this.sendPing();
    }, 10_000);

    // Mobile background/screen-lock & bfcache reconnect resilience
    document.addEventListener('visibilitychange', this.handleResume);
    window.addEventListener('pageshow', this.handleResume);
  }

  private sendPing(): void {
    if (this.paused) return;
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'PING', t: performance.now() } satisfies ClientMessage));
    }
  }

  private handleResume = (): void => {
    if (this.destroyed || this.paused || document.visibilityState === 'hidden') return;
    if (this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
      if (this.reconnectTimer) return;
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (!this.destroyed && !this.paused && (this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING)) {
          this.reconnect();
        }
      }, 350);
    }
  };

  /**
   * Disconnect cleanly for pure offline MAP_EXPLORE mode:
   * no open WebSocket, no room snapshots, no reconnect pings.
   */
  enterOffline(): void {
    this.paused = true;
    this.pending = [];
    this.room = null;
    this.pingMs = null;
    this.reconnectDetails = null;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      this.ws?.close();
    } catch { /* ignore */ }
    this.onReset?.();
    this.onConnection('disconnected', 'Offline Explore Mode — not connected to multiplayer server.');
  }

  /** Re-enable WebSocket connection when leaving offline MAP_EXPLORE back to lobby. */
  exitOffline(): void {
    if (!this.paused) return;
    this.paused = false;
    this.room = null;
    this.pingMs = null;
    this.connect();
  }

  get isOfflinePaused(): boolean {
    return this.paused;
  }

  destroy(): void {
    this.destroyed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    document.removeEventListener('visibilitychange', this.handleResume);
    window.removeEventListener('pageshow', this.handleResume);
    try { this.ws.close(); } catch { /* ignore */ }
  }

  get isConnected(): boolean {
    return this.ws.readyState === WebSocket.OPEN;
  }

  private connect(): void {
    this.onConnection('connecting', 'Connecting to the game server…');
    const ws = new WebSocket(this.url);
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.ws !== ws || this.paused) {
        if (this.paused) {
          try { ws.close(); } catch { /* ignore */ }
        }
        return;
      }
      this.onConnection('connected', 'Connected to game server.');
      for (const msg of this.pending) ws.send(JSON.stringify(msg));
      this.pending = [];
      this.sendPing();
    });
    ws.addEventListener('error', () => {
      if (this.ws === ws && !this.paused) this.onConnection('disconnected', 'Could not reach the game server. It may be waking from sleep; retry in a few seconds.');
    });
    ws.addEventListener('close', () => {
      if (this.ws === ws && !this.paused) this.onConnection('disconnected', 'Game server disconnected. Use Wake Server / Reconnect to try again.');
    });
    ws.addEventListener('message', (event) => {
      if (this.ws !== ws || this.paused) return;
      const msg = JSON.parse(String(event.data)) as ServerMessage;
      if (msg.type === 'WELCOME') {
        this.playerId = msg.playerId;
        if (this.reconnectDetails?.code) {
          this.send({
            type: 'JOIN_ROOM',
            code: this.reconnectDetails.code,
            name: this.reconnectDetails.name,
          });
        }
      } else if (msg.type === 'PONG') {
        const rtt = performance.now() - msg.t;
        if (Number.isFinite(rtt) && rtt >= 0 && rtt < 10_000) {
          this.pingMs = Math.round(rtt);
          this.onPing?.(this.pingMs);
        }
      } else if (msg.type === 'EVENT') {
        this.onEvent?.(msg.event);
      } else if (msg.type === 'SNAPSHOT') {
        const room = normalizeGhostIds(msg.room);
        this.room = room;
        if (this.reconnectDetails && room.players.some((player) => player.id === this.playerId)) {
          this.reconnectDetails.code = room.code;
        }
        this.onUpdate(room);
      } else {
        this.onError(msg.message);
      }
    });
  }

  reconnect(): void {
    this.paused = false;
    this.pending = [];
    this.room = null;
    this.pingMs = null;
    this.onReset?.();
    const oldWs = this.ws;
    try {
      oldWs.close();
    } catch {
      // ignore close errors
    }
    this.connect();
  }

  send(msg: ClientMessage): void {
    if (this.paused) return;
    if (this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    } else if (this.ws.readyState === WebSocket.CONNECTING) {
      this.pending.push(msg);
    } else {
      if (msg.type !== 'INPUT' && msg.type !== 'PING') {
        this.onError('Not connected to the game server. Use Wake Server / Reconnect to try again.');
      }
    }
  }

  createRoom(name: string): void {
    this.reconnectDetails = { code: null, name: name.trim() };
    this.send({ type: 'CREATE_ROOM', name: name.trim() });
  }

  joinRoom(code: string, name: string): void {
    const cleanCode = code.trim().toUpperCase();
    const cleanName = name.trim();
    this.reconnectDetails = { code: cleanCode, name: cleanName };
    this.send({ type: 'JOIN_ROOM', code: cleanCode, name: cleanName });
  }

  startMatch(): void { this.send({ type: 'START_MATCH' }); }
  restartRoom(): void { this.send({ type: 'RESTART_ROOM' }); }
  sendInput(input: PlayerInput): void { this.send({ type: 'INPUT', input }); }

  /** Read server-authoritative per-match lifetime charges for the local Ghost HUD. */
  getGhostAbilitySync(): GhostAbilitySync | null {
    const me = this.room?.players.find((player) => player.id === this.playerId);
    if (!me || me.role !== 'ghost') return null;
    return {
      teleportChargesLeft: me.teleportChargesLeft ?? me.usesLeft[0],
      hypnotizeChargesLeft: me.hypnotizeChargesLeft ?? me.usesLeft[1],
      maxChargesPerMatch: me.maxChargesPerMatch ?? 2,
    };
  }
}
