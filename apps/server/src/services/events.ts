import { MAX_EVENTS, scoreCard, type CardLayout, type EventTemplateDto, type RoomEventDto } from '@dota-bingo/shared';
import type pg from 'pg';
import { isUniqueViolation, tx, type Db } from '../db';
import { conflict, forbidden, notFound } from '../errors';
import { insertMessage, type NewMessage } from './chat';
import { lockOwnedRoom, type Ctx, type RoomRow } from './context';
import { listRoomEvents } from './rooms';

export async function listTemplates(db: Db): Promise<EventTemplateDto[]> {
  const { rows } = await db.query<EventTemplateDto>(
    'SELECT id, title, description, category, phase, rarity, icon FROM event_templates ORDER BY category, title',
  );
  return rows;
}

function assertDraft(room: RoomRow) {
  if (room.status !== 'DRAFT') {
    throw conflict('pool_frozen', room.status === 'LOBBY'
      ? 'The event pool is frozen. Return the room to draft to change it.'
      : 'Events cannot be changed after the match has started');
  }
}

const duplicateTitle = () => conflict('duplicate_event', 'This room already has an event with that title');

type AddInput =
  | { templateIds: string[] }
  | { custom: { title: string; description: string | null; category: string; phase?: string | null | undefined; rarity: string } }
  | { copyFromRoomId: string };

export async function addEvents(ctx: Ctx, roomId: string, userId: string, input: AddInput): Promise<RoomEventDto[]> {
  try {
    return await tx(ctx.pool, async (client) => {
      assertDraft(await lockOwnedRoom(client, roomId, userId));
      if ('custom' in input) {
        const c = input.custom;
        await client.query(
          'INSERT INTO room_events (room_id, title, description, category, rarity, phase) VALUES ($1, $2, $3, $4, $5, $6)',
          [roomId, c.title, c.description, c.category, c.rarity, c.phase ?? null],
        );
      } else if ('templateIds' in input) {
        // Events already in the pool are skipped, so "add all" is safe to repeat.
        await client.query(
          `INSERT INTO room_events (room_id, template_id, title, description, category, rarity, phase)
           SELECT $1, t.id, t.title, t.description, t.category, t.rarity, t.phase FROM event_templates t
           WHERE t.id = ANY($2::uuid[]) ON CONFLICT DO NOTHING`,
          [roomId, input.templateIds],
        );
      } else {
        const source = await client.query<{ host_id: string }>('SELECT host_id FROM rooms WHERE id = $1', [input.copyFromRoomId]);
        if (!source.rows[0]) throw notFound('Room not found');
        if (source.rows[0].host_id !== userId) throw forbidden('You can only copy your own rooms');
        await client.query(
          `INSERT INTO room_events (room_id, template_id, title, description, category, rarity, phase)
           SELECT $1, template_id, title, description, category, rarity, phase FROM room_events WHERE room_id = $2
           ON CONFLICT DO NOTHING`,
          [roomId, input.copyFromRoomId],
        );
      }
      const events = await listRoomEvents(client, roomId);
      if (events.length > MAX_EVENTS) throw conflict('too_many_events', `A room can hold at most ${MAX_EVENTS} events`);
      return events;
    });
  } catch (err) {
    if (isUniqueViolation(err, 'room_events_title_key')) throw duplicateTitle();
    throw err;
  }
}

async function findEvent(client: pg.PoolClient, roomId: string, eventId: string) {
  const { rows } = await client.query<{ id: string; title: string; verified_at: Date | null; failed_at: Date | null }>(
    'SELECT id, title, verified_at, failed_at FROM room_events WHERE id = $1 AND room_id = $2',
    [eventId, roomId],
  );
  if (!rows[0]) throw notFound('Event not found');
  return rows[0];
}

export async function updateEvent(
  ctx: Ctx,
  roomId: string,
  userId: string,
  eventId: string,
  patch: Partial<{ title: string; description: string | null; category: string; phase: string | null; rarity: string }>,
): Promise<RoomEventDto[]> {
  try {
    return await tx(ctx.pool, async (client) => {
      assertDraft(await lockOwnedRoom(client, roomId, userId));
      await findEvent(client, roomId, eventId);
      const keys = (['title', 'description', 'category', 'phase', 'rarity'] as const).filter((k) => patch[k] !== undefined);
      if (keys.length) {
        // An edited event no longer matches its library template.
        await client.query(
          `UPDATE room_events SET template_id = NULL, ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`,
          [eventId, ...keys.map((k) => patch[k])],
        );
      }
      return listRoomEvents(client, roomId);
    });
  } catch (err) {
    if (isUniqueViolation(err, 'room_events_title_key')) throw duplicateTitle();
    throw err;
  }
}

export async function deleteEvent(ctx: Ctx, roomId: string, userId: string, eventId: string): Promise<RoomEventDto[]> {
  return tx(ctx.pool, async (client) => {
    assertDraft(await lockOwnedRoom(client, roomId, userId));
    await findEvent(client, roomId, eventId);
    await client.query('DELETE FROM room_events WHERE id = $1', [eventId]);
    return listRoomEvents(client, roomId);
  });
}

export async function verifiedMap(db: Db, roomId: string): Promise<Map<string, number>> {
  const { rows } = await db.query<{ id: string; verified_at: Date }>(
    'SELECT id, verified_at FROM room_events WHERE room_id = $1 AND verified_at IS NOT NULL',
    [roomId],
  );
  return new Map(rows.map((r) => [r.id, r.verified_at.getTime()]));
}

export interface VerifyResult {
  changed: boolean;
  eventId: string;
  title: string;
  verifiedAt: string | null;
  affectedCards: number;
  newBingoNames: string[];
  messages: NewMessage[];
}

export interface FailResult {
  changed: boolean;
  title: string;
  failedAt: string | null;
  messages: NewMessage[];
}

/**
 * Marks an event as failed (it did not happen and no longer can) or takes that back.
 * A failed event is simply not confirmed, so no score changes.
 */
export async function setEventFailed(ctx: Ctx, roomId: string, userId: string, eventId: string, failed: boolean): Promise<FailResult> {
  return tx(ctx.pool, async (client) => {
    const room = await lockOwnedRoom(client, roomId, userId);
    if (room.status !== 'LIVE') {
      throw conflict('wrong_state', room.status === 'FINISHED' ? 'This match is finished. Results are final.' : 'Events can be marked once the match is live');
    }
    const event = await findEvent(client, roomId, eventId);
    if (failed && event.verified_at) throw conflict('already_confirmed', 'This event is confirmed. Undo the confirmation first.');
    if (!!event.failed_at === failed) return { changed: false, title: event.title, failedAt: event.failed_at?.toISOString() ?? null, messages: [] };

    const updated = await client.query<{ failed_at: Date | null }>(
      `UPDATE room_events SET failed_at = CASE WHEN $2 THEN date_trunc('milliseconds', clock_timestamp()) END WHERE id = $1 RETURNING failed_at`,
      [eventId, failed],
    );
    await client.query('INSERT INTO event_audit_log (room_id, room_event_id, actor_id, action) VALUES ($1, $2, $3, $4)', [
      roomId, eventId, userId, failed ? 'failed' : 'unfailed',
    ]);
    const text = failed ? `${event.title} — failed. It can no longer happen this match.` : `Correction: ${event.title} is still possible.`;
    return {
      changed: true,
      title: event.title,
      failedAt: updated.rows[0]!.failed_at?.toISOString() ?? null,
      messages: [await insertMessage(client, roomId, 'system', text)],
    };
  });
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Confirms an event or undoes a confirmation, then recomputes every card in the room from
 * the full set of confirmed events. Nothing is incremented, so a correction removes exactly
 * the points, lines and bonuses that no longer hold.
 */
export async function setEventVerified(ctx: Ctx, roomId: string, userId: string, eventId: string, verified: boolean): Promise<VerifyResult> {
  return tx(ctx.pool, async (client) => {
    const room = await lockOwnedRoom(client, roomId, userId);
    if (room.status !== 'LIVE') {
      throw conflict('wrong_state', room.status === 'FINISHED' ? 'This match is finished. Results are final.' : 'Events can be confirmed once the match is live');
    }
    const event = await findEvent(client, roomId, eventId);
    const base = { eventId, title: event.title, affectedCards: 0, newBingoNames: [], messages: [] };
    if (!!event.verified_at === verified) return { ...base, changed: false, verifiedAt: event.verified_at?.toISOString() ?? null };

    // Milliseconds only: JavaScript dates cannot hold more, and ties must compare equal on both sides.
    const updated = await client.query<{ verified_at: Date | null }>(
      `UPDATE room_events
       SET verified_at = CASE WHEN $2 THEN date_trunc('milliseconds', clock_timestamp()) END,
           verified_by = CASE WHEN $2 THEN $3::uuid END,
           failed_at = NULL
       WHERE id = $1 RETURNING verified_at`,
      [eventId, verified, userId],
    );
    await client.query('INSERT INTO event_audit_log (room_id, room_event_id, actor_id, action) VALUES ($1, $2, $3, $4)', [
      roomId, eventId, userId, verified ? 'verified' : 'unverified',
    ]);

    const confirmed = await verifiedMap(client, roomId);
    const cards = await client.query<{ id: string; layout: CardLayout; bingo_count: number; display_name: string; is_banned: boolean }>(
      `SELECT c.id, c.layout, c.bingo_count, p.display_name, p.is_banned
       FROM bingo_cards c JOIN participants p ON p.id = c.participant_id
       WHERE c.room_id = $1 ORDER BY c.id FOR UPDATE OF c`,
      [roomId],
    );

    const ids: string[] = [];
    const scores: number[] = [];
    const bingos: number[] = [];
    const firsts: (Date | null)[] = [];
    const newBingoNames: string[] = [];
    let affected = 0;
    let near = 0;
    for (const card of cards.rows) {
      const s = scoreCard(card.layout, confirmed);
      if (!card.is_banned && s.bingoCount === 0 && s.distance === 1) near++;
      if (!card.layout.includes(eventId)) continue;
      // Banned players' cards stay correct too, in case the host lifts the ban.
      if (!card.is_banned) affected++;
      ids.push(card.id);
      scores.push(s.score);
      bingos.push(s.bingoCount);
      firsts.push(s.firstBingoAt === null ? null : new Date(s.firstBingoAt));
      if (!card.is_banned && s.bingoCount > card.bingo_count) newBingoNames.push(card.display_name);
    }
    if (ids.length) {
      await client.query(
        `UPDATE bingo_cards c SET score = v.score, bingo_count = v.bingo_count, first_bingo_at = v.first_bingo_at, updated_at = now()
         FROM unnest($1::uuid[], $2::int[], $3::int[], $4::timestamptz[]) AS v(id, score, bingo_count, first_bingo_at)
         WHERE c.id = v.id`,
        [ids, scores, bingos, firsts],
      );
    }

    const messages: NewMessage[] = [];
    if (verified) {
      let text = `${event.title} — confirmed. ${plural(affected, 'card', 'cards')} updated.`;
      if (near > 0) text += ` ${plural(near, 'player is', 'players are')} one square away from bingo.`;
      messages.push(await insertMessage(client, roomId, 'system', text));
      if (newBingoNames.length) {
        const shown = newBingoNames.slice(0, 3).join(', ');
        const rest = newBingoNames.length - 3;
        const who = rest > 0 ? `${shown} and ${plural(rest, 'other', 'others')}` : shown;
        messages.push(await insertMessage(client, roomId, 'bingo', `${who} just achieved BINGO!`));
      }
    } else {
      messages.push(await insertMessage(client, roomId, 'system', `Correction: ${event.title} was not confirmed after all. ${plural(affected, 'card', 'cards')} updated.`));
    }

    return {
      changed: true,
      eventId,
      title: event.title,
      verifiedAt: updated.rows[0]!.verified_at?.toISOString() ?? null,
      affectedCards: affected,
      newBingoNames,
      messages,
    };
  });
}
