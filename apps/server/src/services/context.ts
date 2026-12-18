import type pg from 'pg';
import type { Config } from '../config';
import { forbidden, notFound } from '../errors';

export interface Ctx {
  pool: pg.Pool;
  config: Config;
}

/** Who is asking. Either, both or neither may be set. */
export interface Viewer {
  userId?: string;
  guestId?: string;
}

export interface RoomRow {
  id: string;
  host_id: string;
  tournament_id: string | null;
  slug: string;
  name: string;
  tournament_name: string | null;
  team_a: string;
  team_b: string;
  match_number: number;
  stream_url: string | null;
  status: 'DRAFT' | 'LOBBY' | 'LIVE' | 'FINISHED';
  chat_enabled: boolean;
  scheduled_start_at: Date | null;
  lobby_opened_at: Date | null;
  started_at: Date | null;
  finished_at: Date | null;
  created_at: Date;
}

/**
 * Locks the room row for the rest of the transaction.
 * SHARE: player actions, which may run side by side. EXCLUSIVE: anything that changes room state.
 */
export async function lockRoom(client: pg.PoolClient, roomId: string, mode: 'SHARE' | 'EXCLUSIVE'): Promise<RoomRow> {
  const lock = mode === 'SHARE' ? 'FOR SHARE' : 'FOR NO KEY UPDATE';
  const { rows } = await client.query<RoomRow>(`SELECT * FROM rooms WHERE id = $1 ${lock}`, [roomId]);
  if (!rows[0]) throw notFound('Room not found');
  return rows[0];
}

export async function lockOwnedRoom(client: pg.PoolClient, roomId: string, userId: string): Promise<RoomRow> {
  const room = await lockRoom(client, roomId, 'EXCLUSIVE');
  if (room.host_id !== userId) throw forbidden('Only the host can do that');
  return room;
}

/** Runs tasks for one room strictly one after another, so broadcasts leave in commit order. */
const queues = new Map<string, Promise<unknown>>();
export function inRoomQueue<T>(roomId: string, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(roomId) ?? Promise.resolve()).then(task, task);
  const settled = run.catch(() => {});
  queues.set(roomId, settled);
  void settled.then(() => {
    if (queues.get(roomId) === settled) queues.delete(roomId);
  });
  return run;
}

export const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
