import type { ClientToServerEvents, ServerToClientEvents } from '@dota-bingo/shared';
import { io, type Socket } from 'socket.io-client';

export type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

let socket: AppSocket | undefined;

/** One shared connection. It authenticates with the same session cookie as HTTP. */
export function getSocket(): AppSocket {
  socket ??= io({ transports: ['websocket', 'polling'], reconnectionDelayMax: 5000 });
  return socket;
}

/** The session is read at handshake time, so reconnect after joining a room or signing in. */
export function refreshSocketSession() {
  if (socket?.connected) socket.disconnect().connect();
}
