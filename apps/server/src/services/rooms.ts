import { randomInt } from 'node:crypto';
import { MIN_EVENTS, type RoomDetailDto, type RoomDto, type RoomEventDto, type RoomStatus } from '@dota-bingo/shared';
import type pg from 'pg';
import { isUniqueViolation, tx, UUID_RE, type Db } from '../db';
import { badRequest, conflict, notFound } from '../errors';
import { insertMessage, type NewMessage } from './chat';
import { iso, lockOwnedRoom, type Ctx, type RoomRow, type Viewer } from './context';

interface RoomViewRow extends RoomRow {
  host_username: string;
  tournament_slug: string | null;
  player_count: number;
  card_count: number;
  event_count: number;
}

const ROOM_VIEW = `
  SELECT r.*, u.username AS host_username, t.slug AS tournament_slug,
    (SELECT count(*)::int FROM participants p WHERE p.room_id = r.id AND NOT p.is_banned) AS player_count,
    (SELECT count(*)::int FROM bingo_cards c JOIN participants p ON p.id = c.participant_id
      WHERE c.room_id = r.id AND NOT p.is_banned) AS card_count,
    (SELECT count(*)::int FROM room_events e WHERE e.room_id = r.id) AS event_count
  FROM rooms r
  JOIN users u ON u.id = r.host_id
  LEFT JOIN tournaments t ON t.id = r.tournament_id`;

const toDto = (r: RoomViewRow): RoomDto => ({
  id: r.id,
  slug: r.slug,
  name: r.name,
  hostUsername: r.host_username,
  tournamentSlug: r.tournament_slug,
  tournamentName: r.tournament_name,
  teamA: r.team_a,
  teamB: r.team_b,
  matchNumber: r.match_number,
  streamUrl: r.stream_url,
  status: r.status,
  chatEnabled: r.chat_enabled,
  scheduledStartAt: iso(r.scheduled_start_at),
  lobbyOpenedAt: iso(r.lobby_opened_at),
  startedAt: iso(r.started_at),
  finishedAt: iso(r.finished_at),
  createdAt: r.created_at.toISOString(),
  playerCount: r.player_count,
  cardCount: r.card_count,
  eventCount: r.event_count,
});

export async function getRoomDto(db: Db, roomId: string): Promise<RoomDto> {
  const { rows } = await db.query<RoomViewRow>(`${ROOM_VIEW} WHERE r.id = $1`, [roomId]);
  if (!rows[0]) throw notFound('Room not found');
  return toDto(rows[0]);
}

interface EventRow {
  id: string;
  template_id: string | null;
  title: string;
  description: string | null;
  category: RoomEventDto['category'];
  phase: RoomEventDto['phase'];
  rarity: RoomEventDto['rarity'];
  verified_at: Date | null;
  failed_at: Date | null;
}

/**
 * A room's events. Game phases, failed marks and card counts are the host's working notes:
 * everyone else gets them blank.
 */
export async function listRoomEvents(db: Db, roomId: string, forHost = false): Promise<RoomEventDto[]> {
  const { rows } = await db.query<EventRow>('SELECT * FROM room_events WHERE room_id = $1 ORDER BY category, title', [roomId]);
  const counts = new Map<string, number>();
  if (forHost) {
    const res = await db.query<{ event_id: string; n: number }>(
      `SELECT cell AS event_id, count(*)::int AS n
       FROM bingo_cards c JOIN participants p ON p.id = c.participant_id, jsonb_array_elements_text(c.layout) AS cell
       WHERE c.room_id = $1 AND NOT p.is_banned GROUP BY cell`,
      [roomId],
    );
    for (const r of res.rows) counts.set(r.event_id, r.n);
  }
  return rows.map((e) => ({
    id: e.id,
    templateId: e.template_id,
    title: e.title,
    description: e.description,
    category: e.category,
    phase: forHost ? e.phase : null,
    rarity: e.rarity,
    verifiedAt: iso(e.verified_at),
    failedAt: forHost ? iso(e.failed_at) : null,
    ...(forHost ? { cardCount: counts.get(e.id) ?? 0 } : {}),
  }));
}

/** Looks a room up by slug or ID. Drafts exist only for their host. */
export async function getRoomDetail(db: Db, slugOrId: string, viewer: Viewer): Promise<Omit<RoomDetailDto, 'onlineCount'>> {
  const byId = UUID_RE.test(slugOrId);
  const { rows } = await db.query<RoomViewRow>(`${ROOM_VIEW} WHERE ${byId ? 'r.id' : 'r.slug'} = $1`, [slugOrId.toLowerCase()]);
  const row = rows[0];
  const isHost = !!row && !!viewer.userId && row.host_id === viewer.userId;
  if (!row || (row.status === 'DRAFT' && !isHost)) throw notFound('Room not found');
  return { room: toDto(row), events: await listRoomEvents(db, row.id, isHost), isHost };
}

export async function listRooms(
  db: Db,
  filter: { status?: RoomStatus; tournament?: string; host?: string; mineUserId?: string },
): Promise<RoomDto[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, value: unknown) => {
    params.push(value);
    where.push(sql.replace('?', `$${params.length}`));
  };
  if (filter.mineUserId) add('r.host_id = ?', filter.mineUserId);
  else where.push(`r.status <> 'DRAFT'`);
  if (filter.status) add('r.status = ?', filter.status);
  if (filter.tournament) add('t.slug = ?', filter.tournament);
  if (filter.host) add('lower(u.username) = lower(?)', filter.host);
  const { rows } = await db.query<RoomViewRow>(
    `${ROOM_VIEW} WHERE ${where.join(' AND ')}
     ORDER BY array_position(ARRAY['LIVE', 'LOBBY', 'DRAFT', 'FINISHED'], r.status), r.created_at DESC LIMIT 100`,
    params,
  );
  return rows.map(toDto);
}

const slugify = (s: string) =>
  s.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'room';

const SLUG_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const randomSuffix = (n: number) => Array.from({ length: n }, () => SLUG_ALPHABET[randomInt(SLUG_ALPHABET.length)]).join('');

interface RoomFields {
  name: string;
  tournamentName: string | null;
  teamA: string;
  teamB: string;
  matchNumber: number;
  scheduledStartAt: string | null;
  streamUrl: string | null;
  chatEnabled: boolean;
  tournamentId: string | null;
}

async function insertRoom(client: pg.PoolClient, hostId: string, f: RoomFields): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    await client.query('SAVEPOINT slug');
    try {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO rooms (host_id, tournament_id, slug, name, tournament_name, team_a, team_b, match_number,
                            scheduled_start_at, stream_url, chat_enabled)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [hostId, f.tournamentId, `${slugify(f.name)}-${randomSuffix(4)}`, f.name, f.tournamentName, f.teamA, f.teamB,
         f.matchNumber, f.scheduledStartAt, f.streamUrl, f.chatEnabled],
      );
      return rows[0]!.id;
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT slug');
      if (!isUniqueViolation(err, 'rooms_slug_key') || attempt >= 4) throw err;
    }
  }
}

export async function createRoom(ctx: Ctx, hostId: string, input: RoomFields): Promise<RoomDto> {
  return tx(ctx.pool, async (client) => {
    if (input.tournamentId) {
      const t = await client.query('SELECT 1 FROM tournaments WHERE id = $1', [input.tournamentId]);
      if (!t.rows[0]) throw badRequest('Unknown tournament', { tournamentId: 'Unknown tournament' });
    }
    return getRoomDto(client, await insertRoom(client, hostId, input));
  });
}

const COLUMNS: Record<keyof Omit<RoomFields, 'tournamentId'>, string> = {
  name: 'name',
  tournamentName: 'tournament_name',
  teamA: 'team_a',
  teamB: 'team_b',
  matchNumber: 'match_number',
  scheduledStartAt: 'scheduled_start_at',
  streamUrl: 'stream_url',
  chatEnabled: 'chat_enabled',
};
/** Once the match is live only these may change; a finished room is frozen. */
const LIVE_EDITABLE = new Set(['chatEnabled', 'streamUrl']);

export async function updateRoom(ctx: Ctx, roomId: string, userId: string, patch: Partial<Omit<RoomFields, 'tournamentId'>>): Promise<RoomDto> {
  return tx(ctx.pool, async (client) => {
    const room = await lockOwnedRoom(client, roomId, userId);
    if (room.status === 'FINISHED') throw conflict('room_finished', 'This match is finished and cannot be changed');
    const keys = (Object.keys(patch) as (keyof typeof COLUMNS)[]).filter((k) => patch[k] !== undefined);
    if (room.status === 'LIVE' && keys.some((k) => !LIVE_EDITABLE.has(k))) {
      throw conflict('room_live', 'Match details are locked while the match is live');
    }
    if (keys.length) {
      const sets = keys.map((k, i) => `${COLUMNS[k]} = $${i + 2}`);
      await client.query(`UPDATE rooms SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, [roomId, ...keys.map((k) => patch[k])]);
    }
    return getRoomDto(client, roomId);
  });
}

export interface Transition {
  room: RoomDto;
  messages: NewMessage[];
}

/** DRAFT -> LOBBY. Freezes the event pool. */
export async function openLobby(ctx: Ctx, roomId: string, userId: string): Promise<Transition> {
  return tx(ctx.pool, async (client) => {
    const room = await lockOwnedRoom(client, roomId, userId);
    if (room.status !== 'DRAFT') throw conflict('wrong_state', 'Only a draft room can be opened');
    const { rows } = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM room_events WHERE room_id = $1', [roomId]);
    if (rows[0]!.n < MIN_EVENTS) throw conflict('not_enough_events', `Add at least ${MIN_EVENTS} events before opening the lobby`);
    await client.query(`UPDATE rooms SET status = 'LOBBY', lobby_opened_at = now(), updated_at = now() WHERE id = $1`, [roomId]);
    const message = await insertMessage(client, roomId, 'system', 'The lobby is open. Grab a card and reshuffle until you like it.');
    return { room: await getRoomDto(client, roomId), messages: [message] };
  });
}

/** LOBBY -> DRAFT. Every generated card is thrown away because the pool may now change. */
export async function returnToDraft(ctx: Ctx, roomId: string, userId: string): Promise<Transition> {
  return tx(ctx.pool, async (client) => {
    const room = await lockOwnedRoom(client, roomId, userId);
    if (room.status !== 'LOBBY') throw conflict('wrong_state', 'Only a lobby can be returned to draft');
    await client.query('DELETE FROM bingo_cards WHERE room_id = $1', [roomId]);
    await client.query(`UPDATE rooms SET status = 'DRAFT', lobby_opened_at = NULL, updated_at = now() WHERE id = $1`, [roomId]);
    const message = await insertMessage(client, roomId, 'system', 'The host is changing the events. All cards were reset.');
    return { room: await getRoomDto(client, roomId), messages: [message] };
  });
}

/** LOBBY -> LIVE. One statement locks every card; reshuffles queue behind the room lock and then fail. */
export async function startMatch(ctx: Ctx, roomId: string, userId: string): Promise<Transition> {
  return tx(ctx.pool, async (client) => {
    const room = await lockOwnedRoom(client, roomId, userId);
    if (room.status !== 'LOBBY') throw conflict('wrong_state', 'Open the lobby before starting the match');
    await client.query(`UPDATE rooms SET status = 'LIVE', started_at = now(), updated_at = now() WHERE id = $1`, [roomId]);
    const cards = await client.query('UPDATE bingo_cards SET locked_at = now(), updated_at = now() WHERE room_id = $1', [roomId]);
    const message = await insertMessage(client, roomId, 'system', `The match has started. ${cards.rowCount ?? 0} cards are locked. Good luck!`);
    return { room: await getRoomDto(client, roomId), messages: [message] };
  });
}

/** LIVE -> FINISHED. Writes final ranks; after this the triggers refuse further changes. */
export async function finishMatch(ctx: Ctx, roomId: string, userId: string): Promise<Transition> {
  return tx(ctx.pool, async (client) => {
    const room = await lockOwnedRoom(client, roomId, userId);
    if (room.status !== 'LIVE') throw conflict('wrong_state', 'Only a live match can be finished');
    await client.query(
      `UPDATE bingo_cards c SET final_rank = ranked.rank, updated_at = now()
       FROM (SELECT c2.id, RANK() OVER (ORDER BY c2.score DESC, c2.first_bingo_at ASC NULLS LAST)::int AS rank
             FROM bingo_cards c2 JOIN participants p ON p.id = c2.participant_id
             WHERE c2.room_id = $1 AND NOT p.is_banned) ranked
       WHERE c.id = ranked.id`,
      [roomId],
    );
    const { rows } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM bingo_cards c JOIN participants p ON p.id = c.participant_id
       WHERE c.room_id = $1 AND c.bingo_count > 0 AND NOT p.is_banned`,
      [roomId],
    );
    const n = rows[0]!.n;
    const message = await insertMessage(client, roomId, 'system', `The match has ended. ${n} ${n === 1 ? 'player' : 'players'} achieved bingo.`);
    await client.query(`UPDATE rooms SET status = 'FINISHED', finished_at = now(), updated_at = now() WHERE id = $1`, [roomId]);
    return { room: await getRoomDto(client, roomId), messages: [message] };
  });
}

/** Copies a room's settings and event pool into a fresh draft. */
export async function duplicateRoom(ctx: Ctx, roomId: string, userId: string): Promise<RoomDto> {
  return tx(ctx.pool, async (client) => {
    const source = await lockOwnedRoom(client, roomId, userId);
    const id = await insertRoom(client, userId, {
      name: source.name,
      tournamentName: source.tournament_name,
      teamA: source.team_a,
      teamB: source.team_b,
      matchNumber: Math.min(source.match_number + 1, 99),
      scheduledStartAt: null,
      streamUrl: source.stream_url,
      chatEnabled: source.chat_enabled,
      tournamentId: source.tournament_id,
    });
    await client.query(
      `INSERT INTO room_events (room_id, template_id, title, description, category, rarity, phase)
       SELECT $2, template_id, title, description, category, rarity, phase FROM room_events WHERE room_id = $1`,
      [roomId, id],
    );
    return getRoomDto(client, id);
  });
}
