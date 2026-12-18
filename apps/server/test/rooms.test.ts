import type { RoomDetailDto, RoomDto, RoomEventDto } from '@dota-bingo/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Agent, type Harness } from './helpers';

let h: Harness;
let host: Agent;
let rival: Agent;
beforeAll(async () => {
  h = await startHarness();
  host = (await h.host()).agent;
  rival = (await h.host()).agent;
});
afterAll(() => h.stop());

const custom = { custom: { title: 'Crystal Maiden dies before 10:00', description: 'Any death counts.', category: 'combat', rarity: 'common' } };

describe('room creation', () => {
  it('requires a host account and valid fields', async () => {
    expect((await h.agent().post('/api/rooms', { name: 'Nope', teamA: 'A', teamB: 'B' })).status).toBe(401);
    const bad = await host.post('/api/rooms', { name: 'x', teamA: '', teamB: 'B', streamUrl: 'https://evil.example/stream' });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.error!.fields!).sort()).toEqual(['name', 'streamUrl', 'teamA']);
  });

  it('creates a draft with a readable, unique slug', async () => {
    const body = { name: 'Friday Night Dota!', tournamentName: 'The Big One', teamA: 'Team Spirit', teamB: 'Team Liquid', matchNumber: 2, streamUrl: 'https://www.twitch.tv/somebody' };
    const a = (await host.post<RoomDto>('/api/rooms', body)).data;
    const b = (await host.post<RoomDto>('/api/rooms', body)).data;
    expect(a.slug).toMatch(/^friday-night-dota-[a-z0-9]{4}$/);
    expect(a.slug).not.toBe(b.slug);
    expect(a).toMatchObject({ status: 'DRAFT', matchNumber: 2, chatEnabled: true, playerCount: 0, eventCount: 0 });
  });

  it('keeps drafts invisible to everyone but the host', async () => {
    const room = await h.room(host, 0);
    expect((await host.get(`/api/rooms/${room.slug}`)).status).toBe(200);
    expect((await host.get<RoomDetailDto>(`/api/rooms/${room.id}`)).data.isHost).toBe(true);
    for (const other of [rival, h.agent()]) {
      expect((await other.get(`/api/rooms/${room.slug}`)).status).toBe(404);
      expect((await other.get(`/api/rooms/${room.id}/messages`)).status).toBe(404);
      expect((await other.get(`/api/rooms/${room.id}/leaderboard`)).status).toBe(404);
      expect((await other.post(`/api/rooms/${room.id}/join`, { displayName: 'Sneaky' })).status).toBe(404);
    }
    const publicList = (await h.agent().get<RoomDto[]>('/api/rooms')).data;
    expect(publicList.some((r) => r.id === room.id)).toBe(false);
    expect((await host.get<RoomDto[]>('/api/rooms?mine=1')).data.some((r) => r.id === room.id)).toBe(true);
    expect((await h.agent().get('/api/rooms?mine=1')).status).toBe(401);
  });
});

describe('event pool', () => {
  it('adds library and custom events, skipping repeats', async () => {
    const room = await h.room(host, 0);
    const templates = (await host.get<{ id: string }[]>('/api/event-templates')).data;
    expect(templates.length).toBeGreaterThanOrEqual(60);
    const ids = templates.slice(0, 10).map((t) => t.id);
    expect((await host.post<RoomEventDto[]>(`/api/rooms/${room.id}/events`, { templateIds: ids })).data).toHaveLength(10);
    expect((await host.post<RoomEventDto[]>(`/api/rooms/${room.id}/events`, { templateIds: ids })).data).toHaveLength(10);
    const withCustom = await host.post<RoomEventDto[]>(`/api/rooms/${room.id}/events`, custom);
    expect(withCustom.data.find((e) => e.title === custom.custom.title)).toMatchObject({ templateId: null, category: 'combat' });
    expect((await host.post(`/api/rooms/${room.id}/events`, { custom: { ...custom.custom, title: 'crystal maiden DIES before 10:00' } })).status).toBe(409);
  });

  it('edits and removes events while in draft', async () => {
    const room = await h.room(host, 3);
    const [first] = await h.events(host, room);
    const edited = await host.patch<RoomEventDto[]>(`/api/rooms/${room.id}/events/${first!.id}`, { title: 'Renamed event', rarity: 'rare' });
    expect(edited.data.find((e) => e.id === first!.id)).toMatchObject({ title: 'Renamed event', rarity: 'rare', templateId: null });
    expect(edited.data.find((e) => e.id === first!.id)!.description).toBe(first!.description);
    expect((await host.del<RoomEventDto[]>(`/api/rooms/${room.id}/events/${first!.id}`)).data).toHaveLength(2);
    expect((await host.del(`/api/rooms/${room.id}/events/${first!.id}`)).status).toBe(404);
  });

  it('carries the game phase from the library and lets the host set it', async () => {
    const room = await h.room(host, 0);
    const templates = (await host.get<{ id: string; title: string; phase: string | null }[]>('/api/event-templates')).data;
    const early = templates.find((t) => t.title === '10 kills before 10:00')!;
    const anyTime = templates.find((t) => t.title === 'Support saves the carry')!;
    expect(early.phase).toBe('early');
    expect(anyTime.phase).toBeNull();
    const pool = (await host.post<RoomEventDto[]>(`/api/rooms/${room.id}/events`, { templateIds: [early.id, anyTime.id] })).data;
    expect(pool.find((e) => e.templateId === early.id)!.phase).toBe('early');
    expect(pool.find((e) => e.templateId === anyTime.id)!.phase).toBeNull();

    // Phases are the host's notes: visitors get the library and the room without them.
    const publicTemplates = (await h.agent().get<{ phase: string | null }[]>('/api/event-templates')).data;
    expect(publicTemplates).toHaveLength(templates.length);
    expect(publicTemplates.every((t) => t.phase === null)).toBe(true);

    const plain = (await host.post<RoomEventDto[]>(`/api/rooms/${room.id}/events`, custom)).data.find((e) => e.title === custom.custom.title)!;
    expect(plain.phase).toBeNull();
    const late = await host.post<RoomEventDto[]>(`/api/rooms/${room.id}/events`, { custom: { ...custom.custom, title: 'Throne at 1 HP', phase: 'late' } });
    expect(late.data.find((e) => e.title === 'Throne at 1 HP')!.phase).toBe('late');
    expect((await host.post(`/api/rooms/${room.id}/events`, { custom: { ...custom.custom, title: 'Bad phase', phase: 'overtime' } })).status).toBe(400);

    const set = await host.patch<RoomEventDto[]>(`/api/rooms/${room.id}/events/${plain.id}`, { phase: 'mid' });
    expect(set.data.find((e) => e.id === plain.id)).toMatchObject({ phase: 'mid', title: plain.title });
    const cleared = await host.patch<RoomEventDto[]>(`/api/rooms/${room.id}/events/${plain.id}`, { phase: null });
    expect(cleared.data.find((e) => e.id === plain.id)!.phase).toBeNull();
  });

  it('caps the pool at 100 events', async () => {
    const room = await h.room(host, 68);
    for (let i = 0; i < 32; i++) {
      const res = await host.post(`/api/rooms/${room.id}/events`, { custom: { ...custom.custom, title: `Custom event ${i}` } });
      expect(res.status).toBe(201);
    }
    const over = await host.post(`/api/rooms/${room.id}/events`, { custom: { ...custom.custom, title: 'One too many' } });
    expect(over.status).toBe(409);
    expect(over.error?.code).toBe('too_many_events');
    expect(await h.events(host, room)).toHaveLength(100);
  });

  it('copies a pool from another of the host\'s rooms, never from someone else\'s', async () => {
    const source = await h.room(host, 26);
    await host.post(`/api/rooms/${source.id}/events`, custom);
    const target = await h.room(host, 0);
    expect((await host.post<RoomEventDto[]>(`/api/rooms/${target.id}/events`, { copyFromRoomId: source.id })).data).toHaveLength(27);
    const theirs = await h.room(rival, 0);
    expect((await rival.post(`/api/rooms/${theirs.id}/events`, { copyFromRoomId: source.id })).status).toBe(403);
  });
});

describe('state transitions', () => {
  it('needs 25 events to open the lobby', async () => {
    const room = await h.room(host, 24);
    const res = await host.post(`/api/rooms/${room.id}/open`);
    expect(res.status).toBe(409);
    expect(res.error?.code).toBe('not_enough_events');
    await host.post(`/api/rooms/${room.id}/events`, custom);
    expect((await host.post<RoomDto>(`/api/rooms/${room.id}/open`)).data.status).toBe('LOBBY');
  });

  it('walks DRAFT -> LOBBY -> LIVE -> FINISHED and refuses every other move', async () => {
    const room = await h.room(host);
    const go = (step: string) => host.post<RoomDto>(`/api/rooms/${room.id}/${step}`);
    const refused = async (...steps: string[]) => {
      for (const s of steps) expect((await go(s)).status, s).toBe(409);
    };

    await refused('start', 'finish', 'return-to-draft');
    expect((await go('open')).data).toMatchObject({ status: 'LOBBY' });
    await refused('open', 'finish');
    expect((await go('start')).data.startedAt).toBeTruthy();
    await refused('open', 'start', 'return-to-draft');
    const finished = (await go('finish')).data;
    expect(finished).toMatchObject({ status: 'FINISHED' });
    expect(finished.finishedAt).toBeTruthy();
    await refused('open', 'start', 'finish', 'return-to-draft');
    expect((await h.agent().get<RoomDetailDto>(`/api/rooms/${room.slug}`)).data.room.status).toBe('FINISHED'); // stays public
  });

  it('freezes the event pool once the lobby opens', async () => {
    const room = await h.lobby(host);
    const [event] = await h.events(host, room);
    for (const res of [
      await host.post(`/api/rooms/${room.id}/events`, custom),
      await host.patch(`/api/rooms/${room.id}/events/${event!.id}`, { title: 'Changed' }),
      await host.del(`/api/rooms/${room.id}/events/${event!.id}`),
    ]) {
      expect(res.status).toBe(409);
      expect(res.error?.code).toBe('pool_frozen');
    }
    await host.post(`/api/rooms/${room.id}/start`);
    expect((await host.post(`/api/rooms/${room.id}/events`, custom)).status).toBe(409);
    expect((await host.del(`/api/rooms/${room.id}/events/${event!.id}`)).status).toBe(409);
  });

  it('returning to draft unfreezes the pool and invalidates every card', async () => {
    const room = await h.lobby(host);
    const p = await h.join(room.id, 'Carder');
    expect(p.mine.card).not.toBeNull();
    expect((await host.post<RoomDto>(`/api/rooms/${room.id}/return-to-draft`)).data).toMatchObject({ status: 'DRAFT', cardCount: 0, playerCount: 1 });
    expect((await host.post(`/api/rooms/${room.id}/events`, custom)).status).toBe(201);
    await host.post(`/api/rooms/${room.id}/open`);
    const mine = (await p.agent.get<{ card: unknown; participant: { displayName: string } }>(`/api/rooms/${room.id}/my-card`)).data;
    expect(mine.card).toBeNull();
    expect(mine.participant.displayName).toBe('Carder');
    const dealt = (await p.agent.post<{ card: { publicId: string } }>(`/api/rooms/${room.id}/my-card/reshuffle`)).data;
    expect(dealt.card.publicId).not.toBe(p.mine.card!.publicId);
  });

  it('locks match details while live but still lets the host toggle chat', async () => {
    const room = await h.lobby(host);
    expect((await host.patch<RoomDto>(`/api/rooms/${room.id}`, { teamA: 'New name' })).data.teamA).toBe('New name');
    await host.post(`/api/rooms/${room.id}/start`);
    expect((await host.patch(`/api/rooms/${room.id}`, { teamA: 'Too late' })).status).toBe(409);
    expect((await host.patch<RoomDto>(`/api/rooms/${room.id}`, { chatEnabled: false })).data.chatEnabled).toBe(false);
    expect((await host.patch(`/api/rooms/${room.id}`, { hostId: 'x' })).status).toBe(400);
    await host.post(`/api/rooms/${room.id}/finish`);
    expect((await host.patch(`/api/rooms/${room.id}`, { chatEnabled: true })).status).toBe(409);
  });

  it('duplicates settings and events into a new draft', async () => {
    const room = await h.lobby(host, 25);
    const copy = (await host.post<RoomDto>(`/api/rooms/${room.id}/duplicate`)).data;
    expect(copy).toMatchObject({ status: 'DRAFT', name: room.name, eventCount: 25, matchNumber: 2, playerCount: 0 });
    expect(copy.id).not.toBe(room.id);
    expect((await rival.post(`/api/rooms/${room.id}/duplicate`)).status).toBe(403);
  });
});

describe('only the owner controls a room', () => {
  it('rejects other hosts and guests on every host endpoint', async () => {
    const room = await h.lobby(host);
    const [event] = await h.events(host, room);
    const player = await h.join(room.id, 'Mallory');
    const attempts: [string, string, unknown?][] = [
      ['PATCH', `/api/rooms/${room.id}`, { name: 'Hijacked' }],
      ['POST', `/api/rooms/${room.id}/open`],
      ['POST', `/api/rooms/${room.id}/return-to-draft`],
      ['POST', `/api/rooms/${room.id}/start`],
      ['POST', `/api/rooms/${room.id}/finish`],
      ['POST', `/api/rooms/${room.id}/duplicate`],
      ['POST', `/api/rooms/${room.id}/events`, custom],
      ['PATCH', `/api/rooms/${room.id}/events/${event!.id}`, { title: 'Hijacked' }],
      ['DELETE', `/api/rooms/${room.id}/events/${event!.id}`],
      ['POST', `/api/rooms/${room.id}/events/${event!.id}/verify`],
      ['POST', `/api/rooms/${room.id}/events/${event!.id}/unverify`],
      ['GET', `/api/rooms/${room.id}/participants`],
      ['GET', `/api/rooms/${room.id}/audit`],
      ['POST', `/api/rooms/${room.id}/participants/${player.mine.participant!.id}/mute`],
      ['POST', `/api/rooms/${room.id}/participants/${player.mine.participant!.id}/ban`],
      ['DELETE', `/api/rooms/${room.id}/messages/00000000-0000-4000-8000-000000000000`],
    ];
    for (const [method, path, body] of attempts) {
      expect((await rival.request(method, path, body ?? (method === 'GET' ? undefined : {}))).status, `rival ${method} ${path}`).toBe(403);
      expect((await player.agent.request(method, path, body ?? (method === 'GET' ? undefined : {}))).status, `guest ${method} ${path}`).toBe(401);
    }
    const after = (await host.get<RoomDetailDto>(`/api/rooms/${room.id}`)).data;
    expect(after.room).toMatchObject({ status: 'LOBBY', name: room.name });
    expect(after.events.find((e) => e.id === event!.id)).toMatchObject({ title: event!.title, verifiedAt: null });
  });

  it('answers 404 for malformed and unknown IDs', async () => {
    expect((await host.post('/api/rooms/not-a-uuid/start')).status).toBe(404);
    expect((await host.post('/api/rooms/00000000-0000-4000-8000-000000000000/start')).status).toBe(404);
    expect((await host.get(`/api/rooms/'; DROP TABLE rooms;--`)).status).toBe(404);
    expect((await host.get('/api/nothing-here')).status).toBe(404);
  });
});
