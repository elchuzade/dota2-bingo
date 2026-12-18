import type { CardDto, ChatMessageDto, ClientToServerEvents, LeaderboardDto, MyCardDto, RoomDto, ServerToClientEvents } from '@dota-bingo/shared';
import { io, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ORIGIN, startHarness, type Agent, type Harness } from './helpers';

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;

let h: Harness;
let host: Agent;
const open: Client[] = [];
beforeAll(async () => {
  h = await startHarness();
  host = (await h.host()).agent;
});
afterEach(() => {
  open.splice(0).forEach((s) => s.disconnect());
});
afterAll(() => h.stop());

function connect(agent?: Agent, origin = ORIGIN): Promise<Client> {
  const socket: Client = io(h.base, {
    transports: ['websocket'],
    extraHeaders: { Origin: origin, ...(agent?.cookie ? { Cookie: agent.cookie } : {}) },
    reconnectionDelay: 50,
    reconnectionDelayMax: 100,
  });
  open.push(socket);
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

const subscribe = (s: Client, roomId: string) => new Promise<boolean>((resolve) => s.emit('room:subscribe', roomId, (r) => resolve(r.ok)));

/** Starts collecting an event immediately; `next()` resolves with the following occurrence. */
function listen<E extends keyof ServerToClientEvents>(s: Client, event: E) {
  type Payload = Parameters<ServerToClientEvents[E]>[0];
  const seen: Payload[] = [];
  const waiting: ((p: Payload) => void)[] = [];
  (s.on as (e: string, cb: (p: Payload) => void) => void)(event, (p) => (waiting.shift() ?? ((x) => seen.push(x)))(p));
  return {
    seen,
    next: (ms = 3000) =>
      new Promise<Payload>((resolve, reject) => {
        if (seen.length) return resolve(seen.shift()!);
        const timer = setTimeout(() => reject(new Error(`no ${event} within ${ms} ms`)), ms);
        waiting.push((p) => { clearTimeout(timer); resolve(p); });
      }),
  };
}

const quiet = (ms = 250) => new Promise((r) => setTimeout(r, ms));

describe('connections', () => {
  it('refuses handshakes from other origins', async () => {
    await expect(connect(undefined, 'https://evil.example')).rejects.toThrow();
  });

  it('checks room access on subscribe', async () => {
    const draft = await h.room(host);
    const guest = await connect();
    expect(await subscribe(guest, draft.id)).toBe(false);
    expect(await subscribe(guest, 'not-a-room')).toBe(false);
    expect(await subscribe(guest, '00000000-0000-4000-8000-000000000000')).toBe(false);
    expect(await subscribe(await connect(host), draft.id)).toBe(true); // the host may watch their draft

    const room = await h.lobby(host);
    expect(await subscribe(guest, room.id)).toBe(true); // lobbies are public
  });

  it('gives clients no way to broadcast', async () => {
    const room = await h.lobby(host);
    await host.post(`/api/rooms/${room.id}/start`);
    const [event] = await h.events(host, room);
    const attacker = await connect();
    const victim = await connect();
    await subscribe(attacker, room.id);
    await subscribe(victim, room.id);
    const forged = listen(victim, 'event:verified');
    const forgedCard = listen(victim, 'card:updated');
    const raw = attacker as unknown as { emit: (e: string, ...a: unknown[]) => void };
    raw.emit('event:verified', { eventId: event!.id, title: 'x', verifiedAt: new Date().toISOString(), affectedCards: 1 });
    raw.emit('card:updated', { score: 9999 });
    raw.emit('chat:message', { content: 'forged' });
    await quiet();
    expect(forged.seen).toHaveLength(0);
    expect(forgedCard.seen).toHaveLength(0);
    const detail = await h.events(host, room);
    expect(detail.every((e) => e.verifiedAt === null)).toBe(true);
  });
});

describe('live updates', () => {
  it('pushes lobby, join, presence and chat events to the room', async () => {
    const room = await h.room(host);
    const hostSocket = await connect(host);
    await subscribe(hostSocket, room.id);
    const opened = listen(hostSocket, 'room:lobby_opened');
    const joined = listen(hostSocket, 'participant:joined');
    const chat = listen(hostSocket, 'chat:message');
    const deleted = listen(hostSocket, 'chat:deleted');
    const presence = listen(hostSocket, 'presence:updated');

    await host.post(`/api/rooms/${room.id}/open`);
    expect((await opened.next()).status).toBe('LOBBY');
    expect((await chat.next()).type).toBe('system');

    const p = await h.join(room.id, 'Socketeer');
    expect(await joined.next()).toEqual({ playerCount: 1, cardCount: 1 });
    await subscribe(await connect(p.agent), room.id);
    await subscribe(await connect(p.agent), room.id); // a second tab of the same player
    await quiet(900);
    expect(presence.seen.at(-1)).toEqual({ onlineCount: 2 }); // host + one player, not three

    const sent = (await p.agent.post<ChatMessageDto>(`/api/rooms/${room.id}/messages`, { content: 'hi all' })).data;
    expect(await chat.next()).toMatchObject({ id: sent.id, content: 'hi all', author: 'Socketeer' });
    await host.del(`/api/rooms/${room.id}/messages/${sent.id}`);
    expect(await deleted.next()).toEqual({ id: sent.id });
  });

  it('delivers confirmations to everyone and card updates only to the card owner', async () => {
    const room = await h.lobby(host, 24);
    const alice = await h.join(room.id, 'Alice');
    const bob = await h.join(room.id, 'Bob');
    const watcher = await connect();
    const a = await connect(alice.agent);
    const b = await connect(bob.agent);
    for (const s of [watcher, a, b]) expect(await subscribe(s, room.id)).toBe(true);

    const started = listen(watcher, 'room:started');
    const aCard = listen(a, 'card:updated');
    const bCard = listen(b, 'card:updated');
    const wCard = listen(watcher, 'card:updated');
    const verified = listen(watcher, 'event:verified');
    const unverified = listen(watcher, 'event:unverified');
    const boards = listen(watcher, 'leaderboard:updated');
    const bingo = listen(watcher, 'bingo:achieved');

    await host.post(`/api/rooms/${room.id}/start`);
    expect((await started.next()).status).toBe('LIVE');
    expect((await aCard.next()).lockedAt).toBeTruthy();
    await bCard.next();
    await boards.next();

    const row = [0, 1, 2, 3, 4].map((i) => alice.mine.card!.layout[i]!);
    await host.post(`/api/rooms/${room.id}/events/${row[0]}/verify`);
    expect(await verified.next()).toMatchObject({ eventId: row[0], affectedCards: 2 });
    const aliceCard: CardDto = await aCard.next();
    expect(aliceCard).toMatchObject({ publicId: alice.mine.card!.publicId, score: 10 });
    expect((await bCard.next()).publicId).toBe(bob.mine.card!.publicId);
    expect(((await boards.next()) as LeaderboardDto).entries).toHaveLength(2);

    for (const id of row.slice(1)) await host.post(`/api/rooms/${room.id}/events/${id}/verify`);
    const win = await bingo.next();
    expect(win.names).toContain('Alice');

    await host.post(`/api/rooms/${room.id}/events/${row[0]}/unverify`);
    expect(await unverified.next()).toMatchObject({ eventId: row[0] });
    await quiet();
    expect(aCard.seen.at(-1)).toMatchObject({ bingoCount: 0, score: 40 });
    expect(wCard.seen).toHaveLength(0); // a spectator never receives anyone's card
    expect(aCard.seen.every((c) => c.publicId === alice.mine.card!.publicId)).toBe(true);
  });

  it('sends updates in the order the host made them', async () => {
    const room = await h.lobby(host, 24);
    await host.post(`/api/rooms/${room.id}/start`);
    const events = await h.events(host, room);
    const watcher = await connect();
    await subscribe(watcher, room.id);
    const verified = listen(watcher, 'event:verified');
    const responses = await Promise.all(events.slice(0, 12).map((e) => host.post<{ verifiedAt: string }>(`/api/rooms/${room.id}/events/${e.id}/verify`)));
    await quiet(400);
    expect(verified.seen).toHaveLength(12);
    const times = verified.seen.map((v) => v.verifiedAt);
    expect(times).toEqual([...times].sort());
    expect(new Set(responses.map((r) => r.status))).toEqual(new Set([200]));
  });

  it('disconnects a banned player', async () => {
    const room = await h.lobby(host);
    const p = await h.join(room.id, 'Kicked');
    const s = await connect(p.agent);
    await subscribe(s, room.id);
    const gone = new Promise<string>((resolve) => s.once('disconnect', resolve));
    await host.post(`/api/rooms/${room.id}/participants/${p.mine.participant!.id}/ban`);
    expect(await gone).toBe('io server disconnect');
    const again = await connect(p.agent);
    expect(await subscribe(again, room.id)).toBe(false);
  });
});

describe('reconnection', () => {
  it('recovers the authoritative state after missing events', async () => {
    const room = await h.lobby(host, 24);
    const p = await h.join(room.id, 'Flaky');
    await host.post(`/api/rooms/${room.id}/start`);
    const s = await connect(p.agent);
    expect(await subscribe(s, room.id)).toBe(true);
    const cards = listen(s, 'card:updated');

    // The network drops; two confirmations happen while the player is away.
    const dropped = new Promise((r) => s.once('disconnect', r));
    const back = new Promise<void>((resolve) => s.once('connect', () => resolve())); // socket.io reconnects by itself
    s.io.engine.close();
    await dropped;
    const [e1, e2, e3] = p.mine.card!.layout.filter(Boolean) as string[];
    await host.post(`/api/rooms/${room.id}/events/${e1}/verify`);
    await host.post(`/api/rooms/${room.id}/events/${e2}/verify`);

    await back;
    expect(cards.seen).toHaveLength(0); // the missed pushes are gone for good...
    expect(await subscribe(s, room.id)).toBe(true); // ...so the client resubscribes
    const mine = (await p.agent.get<MyCardDto>(`/api/rooms/${room.id}/my-card`)).data; // ...and refetches
    expect(mine.card).toMatchObject({ score: 20, eventCount: 2 });
    const detail = await h.events(host, room);
    expect(detail.filter((e) => e.verifiedAt).map((e) => e.id).sort()).toEqual([e1, e2].sort());

    await host.post(`/api/rooms/${room.id}/events/${e3}/verify`);
    expect(await cards.next()).toMatchObject({ score: 30 }); // live updates flow again
  });

  it('keeps the guest identity across reconnects through the session cookie', async () => {
    const room = await h.lobby(host);
    const p = await h.join(room.id, 'Persistent');
    const first = await connect(p.agent);
    await subscribe(first, room.id);
    first.disconnect();
    const second = await connect(p.agent);
    await subscribe(second, room.id);
    const cards = listen(second, 'card:updated');
    await host.post<RoomDto>(`/api/rooms/${room.id}/start`);
    expect((await cards.next()).publicId).toBe(p.mine.card!.publicId);
  });
});
