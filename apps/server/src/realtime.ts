import type { Server as HttpServer } from 'node:http';
import type { ClientToServerEvents, ServerToClientEvents } from '@dota-bingo/shared';
import type { RequestHandler } from 'express';
import type { Session, SessionData } from 'express-session';
import { Server } from 'socket.io';
import { UUID_RE } from './db';
import type { Ctx } from './services/context';

interface SocketData {
  roomId?: string;
  participantId?: string;
  /** One person in several tabs counts once. */
  presenceKey: string;
}

type Io = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

const roomChannel = (id: string) => `room:${id}`;
const hostChannel = (id: string) => `host:${id}`;
const participantChannel = (id: string) => `participant:${id}`;

/**
 * Sockets are receive-only. The single client message, room:subscribe, checks access and
 * joins channels. Every change to game state goes through the REST API.
 */
export class Realtime {
  readonly io: Io;
  private presenceTimers = new Map<string, NodeJS.Timeout>();

  constructor(server: HttpServer, ctx: Ctx, sessionMiddleware: RequestHandler) {
    this.io = new Server(server, {
      serveClient: false,
      maxHttpBufferSize: 10_000,
      // Browsers always send Origin on WebSocket handshakes; anything else is not our site.
      allowRequest: (req, done) => done(null, req.headers.origin === ctx.config.appOrigin),
    });
    this.io.engine.use(sessionMiddleware);

    this.io.on('connection', (socket) => {
      const session = (socket.request as unknown as { session?: Session & Partial<SessionData> }).session;
      const viewer = { userId: session?.userId, guestId: session?.guestId };
      socket.data.presenceKey = viewer.guestId ?? viewer.userId ?? socket.id;

      socket.on('room:subscribe', async (roomId, ack) => {
        const reply = typeof ack === 'function' ? ack : () => {};
        try {
          if (typeof roomId !== 'string' || !UUID_RE.test(roomId)) return reply({ ok: false });
          const { rows } = await ctx.pool.query<{ status: string; host_id: string; participant_id: string | null; is_banned: boolean | null }>(
            `SELECT r.status, r.host_id, p.id AS participant_id, p.is_banned
             FROM rooms r LEFT JOIN participants p ON p.room_id = r.id AND p.guest_session_id = $2
             WHERE r.id = $1`,
            [roomId, viewer.guestId ?? null],
          );
          const room = rows[0];
          const isHost = !!room && room.host_id === viewer.userId;
          if (!room || room.is_banned || (room.status === 'DRAFT' && !isHost)) return reply({ ok: false });

          if (socket.data.roomId && socket.data.roomId !== roomId) {
            await socket.leave(roomChannel(socket.data.roomId));
            await socket.leave(hostChannel(socket.data.roomId));
            if (socket.data.participantId) await socket.leave(participantChannel(socket.data.participantId));
            this.schedulePresence(socket.data.roomId);
          }
          socket.data.roomId = roomId;
          socket.data.participantId = room.participant_id ?? undefined;
          await socket.join(roomChannel(roomId));
          if (isHost) await socket.join(hostChannel(roomId));
          if (room.participant_id) await socket.join(participantChannel(room.participant_id));
          this.schedulePresence(roomId);
          reply({ ok: true });
        } catch (err) {
          console.error('[socket] subscribe failed:', (err as Error).message);
          reply({ ok: false });
        }
      });

      socket.on('disconnect', () => {
        if (socket.data.roomId) this.schedulePresence(socket.data.roomId);
      });
    });
  }

  emit<E extends keyof ServerToClientEvents>(roomId: string, event: E, ...args: Parameters<ServerToClientEvents[E]>) {
    this.io.to(roomChannel(roomId)).emit(event, ...args);
  }

  /** Only the room host's own connections. */
  emitToHost<E extends keyof ServerToClientEvents>(roomId: string, event: E, ...args: Parameters<ServerToClientEvents[E]>) {
    this.io.to(hostChannel(roomId)).emit(event, ...args);
  }

  emitToParticipant<E extends keyof ServerToClientEvents>(participantId: string, event: E, ...args: Parameters<ServerToClientEvents[E]>) {
    this.io.to(participantChannel(participantId)).emit(event, ...args);
  }

  private socketsIn(roomId: string) {
    const ids = this.io.sockets.adapter.rooms.get(roomChannel(roomId)) ?? new Set<string>();
    return [...ids].map((id) => this.io.sockets.sockets.get(id)).filter((s) => !!s);
  }

  /** Participants of this room with at least one open socket. */
  connectedParticipants(roomId: string): Set<string> {
    return new Set(this.socketsIn(roomId).map((s) => s.data.participantId).filter((id): id is string => !!id));
  }

  /** Presence comes from live connections only; nothing about it is stored. */
  onlineCount(roomId: string): number {
    return new Set(this.socketsIn(roomId).map((s) => s.data.presenceKey)).size;
  }

  private schedulePresence(roomId: string) {
    if (this.presenceTimers.has(roomId)) return;
    const timer = setTimeout(() => {
      this.presenceTimers.delete(roomId);
      this.emit(roomId, 'presence:updated', { onlineCount: this.onlineCount(roomId) });
    }, 750);
    timer.unref();
    this.presenceTimers.set(roomId, timer);
  }

  disconnectParticipant(participantId: string) {
    this.io.in(participantChannel(participantId)).disconnectSockets(true);
  }

  async close() {
    for (const t of this.presenceTimers.values()) clearTimeout(t);
    await this.io.close();
  }
}
