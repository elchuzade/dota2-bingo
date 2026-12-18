import type { AuditEntryDto, ChatMessageDto, MessageType } from '@dota-bingo/shared';
import { tx, type Db } from '../db';
import { conflict, forbidden, notFound } from '../errors';
import { lockOwnedRoom, type Ctx, type Viewer } from './context';

export type NewMessage = ChatMessageDto;

interface MessageRow {
  id: string;
  message_type: MessageType;
  content: string;
  participant_id: string | null;
  author: string | null;
  created_at: Date;
}

const toDto = (m: MessageRow): ChatMessageDto => ({
  id: m.id,
  type: m.message_type,
  content: m.content,
  author: m.author,
  participantId: m.participant_id,
  createdAt: m.created_at.toISOString(),
});

const MESSAGE_VIEW = `
  SELECT m.id, m.message_type, m.content, m.participant_id, m.created_at, COALESCE(p.display_name, u.username) AS author
  FROM chat_messages m
  LEFT JOIN participants p ON p.id = m.participant_id
  LEFT JOIN users u ON u.id = m.user_id`;

export async function insertMessage(
  db: Db,
  roomId: string,
  type: MessageType,
  content: string,
  from: { participantId?: string; userId?: string } = {},
): Promise<ChatMessageDto> {
  const { rows } = await db.query<{ id: string }>(
    'INSERT INTO chat_messages (room_id, participant_id, user_id, message_type, content) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [roomId, from.participantId ?? null, from.userId ?? null, type, content],
  );
  const view = await db.query<MessageRow>(`${MESSAGE_VIEW} WHERE m.id = $1`, [rows[0]!.id]);
  return toDto(view.rows[0]!);
}

/** The latest messages, oldest first. */
export async function listMessages(db: Db, roomId: string, limit = 80): Promise<ChatMessageDto[]> {
  const { rows } = await db.query<MessageRow>(
    `${MESSAGE_VIEW} WHERE m.room_id = $1 AND m.deleted_at IS NULL AND (p.id IS NULL OR NOT p.is_banned)
     ORDER BY m.created_at DESC LIMIT $2`,
    [roomId, limit],
  );
  return rows.reverse().map(toDto);
}

/**
 * The host posts announcements and is never blocked. Players need to have joined, must not
 * be muted or banned, and chat must be enabled.
 */
export async function postMessage(ctx: Ctx, roomId: string, viewer: Viewer, input: { content: string } | { reaction: string }): Promise<ChatMessageDto> {
  const { rows } = await ctx.pool.query<{ host_id: string; status: string; chat_enabled: boolean }>(
    'SELECT host_id, status, chat_enabled FROM rooms WHERE id = $1',
    [roomId],
  );
  const room = rows[0];
  if (!room) throw notFound('Room not found');
  if (room.status === 'FINISHED') throw conflict('room_finished', 'Chat closed when the match ended');
  const content = 'reaction' in input ? input.reaction : input.content;

  if (viewer.userId && viewer.userId === room.host_id) {
    return insertMessage(ctx.pool, roomId, 'reaction' in input ? 'reaction' : 'announcement', content, { userId: viewer.userId });
  }
  if (room.status === 'DRAFT') throw notFound('Room not found');
  if (!room.chat_enabled) throw forbidden('The host has turned chat off');
  const p = viewer.guestId
    ? await ctx.pool.query<{ id: string; is_muted: boolean; is_banned: boolean }>(
        'SELECT id, is_muted, is_banned FROM participants WHERE room_id = $1 AND guest_session_id = $2',
        [roomId, viewer.guestId],
      )
    : null;
  const participant = p?.rows[0];
  if (!participant) throw forbidden('Join the room to chat');
  if (participant.is_banned) throw forbidden('You were removed from this room');
  if (participant.is_muted) throw forbidden('The host has muted you');
  return insertMessage(ctx.pool, roomId, 'reaction' in input ? 'reaction' : 'chat', content, { participantId: participant.id });
}

export async function deleteMessage(ctx: Ctx, roomId: string, userId: string, messageId: string): Promise<void> {
  await tx(ctx.pool, async (client) => {
    await lockOwnedRoom(client, roomId, userId);
    const res = await client.query('UPDATE chat_messages SET deleted_at = now() WHERE id = $1 AND room_id = $2 AND deleted_at IS NULL', [messageId, roomId]);
    if (!res.rowCount) throw notFound('Message not found');
  });
}

export interface ModerationResult {
  participantId: string;
  deletedMessageIds: string[];
}

/** Banning also hides the player's messages and takes their card off the leaderboard. */
export async function moderate(ctx: Ctx, roomId: string, userId: string, participantId: string, action: 'mute' | 'ban', value: boolean): Promise<ModerationResult> {
  return tx(ctx.pool, async (client) => {
    const room = await lockOwnedRoom(client, roomId, userId);
    if (room.status === 'FINISHED' && action === 'ban') throw conflict('room_finished', 'Results are final; players cannot be removed now');
    const column = action === 'mute' ? 'is_muted' : 'is_banned';
    const res = await client.query(`UPDATE participants SET ${column} = $3 WHERE id = $1 AND room_id = $2`, [participantId, roomId, value]);
    if (!res.rowCount) throw notFound('Player not found');
    let deleted: string[] = [];
    if (action === 'ban' && value) {
      const gone = await client.query<{ id: string }>(
        'UPDATE chat_messages SET deleted_at = now() WHERE participant_id = $1 AND deleted_at IS NULL RETURNING id',
        [participantId],
      );
      deleted = gone.rows.map((r) => r.id);
    }
    return { participantId, deletedMessageIds: deleted };
  });
}

export async function listAudit(db: Db, roomId: string): Promise<AuditEntryDto[]> {
  const { rows } = await db.query<{ id: string; title: string; action: AuditEntryDto['action']; actor: string | null; created_at: Date }>(
    `SELECT a.id, e.title, a.action, u.username AS actor, a.created_at
     FROM event_audit_log a JOIN room_events e ON e.id = a.room_event_id LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.room_id = $1 ORDER BY a.created_at`,
    [roomId],
  );
  return rows.map((r) => ({ id: r.id, eventTitle: r.title, action: r.action, actor: r.actor ?? 'deleted user', createdAt: r.created_at.toISOString() }));
}
