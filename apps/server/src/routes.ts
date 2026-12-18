import {
  addEventsSchema, changePasswordSchema, chatSchema, createRoomSchema, importTournamentSchema, inviteSchema,
  joinSchema, loginSchema, moderateSchema, registerSchema, roomListSchema, updateEventSchema, updateRoomSchema, type AppConfigDto, type ChatMessageDto,
} from '@dota-bingo/shared';
import { Router, type Request, type RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { randomUUID } from 'node:crypto';
import { AppError, forbidden, notFound, parse, unauthorized, uuid } from './errors';
import type { LiquipediaClient } from './liquipedia/client';
import type { Realtime } from './realtime';
import * as auth from './services/auth';
import * as cards from './services/cards';
import * as chat from './services/chat';
import { inRoomQueue, type Ctx, type Viewer } from './services/context';
import * as events from './services/events';
import * as rooms from './services/rooms';
import * as tournaments from './services/tournaments';
import { sessionKeyHash } from './session';

const viewerOf = (req: Request): Viewer => ({ userId: req.session.userId, guestId: req.session.guestId });

function userId(req: Request): string {
  if (!req.session.userId) throw unauthorized();
  return req.session.userId;
}

const regenerate = (req: Request) => new Promise<void>((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));

export function createRouter(ctx: Ctx, rt: Realtime, liquipedia: LiquipediaClient | null): Router {
  const { pool, config } = ctx;
  const r = Router();

  const limit = (windowMs: number, max: number, by: 'ip' | 'session', message: string): RequestHandler => {
    if (!config.rateLimits) return (_req, _res, next) => next();
    return rateLimit({
      windowMs,
      limit: max,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => (by === 'session' && (req.session.guestId ?? req.session.userId)) || ipKeyGenerator(req.ip ?? ''),
      handler: (_req, _res, next) => next(new AppError(429, 'rate_limited', message)),
    });
  };
  const MIN = 60_000;
  r.use(limit(MIN, 300, 'ip', 'Too many requests. Slow down a little.'));
  const authLimit = limit(15 * MIN, 20, 'ip', 'Too many attempts. Try again in a few minutes.');
  const joinLimit = limit(10 * MIN, 30, 'ip', 'Too many joins from this network. Try again in a few minutes.');
  const reshuffleLimit = limit(MIN, 30, 'session', 'That is a lot of reshuffling. Give it a moment.');
  const chatLimit = limit(10_000, 5, 'session', 'You are sending messages too fast.');
  const importLimit = limit(MIN, 10, 'session', 'Too many lookups. Try again in a minute.');

  // ---- broadcast helpers. Always called after the transaction has committed. ----

  const sendMessages = (roomId: string, messages: ChatMessageDto[]) => messages.forEach((m) => rt.emit(roomId, 'chat:message', m));

  async function sendStandings(roomId: string) {
    rt.emit(roomId, 'leaderboard:updated', await cards.getLeaderboard(pool, roomId));
    const connected = rt.connectedParticipants(roomId);
    if (!connected.size) return;
    const all = await cards.loadAllCards(pool, roomId);
    for (const id of connected) {
      const card = all.get(id);
      if (card) rt.emitToParticipant(id, 'card:updated', card);
    }
  }

  const hostAction = <T>(req: Request, run: (roomId: string, user: string) => Promise<T>) => {
    const roomId = uuid(req.params.id, 'Room not found');
    const user = userId(req);
    return inRoomQueue(roomId, () => run(roomId, user));
  };

  // ---- configuration ----

  r.get('/config', (_req, res) => {
    const data: AppConfigDto = { hostContactEmail: config.hostContactEmail, tournamentSync: !!liquipedia };
    res.json({ data });
  });

  // ---- authentication ----

  r.get('/auth/invite/:code', authLimit, async (req, res) => {
    res.json({ data: { valid: await auth.checkInvite(pool, String(req.params.code)) } });
  });

  r.post('/auth/register', authLimit, async (req, res) => {
    const user = await auth.register(ctx, parse(registerSchema, req.body));
    const guestId = req.session.guestId;
    await regenerate(req);
    Object.assign(req.session, { userId: user.id, guestId });
    res.status(201).json({ data: user });
  });

  r.post('/auth/login', authLimit, async (req, res) => {
    const user = await auth.login(ctx, parse(loginSchema, req.body));
    // A new session ID on every privilege change defeats session fixation.
    const guestId = req.session.guestId;
    await regenerate(req);
    Object.assign(req.session, { userId: user.id, guestId });
    res.json({ data: user });
  });

  r.post('/auth/logout', async (req, res) => {
    const guestId = req.session.guestId;
    await regenerate(req);
    if (guestId) req.session.guestId = guestId;
    res.json({ data: null });
  });

  r.get('/auth/me', async (req, res) => {
    res.json({ data: req.session.userId ? await auth.getUser(pool, req.session.userId) : null });
  });

  r.post('/auth/password', authLimit, async (req, res) => {
    await auth.changePassword(ctx, userId(req), parse(changePasswordSchema, req.body), sessionKeyHash(req.sessionID));
    res.json({ data: null });
  });

  const admin = async (req: Request) => {
    const user = await auth.getUser(pool, userId(req));
    if (!user?.isAdmin) throw forbidden('Admins only');
    return user;
  };

  r.get('/admin/invites', async (req, res) => {
    await admin(req);
    res.json({ data: await auth.listInvites(pool) });
  });

  r.post('/admin/invites', async (req, res) => {
    const user = await admin(req);
    const invite = await auth.createInvite(pool, { ...parse(inviteSchema, req.body ?? {}), createdBy: user.id });
    res.status(201).json({ data: { ...invite, url: `${config.appOrigin}/register?invite=${invite.code}` } });
  });

  // ---- tournaments ----

  r.get('/tournaments', async (_req, res) => {
    res.json({ data: await tournaments.listTournaments(pool) });
  });

  r.get('/tournaments/:slug', async (req, res) => {
    res.json({ data: await tournaments.getTournament(pool, String(req.params.slug)) });
  });

  r.post('/tournaments/import', importLimit, async (req, res) => {
    userId(req);
    res.json({ data: await tournaments.importTournament(pool, liquipedia, parse(importTournamentSchema, req.body).url) });
  });

  // ---- rooms ----

  r.get('/rooms', async (req, res) => {
    const q = parse(roomListSchema, req.query);
    res.json({ data: await rooms.listRooms(pool, { status: q.status, tournament: q.tournament, host: q.host, mineUserId: q.mine ? userId(req) : undefined }) });
  });

  r.post('/rooms', async (req, res) => {
    res.status(201).json({ data: await rooms.createRoom(ctx, userId(req), parse(createRoomSchema, req.body)) });
  });

  r.get('/rooms/:slug', async (req, res) => {
    const detail = await rooms.getRoomDetail(pool, String(req.params.slug), viewerOf(req));
    res.json({ data: { ...detail, onlineCount: rt.onlineCount(detail.room.id) } });
  });

  r.patch('/rooms/:id', async (req, res) => {
    const room = await hostAction(req, async (roomId, user) => {
      const updated = await rooms.updateRoom(ctx, roomId, user, parse(updateRoomSchema, req.body));
      rt.emit(roomId, 'room:updated', updated);
      return updated;
    });
    res.json({ data: room });
  });

  const transition = (
    path: string,
    run: (ctx: Ctx, roomId: string, user: string) => Promise<rooms.Transition>,
    event: 'room:lobby_opened' | 'room:updated' | 'room:started' | 'room:finished',
    standings: boolean,
  ) =>
    r.post(`/rooms/:id/${path}`, async (req, res) => {
      const room = await hostAction(req, async (roomId, user) => {
        const result = await run(ctx, roomId, user);
        rt.emit(roomId, event, result.room);
        sendMessages(roomId, result.messages);
        if (standings) await sendStandings(roomId);
        return result.room;
      });
      res.json({ data: room });
    });
  transition('open', rooms.openLobby, 'room:lobby_opened', false);
  transition('return-to-draft', rooms.returnToDraft, 'room:updated', false);
  transition('start', rooms.startMatch, 'room:started', true);
  transition('finish', rooms.finishMatch, 'room:finished', true);

  r.post('/rooms/:id/duplicate', async (req, res) => {
    res.status(201).json({ data: await rooms.duplicateRoom(ctx, uuid(req.params.id, 'Room not found'), userId(req)) });
  });

  // ---- events ----

  r.get('/event-templates', async (req, res) => {
    res.json({ data: await events.listTemplates(pool, !!req.session.userId) });
  });

  r.post('/rooms/:id/events', async (req, res) => {
    res.status(201).json({ data: await hostAction(req, (roomId, user) => events.addEvents(ctx, roomId, user, parse(addEventsSchema, req.body))) });
  });

  r.patch('/rooms/:id/events/:eventId', async (req, res) => {
    const eventId = uuid(req.params.eventId, 'Event not found');
    res.json({ data: await hostAction(req, (roomId, user) => events.updateEvent(ctx, roomId, user, eventId, parse(updateEventSchema, req.body))) });
  });

  r.delete('/rooms/:id/events/:eventId', async (req, res) => {
    const eventId = uuid(req.params.eventId, 'Event not found');
    res.json({ data: await hostAction(req, (roomId, user) => events.deleteEvent(ctx, roomId, user, eventId)) });
  });

  const verification = (path: 'verify' | 'unverify') =>
    r.post(`/rooms/:id/events/:eventId/${path}`, async (req, res) => {
      const eventId = uuid(req.params.eventId, 'Event not found');
      const result = await hostAction(req, async (roomId, user) => {
        const out = await events.setEventVerified(ctx, roomId, user, eventId, path === 'verify');
        if (!out.changed) return out;
        if (out.verifiedAt) rt.emit(roomId, 'event:verified', { eventId, title: out.title, verifiedAt: out.verifiedAt, affectedCards: out.affectedCards });
        else rt.emit(roomId, 'event:unverified', { eventId, title: out.title });
        sendMessages(roomId, out.messages);
        if (out.newBingoNames.length) rt.emit(roomId, 'bingo:achieved', { names: out.newBingoNames.slice(0, 20), count: out.newBingoNames.length });
        await sendStandings(roomId);
        return out;
      });
      res.json({ data: { eventId, verifiedAt: result.verifiedAt, affectedCards: result.affectedCards, changed: result.changed } });
    });
  verification('verify');
  verification('unverify');

  const failure = (path: 'fail' | 'unfail') =>
    r.post(`/rooms/:id/events/:eventId/${path}`, async (req, res) => {
      const eventId = uuid(req.params.eventId, 'Event not found');
      const result = await hostAction(req, async (roomId, user) => {
        const out = await events.setEventFailed(ctx, roomId, user, eventId, path === 'fail');
        if (!out.changed) return out;
        // Players never learn about failed marks, so only the host's own windows hear this.
        if (out.failedAt) rt.emitToHost(roomId, 'event:failed', { eventId, title: out.title, failedAt: out.failedAt });
        else rt.emitToHost(roomId, 'event:unfailed', { eventId, title: out.title });
        return out;
      });
      res.json({ data: { eventId, failedAt: result.failedAt, changed: result.changed } });
    });
  failure('fail');
  failure('unfail');

  r.get('/rooms/:id/audit', async (req, res) => {
    const roomId = uuid(req.params.id, 'Room not found');
    await assertHost(roomId, userId(req));
    res.json({ data: await chat.listAudit(pool, roomId) });
  });

  async function assertHost(roomId: string, user: string) {
    const { rows } = await pool.query<{ host_id: string }>('SELECT host_id FROM rooms WHERE id = $1', [roomId]);
    if (!rows[0]) throw notFound('Room not found');
    if (rows[0].host_id !== user) throw forbidden('Only the host can do that');
  }

  /** Read access for visitors: the room must exist and must not be somebody else's draft. */
  async function assertVisible(roomId: string, viewer: Viewer) {
    const { rows } = await pool.query<{ host_id: string; status: string }>('SELECT host_id, status FROM rooms WHERE id = $1', [roomId]);
    if (!rows[0] || (rows[0].status === 'DRAFT' && rows[0].host_id !== viewer.userId)) throw notFound('Room not found');
  }

  // ---- participants and cards ----

  r.post('/rooms/:id/join', joinLimit, async (req, res) => {
    const roomId = uuid(req.params.id, 'Room not found');
    const { displayName } = parse(joinSchema, req.body);
    // The anonymous identity is issued here, by the server, and lives in the session.
    req.session.guestId ??= randomUUID();
    const { created, ...mine } = await cards.joinRoom(ctx, roomId, req.session.guestId, displayName);
    if (created) {
      const room = await rooms.getRoomDto(pool, roomId);
      rt.emit(roomId, 'participant:joined', { playerCount: room.playerCount, cardCount: room.cardCount });
    }
    res.status(created ? 201 : 200).json({ data: mine });
  });

  r.get('/rooms/:id/my-card', async (req, res) => {
    const roomId = uuid(req.params.id, 'Room not found');
    await assertVisible(roomId, viewerOf(req));
    res.json({ data: await cards.getMyCard(pool, roomId, req.session.guestId) });
  });

  r.post('/rooms/:id/my-card/reshuffle', reshuffleLimit, async (req, res) => {
    const roomId = uuid(req.params.id, 'Room not found');
    const before = await cards.getMyCard(pool, roomId, req.session.guestId).catch(() => null);
    const mine = await cards.reshuffle(ctx, roomId, req.session.guestId);
    if (!before?.card) {
      const room = await rooms.getRoomDto(pool, roomId);
      rt.emit(roomId, 'participant:joined', { playerCount: room.playerCount, cardCount: room.cardCount });
    }
    res.json({ data: mine });
  });

  r.get('/rooms/:id/leaderboard', async (req, res) => {
    const roomId = uuid(req.params.id, 'Room not found');
    await assertVisible(roomId, viewerOf(req));
    res.json({ data: await cards.getLeaderboard(pool, roomId) });
  });

  r.get('/rooms/:id/participants', async (req, res) => {
    const roomId = uuid(req.params.id, 'Room not found');
    await assertHost(roomId, userId(req));
    res.json({ data: await cards.listParticipants(pool, roomId) });
  });

  r.get('/cards/:publicId', async (req, res) => {
    res.json({ data: await cards.getPublicCard(pool, String(req.params.publicId).toLowerCase().slice(0, 32)) });
  });

  // ---- chat and moderation ----

  r.get('/rooms/:id/messages', async (req, res) => {
    const roomId = uuid(req.params.id, 'Room not found');
    await assertVisible(roomId, viewerOf(req));
    res.json({ data: await chat.listMessages(pool, roomId) });
  });

  r.post('/rooms/:id/messages', chatLimit, async (req, res) => {
    const roomId = uuid(req.params.id, 'Room not found');
    const message = await chat.postMessage(ctx, roomId, viewerOf(req), parse(chatSchema, req.body));
    rt.emit(roomId, 'chat:message', message);
    res.status(201).json({ data: message });
  });

  r.delete('/rooms/:id/messages/:messageId', async (req, res) => {
    const roomId = uuid(req.params.id, 'Room not found');
    const messageId = uuid(req.params.messageId, 'Message not found');
    await chat.deleteMessage(ctx, roomId, userId(req), messageId);
    rt.emit(roomId, 'chat:deleted', { id: messageId });
    res.json({ data: null });
  });

  const moderation = (action: 'mute' | 'ban') =>
    r.post(`/rooms/:id/participants/:participantId/${action}`, async (req, res) => {
      const participantId = uuid(req.params.participantId, 'Player not found');
      const { value } = parse(moderateSchema, req.body ?? {});
      await hostAction(req, async (roomId, user) => {
        const result = await chat.moderate(ctx, roomId, user, participantId, action, value);
        if (action !== 'ban') return;
        result.deletedMessageIds.forEach((id) => rt.emit(roomId, 'chat:deleted', { id }));
        if (value) rt.disconnectParticipant(participantId);
        rt.emit(roomId, 'room:updated', await rooms.getRoomDto(pool, roomId));
        await sendStandings(roomId);
      });
      res.json({ data: null });
    });
  moderation('mute');
  moderation('ban');

  r.use((_req, _res, next) => next(notFound('No such endpoint')));
  return r;
}
