import { randomBytes, randomInt } from 'node:crypto';
import {
  generateLayout, scoreCard, type CardDto, type CardLayout, type LeaderboardDto, type MyCardDto,
  type ParticipantDto, type ParticipantRowDto, type PublicCardDto,
} from '@dota-bingo/shared';
import type pg from 'pg';
import { isUniqueViolation, tx, type Db } from '../db';
import { conflict, forbidden, notFound } from '../errors';
import { iso, lockRoom, type Ctx } from './context';
import { verifiedMap } from './events';
import { getRoomDto, listRoomEvents } from './rooms';

interface ParticipantRow {
  id: string;
  room_id: string;
  display_name: string;
  is_muted: boolean;
  is_banned: boolean;
}

interface CardRow {
  id: string;
  public_id: string;
  participant_id: string;
  layout: CardLayout;
  version: number;
  first_bingo_at: Date | null;
  locked_at: Date | null;
  rank: number;
  total: number;
}

/** Cards with live rank. Banned players are left out, so they never occupy a place. */
const RANKED = `
  SELECT c.*, p.display_name,
    COALESCE(c.final_rank, RANK() OVER (ORDER BY c.score DESC, c.first_bingo_at ASC NULLS LAST))::int AS rank,
    count(*) OVER ()::int AS total
  FROM bingo_cards c JOIN participants p ON p.id = c.participant_id
  WHERE c.room_id = $1 AND NOT p.is_banned`;

function toCardDto(row: CardRow, confirmed: ReadonlyMap<string, number>): CardDto {
  const s = scoreCard(row.layout, confirmed);
  return {
    publicId: row.public_id,
    layout: row.layout,
    version: row.version,
    score: s.score,
    eventCount: s.eventCount,
    bingoCount: s.bingoCount,
    lines: s.lines,
    corners: s.corners,
    fullCard: s.fullCard,
    distance: s.distance,
    firstBingoAt: iso(row.first_bingo_at),
    lockedAt: iso(row.locked_at),
    rank: row.rank,
    totalPlayers: row.total,
  };
}

const toParticipantDto = (p: ParticipantRow): ParticipantDto => ({ id: p.id, displayName: p.display_name, isMuted: p.is_muted });

export async function findParticipant(db: Db, roomId: string, guestId: string | undefined): Promise<ParticipantRow | null> {
  if (!guestId) return null;
  const { rows } = await db.query<ParticipantRow>('SELECT * FROM participants WHERE room_id = $1 AND guest_session_id = $2', [roomId, guestId]);
  return rows[0] ?? null;
}

async function loadCard(db: Db, roomId: string, participantId: string): Promise<CardDto | null> {
  const { rows } = await db.query<CardRow>(`SELECT * FROM (${RANKED}) ranked WHERE participant_id = $2`, [roomId, participantId]);
  return rows[0] ? toCardDto(rows[0], await verifiedMap(db, roomId)) : null;
}

/** Every unbanned player's current card, keyed by participant, for private socket updates. */
export async function loadAllCards(db: Db, roomId: string): Promise<Map<string, CardDto>> {
  const [{ rows }, confirmed] = await Promise.all([db.query<CardRow>(RANKED, [roomId]), verifiedMap(db, roomId)]);
  return new Map(rows.map((r) => [r.participant_id, toCardDto(r, confirmed)]));
}

// No vowels: public IDs cannot spell words.
const ID_ALPHABET = 'bcdfghjkmnpqrstvwxz23456789';
const newPublicId = () => Array.from(randomBytes(10), (b) => ID_ALPHABET[b % ID_ALPHABET.length]).join('');

/** Creates the participant's card or replaces its layout. The caller holds the room lock. */
async function dealCard(client: pg.PoolClient, roomId: string, participantId: string) {
  const { rows } = await client.query<{ id: string }>('SELECT id FROM room_events WHERE room_id = $1', [roomId]);
  const layout = generateLayout(rows.map((r) => r.id), randomInt);
  await client.query(
    `INSERT INTO bingo_cards (public_id, room_id, participant_id, layout) VALUES ($1, $2, $3, $4)
     ON CONFLICT (participant_id) DO UPDATE SET layout = EXCLUDED.layout, version = bingo_cards.version + 1, updated_at = now()`,
    [newPublicId(), roomId, participantId, JSON.stringify(layout)],
  );
}

export interface JoinResult extends MyCardDto {
  created: boolean;
}

/**
 * Joins a room. In LOBBY the player gets a card straight away. In LIVE a newcomer becomes a
 * spectator: they can chat and watch, but no card is dealt.
 */
export async function joinRoom(ctx: Ctx, roomId: string, guestId: string, displayName: string): Promise<JoinResult> {
  try {
    return await tx(ctx.pool, async (client) => {
      const room = await lockRoom(client, roomId, 'SHARE');
      if (room.status === 'DRAFT') throw notFound('Room not found');
      if (room.status === 'FINISHED') throw conflict('room_finished', 'This match is over');

      const host = await client.query<{ username: string }>('SELECT username FROM users WHERE id = $1', [room.host_id]);
      let participant = await findParticipant(client, roomId, guestId);
      if (participant?.is_banned) throw forbidden('You were removed from this room');
      if (!participant && host.rows[0]?.username.toLowerCase() === displayName.toLowerCase()) {
        throw conflict('name_taken', 'That name belongs to the host. Pick another.');
      }

      const created = !participant;
      if (!participant) {
        const { rows } = await client.query<ParticipantRow>(
          'INSERT INTO participants (room_id, guest_session_id, display_name) VALUES ($1, $2, $3) RETURNING *',
          [roomId, guestId, displayName],
        );
        participant = rows[0]!;
      }
      if (room.status === 'LOBBY') {
        const has = await client.query('SELECT 1 FROM bingo_cards WHERE participant_id = $1', [participant.id]);
        if (!has.rows[0]) await dealCard(client, roomId, participant.id);
      }
      return { participant: toParticipantDto(participant), card: await loadCard(client, roomId, participant.id), created };
    });
  } catch (err) {
    if (isUniqueViolation(err, 'participants_name_key')) throw conflict('name_taken', 'Someone in this room already uses that name');
    // Two tabs of one guest joined at once: the other request won, so read its result.
    if (isUniqueViolation(err, 'participants_room_id_guest_session_id_key')) return { ...(await getMyCard(ctx.pool, roomId, guestId)), created: false };
    throw err;
  }
}

export async function getMyCard(db: Db, roomId: string, guestId: string | undefined): Promise<MyCardDto> {
  const participant = await findParticipant(db, roomId, guestId);
  if (!participant) return { participant: null, card: null };
  if (participant.is_banned) throw forbidden('You were removed from this room');
  return { participant: toParticipantDto(participant), card: await loadCard(db, roomId, participant.id) };
}

/** Deals a new layout. Only possible in LOBBY; the shared room lock makes that race-free. */
export async function reshuffle(ctx: Ctx, roomId: string, guestId: string | undefined): Promise<MyCardDto> {
  return tx(ctx.pool, async (client) => {
    const room = await lockRoom(client, roomId, 'SHARE');
    const participant = await findParticipant(client, roomId, guestId);
    if (!participant || room.status === 'DRAFT') throw forbidden('Join the room first');
    if (participant.is_banned) throw forbidden('You were removed from this room');
    if (room.status !== 'LOBBY') throw conflict('cards_locked', 'Cards are locked once the match starts');
    await dealCard(client, roomId, participant.id);
    return { participant: toParticipantDto(participant), card: await loadCard(client, roomId, participant.id) };
  });
}

export async function getLeaderboard(db: Db, roomId: string, limit = 10): Promise<LeaderboardDto> {
  const { rows } = await db.query<{ participant_id: string; display_name: string; rank: number; score: number; bingo_count: number; total: number; bingo_players: number }>(
    `SELECT participant_id, display_name, rank, score, bingo_count, total,
            (count(*) FILTER (WHERE bingo_count > 0) OVER ())::int AS bingo_players
     FROM (${RANKED}) ranked ORDER BY rank, display_name LIMIT $2`,
    [roomId, limit],
  );
  // The window counts ran before LIMIT, so the totals describe the whole room.
  return {
    entries: rows.map((r) => ({ participantId: r.participant_id, displayName: r.display_name, rank: r.rank, score: r.score, bingoCount: r.bingo_count })),
    totalPlayers: rows[0]?.total ?? 0,
    bingoPlayers: rows[0]?.bingo_players ?? 0,
  };
}

/** The public result page. Exposes the nickname and the card, never session identifiers. */
export async function getPublicCard(db: Db, publicId: string): Promise<PublicCardDto> {
  const found = await db.query<{ room_id: string; participant_id: string; status: string; is_banned: boolean }>(
    `SELECT c.room_id, c.participant_id, r.status, p.is_banned
     FROM bingo_cards c JOIN rooms r ON r.id = c.room_id JOIN participants p ON p.id = c.participant_id
     WHERE c.public_id = $1`,
    [publicId],
  );
  const row = found.rows[0];
  // A card becomes public when it locks. Lobby cards can still be reshuffled away.
  if (!row || row.is_banned || (row.status !== 'LIVE' && row.status !== 'FINISHED')) throw notFound('Card not found');
  const { rows } = await db.query<CardRow & { display_name: string }>(`SELECT * FROM (${RANKED}) ranked WHERE participant_id = $2`, [row.room_id, row.participant_id]);
  return {
    card: toCardDto(rows[0]!, await verifiedMap(db, row.room_id)),
    displayName: rows[0]!.display_name,
    room: await getRoomDto(db, row.room_id),
    events: await listRoomEvents(db, row.room_id),
  };
}

export async function listParticipants(db: Db, roomId: string): Promise<ParticipantRowDto[]> {
  const { rows } = await db.query<ParticipantRow & { joined_at: Date; has_card: boolean }>(
    `SELECT p.*, EXISTS (SELECT 1 FROM bingo_cards c WHERE c.participant_id = p.id) AS has_card
     FROM participants p WHERE p.room_id = $1 ORDER BY p.joined_at`,
    [roomId],
  );
  return rows.map((p) => ({ ...toParticipantDto(p), isBanned: p.is_banned, joinedAt: p.joined_at.toISOString(), hasCard: p.has_card }));
}
