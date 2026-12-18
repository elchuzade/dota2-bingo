import { FREE_INDEX, type LeaderboardDto, type MyCardDto, type PublicCardDto, type RoomDetailDto, type RoomDto } from '@dota-bingo/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Agent, type Harness } from './helpers';

let h: Harness;
let host: Agent;
beforeAll(async () => {
  h = await startHarness();
  host = (await h.host()).agent;
});
afterAll(() => h.stop());

const cardRow = async (publicId: string) => (await h.pool.query('SELECT * FROM bingo_cards WHERE public_id = $1', [publicId])).rows[0];

describe('joining and cards', () => {
  it('deals a server-generated card of 24 unique pool events around a free centre', async () => {
    const room = await h.lobby(host, 40);
    const pool = new Set((await h.events(host, room)).map((e) => e.id));
    const { mine } = await h.join(room.id, 'InvokerMain');
    const layout = mine.card!.layout;
    expect(layout).toHaveLength(25);
    expect(layout[FREE_INDEX]).toBeNull();
    const events = layout.filter((x): x is string => x !== null);
    expect(new Set(events).size).toBe(24);
    expect(events.every((id) => pool.has(id))).toBe(true);
    expect(mine.card).toMatchObject({ score: 0, bingoCount: 0, version: 1, lockedAt: null });
    expect((await cardRow(mine.card!.publicId)).layout).toEqual(layout); // persisted
  });

  it('ignores anything the client sends besides the name', async () => {
    const room = await h.lobby(host);
    const a = h.agent();
    const res = await a.post<MyCardDto>(`/api/rooms/${room.id}/join`, { displayName: 'Cheater', layout: Array(25).fill('x'), score: 9999 });
    expect(res.data.card!.score).toBe(0);
    expect(res.data.card!.layout).not.toContain('x');
    const shuffled = await a.post<MyCardDto>(`/api/rooms/${room.id}/my-card/reshuffle`, { layout: Array(25).fill('x'), score: 9999 });
    expect(shuffled.data.card!.score).toBe(0);
    expect(shuffled.data.card!.layout).not.toContain('x');
  });

  it('restores the same card on refresh and keeps one card per guest', async () => {
    const room = await h.lobby(host);
    const { agent, mine } = await h.join(room.id, 'Refresher');
    const again = (await agent.get<MyCardDto>(`/api/rooms/${room.id}/my-card`)).data;
    expect(again.card).toEqual(mine.card);
    const rejoin = await agent.post<MyCardDto>(`/api/rooms/${room.id}/join`, { displayName: 'Refresher' });
    expect(rejoin.status).toBe(200);
    expect(rejoin.data.card!.publicId).toBe(mine.card!.publicId);
    const { rows } = await h.pool.query('SELECT count(*)::int AS n FROM bingo_cards WHERE room_id = $1', [room.id]);
    expect(rows[0].n).toBe(1);
    // A visitor without a session has no card and gets no cookie for looking.
    const stranger = h.agent();
    expect((await stranger.get<MyCardDto>(`/api/rooms/${room.id}/my-card`)).data).toEqual({ participant: null, card: null });
    expect(stranger.cookie).toBe('');
  });

  it('keeps guests apart: one session cannot read or shuffle another card', async () => {
    const room = await h.lobby(host);
    const alice = await h.join(room.id, 'Alice');
    const bob = await h.join(room.id, 'Bob');
    expect(bob.mine.card!.publicId).not.toBe(alice.mine.card!.publicId);
    await bob.agent.post(`/api/rooms/${room.id}/my-card/reshuffle`);
    const aliceAfter = (await alice.agent.get<MyCardDto>(`/api/rooms/${room.id}/my-card`)).data;
    expect(aliceAfter.card).toMatchObject({ layout: alice.mine.card!.layout, version: 1, publicId: alice.mine.card!.publicId });
    expect((await h.agent().post(`/api/rooms/${room.id}/my-card/reshuffle`)).status).toBe(403);
  });

  it('refuses duplicate names and the host\'s name', async () => {
    const owner = await h.host();
    const room = await h.lobby(owner.agent);
    await h.join(room.id, 'Dendi');
    expect((await h.agent().post(`/api/rooms/${room.id}/join`, { displayName: 'dendi' })).status).toBe(409);
    expect((await h.agent().post(`/api/rooms/${room.id}/join`, { displayName: owner.user.username.toUpperCase() })).status).toBe(409);
    expect((await h.agent().post(`/api/rooms/${room.id}/join`, { displayName: 'x' })).status).toBe(400);
  });

  it('reshuffles freely in the lobby, bumping the version and keeping the public ID', async () => {
    const room = await h.lobby(host, 60);
    const { agent, mine } = await h.join(room.id, 'Shuffler');
    const layouts = new Set([mine.card!.layout.join()]);
    let last = mine.card!;
    for (let i = 0; i < 5; i++) {
      last = (await agent.post<MyCardDto>(`/api/rooms/${room.id}/my-card/reshuffle`)).data.card!;
      layouts.add(last.layout.join());
      expect(new Set(last.layout.filter(Boolean)).size).toBe(24);
    }
    expect(layouts.size).toBe(6);
    expect(last.version).toBe(6);
    expect(last.publicId).toBe(mine.card!.publicId);
  });
});

describe('locking', () => {
  it('rejects reshuffles and new cards once the match is live', async () => {
    const room = await h.lobby(host);
    const { agent, mine } = await h.join(room.id, 'Locked');
    await host.post(`/api/rooms/${room.id}/start`);

    const res = await agent.post(`/api/rooms/${room.id}/my-card/reshuffle`);
    expect(res.status).toBe(409);
    expect(res.error?.code).toBe('cards_locked');
    const after = (await agent.get<MyCardDto>(`/api/rooms/${room.id}/my-card`)).data.card!;
    expect(after.layout).toEqual(mine.card!.layout);
    expect(after.lockedAt).toBeTruthy();

    // A late visitor may watch and chat but gets no card.
    const late = h.agent();
    const joined = await late.post<MyCardDto>(`/api/rooms/${room.id}/join`, { displayName: 'Latecomer' });
    expect(joined.status).toBe(201);
    expect(joined.data.card).toBeNull();
    expect((await late.post(`/api/rooms/${room.id}/my-card/reshuffle`)).status).toBe(409);
    expect((await host.get<RoomDetailDto>(`/api/rooms/${room.id}`)).data.room).toMatchObject({ playerCount: 2, cardCount: 1 });

    await host.post(`/api/rooms/${room.id}/finish`);
    expect((await h.agent().post(`/api/rooms/${room.id}/join`, { displayName: 'TooLate' })).status).toBe(409);
    expect((await agent.post(`/api/rooms/${room.id}/my-card/reshuffle`)).status).toBe(409);
  });

  it('survives reshuffles racing with Start Match: no layout changes after the lock', async () => {
    for (let round = 0; round < 3; round++) {
      const room = await h.lobby(host, 60);
      const players = await Promise.all(Array.from({ length: 6 }, (_, i) => h.join(room.id, `Racer${i}`)));
      const shuffle = (a: Agent) => a.post<MyCardDto>(`/api/rooms/${room.id}/my-card/reshuffle`);

      const requests = players.flatMap((p) => [shuffle(p.agent), shuffle(p.agent), shuffle(p.agent)]);
      const start = host.post<RoomDto>(`/api/rooms/${room.id}/start`);
      const late = players.flatMap((p) => [shuffle(p.agent), shuffle(p.agent)]);
      const results = await Promise.all([...requests, ...late]);
      const started = await start;

      expect(started.status).toBe(200);
      expect(results.every((r) => r.status === 200 || (r.status === 409 && r.error?.code === 'cards_locked'))).toBe(true);

      const { rows } = await h.pool.query<{ public_id: string; layout: unknown; version: number; locked_at: Date; updated_at: Date }>(
        'SELECT public_id, layout, version, locked_at, updated_at FROM bingo_cards WHERE room_id = $1', [room.id]);
      expect(rows).toHaveLength(6);
      for (const row of rows) {
        expect(row.locked_at).toBeTruthy();
        // Nothing was written to a card after the instant it locked.
        expect(row.updated_at.getTime()).toBeLessThanOrEqual(row.locked_at.getTime());
      }
      // Every successful reshuffle happened before the lock: versions add up exactly.
      const ok = results.filter((r) => r.status === 200).length;
      expect(rows.reduce((sum, r) => sum + r.version - 1, 0)).toBe(ok);
      // And what each player is shown now is what was stored.
      for (const p of players) {
        const mine = (await p.agent.get<MyCardDto>(`/api/rooms/${room.id}/my-card`)).data.card!;
        expect(rows.find((r) => r.public_id === mine.publicId)!.layout).toEqual(mine.layout);
      }
    }
  });

  it('survives joins racing with Start Match: every card that exists is locked', async () => {
    const room = await h.lobby(host);
    const joins = Array.from({ length: 12 }, (_, i) => h.agent().post<MyCardDto>(`/api/rooms/${room.id}/join`, { displayName: `Joiner${i}` }));
    const start = host.post(`/api/rooms/${room.id}/start`);
    const results = await Promise.all(joins);
    await start;
    expect(results.every((r) => r.status === 201)).toBe(true);
    const { rows } = await h.pool.query<{ n: number; unlocked: number }>(
      'SELECT count(*)::int AS n, count(*) FILTER (WHERE locked_at IS NULL)::int AS unlocked FROM bingo_cards WHERE room_id = $1', [room.id]);
    expect(rows[0]!.unlocked).toBe(0);
    expect(rows[0]!.n).toBe(results.filter((r) => r.data.card !== null).length);
  });

  it('handles the same guest joining twice at once', async () => {
    const room = await h.lobby(host);
    const a = h.agent();
    await a.post(`/api/rooms/${(await h.lobby(host)).id}/join`, { displayName: 'Warmup' }); // obtain a session first
    const [x, y] = await Promise.all([
      a.post<MyCardDto>(`/api/rooms/${room.id}/join`, { displayName: 'Twice' }),
      a.post<MyCardDto>(`/api/rooms/${room.id}/join`, { displayName: 'Twice' }),
    ]);
    expect([x.status, y.status].sort()).toEqual([200, 201]);
    expect(x.data.card!.publicId).toBe(y.data.card!.publicId);
  });
});

describe('public cards', () => {
  it('become public when locked, without private identifiers', async () => {
    const room = await h.lobby(host);
    const { mine } = await h.join(room.id, 'Shareable');
    const url = `/api/cards/${mine.card!.publicId}`;
    expect((await h.agent().get(url)).status).toBe(404); // lobby cards can still change
    await host.post(`/api/rooms/${room.id}/start`);
    await host.post(`/api/rooms/${room.id}/finish`);

    const res = await h.agent().get<PublicCardDto>(url);
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ displayName: 'Shareable', room: { status: 'FINISHED' }, card: { rank: 1, totalPlayers: 1 } });
    const raw = JSON.stringify(res.data);
    const { rows } = await h.pool.query<{ guest_session_id: string; id: string }>('SELECT guest_session_id, id FROM participants WHERE room_id = $1', [room.id]);
    expect(raw).not.toContain(rows[0]!.guest_session_id);
    expect(raw).not.toMatch(/@bingo\.test|guest|session|email|hostId/i);
    expect((await h.agent().get('/api/cards/nope')).status).toBe(404);

    const board = (await h.agent().get<LeaderboardDto>(`/api/rooms/${room.id}/leaderboard`)).data;
    expect(JSON.stringify(board)).not.toContain(rows[0]!.guest_session_id);
  });
});
