import { LINES, POINTS, type AuditEntryDto, type CardDto, type ChatMessageDto, type LeaderboardDto, type MyCardDto, type PublicCardDto, type RoomDetailDto, type RoomDto } from '@dota-bingo/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Agent, type Harness } from './helpers';

let h: Harness;
let host: Agent;
beforeAll(async () => {
  h = await startHarness();
  host = (await h.host()).agent;
});
afterAll(() => h.stop());

const card = async (a: Agent, roomId: string) => (await a.get<MyCardDto>(`/api/rooms/${roomId}/my-card`)).data.card!;
const board = async (roomId: string) => (await h.agent().get<LeaderboardDto>(`/api/rooms/${roomId}/leaderboard`)).data;
const verify = (roomId: string, eventId: string) => host.post<{ affectedCards: number; changed: boolean; verifiedAt: string }>(`/api/rooms/${roomId}/events/${eventId}/verify`);
const unverify = (roomId: string, eventId: string) => host.post<{ affectedCards: number; changed: boolean }>(`/api/rooms/${roomId}/events/${eventId}/unverify`);
const lineEvents = (c: CardDto, line: number) => LINES[line]!.map((i) => c.layout[i]).filter((x): x is string => !!x);

/** A live room with a 25-event pool, so every card holds every event (in different places). */
async function liveRoom(names: string[]) {
  const room = await h.lobby(host, 25);
  const players = await Promise.all(names.map((n) => h.join(room.id, n)));
  await host.post(`/api/rooms/${room.id}/start`);
  return { room, players };
}

describe('verification', () => {
  it('only works while the match is live', async () => {
    const room = await h.lobby(host);
    const [event] = await h.events(host, room);
    expect((await verify(room.id, event!.id)).status).toBe(409);
    await host.post(`/api/rooms/${room.id}/start`);
    expect((await verify(room.id, event!.id)).status).toBe(200);
    expect((await verify(room.id, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
    const other = await h.lobby(host);
    const [foreign] = await h.events(host, other);
    expect((await verify(room.id, foreign!.id)).status).toBe(404); // an event of another room
  });

  it('persists the confirmation with a server timestamp and updates every affected card', async () => {
    const { room, players } = await liveRoom(['A1', 'A2', 'A3']);
    const [event] = await h.events(host, room);
    const before = Date.now();
    const res = await verify(room.id, event!.id);
    expect(res.data).toMatchObject({ affectedCards: 3, changed: true });
    expect(Date.parse(res.data.verifiedAt)).toBeGreaterThanOrEqual(before - 1000);

    const detail = (await h.agent().get<RoomDetailDto>(`/api/rooms/${room.slug}`)).data;
    expect(detail.events.find((e) => e.id === event!.id)!.verifiedAt).toBe(res.data.verifiedAt);
    for (const p of players) expect(await card(p.agent, room.id)).toMatchObject({ score: POINTS.event, eventCount: 1 });
    const { rows } = await h.pool.query('SELECT score FROM bingo_cards WHERE room_id = $1', [room.id]);
    expect(rows.map((r) => r.score)).toEqual([10, 10, 10]);
  });

  it('is idempotent: confirming twice changes nothing', async () => {
    const { room, players } = await liveRoom(['Twice']);
    const [event] = await h.events(host, room);
    const first = await verify(room.id, event!.id);
    const second = await verify(room.id, event!.id);
    expect(second.data).toMatchObject({ changed: false, verifiedAt: first.data.verifiedAt });
    expect((await card(players[0]!.agent, room.id)).score).toBe(10);
    expect((await unverify(room.id, event!.id)).data.changed).toBe(true);
    expect((await unverify(room.id, event!.id)).data.changed).toBe(false);
    const audit = (await host.get<AuditEntryDto[]>(`/api/rooms/${room.id}/audit`)).data;
    expect(audit.map((a) => a.action)).toEqual(['verified', 'unverified']);
  });

  it('counts only the cards that hold the event', async () => {
    const room = await h.lobby(host, 60);
    const players = await Promise.all(['P1', 'P2', 'P3', 'P4', 'P5'].map((n) => h.join(room.id, n)));
    await host.post(`/api/rooms/${room.id}/start`);
    const target = players[0]!.mine.card!.layout[0]!;
    const holders = players.filter((p) => p.mine.card!.layout.includes(target));
    const res = await verify(room.id, target);
    expect(res.data.affectedCards).toBe(holders.length);
    for (const p of players) {
      expect((await card(p.agent, room.id)).score).toBe(holders.includes(p) ? 10 : 0);
    }
    const hostView = (await host.get<RoomDetailDto>(`/api/rooms/${room.id}`)).data.events.find((e) => e.id === target)!;
    expect(hostView.cardCount).toBe(holders.length);
    const guestView = (await h.agent().get<RoomDetailDto>(`/api/rooms/${room.id}`)).data.events.find((e) => e.id === target)!;
    expect(guestView.cardCount).toBeUndefined();
  });
});

describe('failed events', () => {
  const fail = (roomId: string, eventId: string) => host.post<{ failedAt: string | null; changed: boolean }>(`/api/rooms/${roomId}/events/${eventId}/fail`);
  const unfail = (roomId: string, eventId: string) => host.post<{ failedAt: string | null; changed: boolean }>(`/api/rooms/${roomId}/events/${eventId}/unfail`);
  const eventOf = async (roomId: string, eventId: string) =>
    (await host.get<RoomDetailDto>(`/api/rooms/${roomId}`)).data.events.find((e) => e.id === eventId)!;

  it('marks an event as failed without touching scores, and takes it back', async () => {
    const { room, players } = await liveRoom(['Fay']);
    const [first, second] = await h.events(host, room);
    const marked = await fail(room.id, first!.id);
    expect(marked.status).toBe(200);
    expect(marked.data).toMatchObject({ changed: true });
    expect(marked.data.failedAt).toBeTruthy();
    expect((await fail(room.id, first!.id)).data.changed).toBe(false);
    expect((await eventOf(room.id, first!.id))).toMatchObject({ failedAt: marked.data.failedAt, verifiedAt: null });
    expect((await card(players[0]!.agent, room.id)).score).toBe(0);
    // Only the host sees the mark: players and visitors get the event as still open, and no chat line.
    for (const viewer of [players[0]!.agent, h.agent()]) {
      const seen = (await viewer.get<RoomDetailDto>(`/api/rooms/${room.id}`)).data.events.find((e) => e.id === first!.id)!;
      expect(seen).toMatchObject({ failedAt: null, verifiedAt: null });
    }
    const chat = (await h.agent().get<ChatMessageDto[]>(`/api/rooms/${room.id}/messages`)).data;
    expect(chat.some((m) => /fail/i.test(m.content))).toBe(false);

    expect((await unfail(room.id, first!.id)).data).toMatchObject({ changed: true, failedAt: null });
    expect((await eventOf(room.id, first!.id)).failedAt).toBeNull();

    // Confirmed and failed exclude each other.
    await verify(room.id, second!.id);
    expect((await fail(room.id, second!.id)).status).toBe(409);
    await fail(room.id, first!.id);
    await verify(room.id, first!.id);
    expect(await eventOf(room.id, first!.id)).toMatchObject({ failedAt: null });
    expect((await eventOf(room.id, first!.id)).verifiedAt).toBeTruthy();

    const log = (await host.get<AuditEntryDto[]>(`/api/rooms/${room.id}/audit`)).data.map((a) => a.action);
    expect(log).toEqual(['failed', 'unfailed', 'verified', 'failed', 'verified']);
  });

  it('is host-only and needs a live match', async () => {
    const room = await h.lobby(host);
    const [event] = await h.events(host, room);
    expect((await fail(room.id, event!.id)).status).toBe(409);
    await host.post(`/api/rooms/${room.id}/start`);
    expect((await h.agent().post(`/api/rooms/${room.id}/events/${event!.id}/fail`)).status).toBeGreaterThanOrEqual(401);
    await host.post(`/api/rooms/${room.id}/finish`);
    expect((await fail(room.id, event!.id)).status).toBe(409);
  });
});

describe('bingo, corrections and ranking', () => {
  it('detects a bingo, announces it, and takes it away again on correction', async () => {
    const { room, players } = await liveRoom(['Winner', 'Other']);
    const [winner, other] = players;
    const row = lineEvents(winner!.mine.card!, 0);

    for (const id of row.slice(0, 4)) await verify(room.id, id);
    expect(await card(winner!.agent, room.id)).toMatchObject({ score: 40, bingoCount: 0, distance: 1, firstBingoAt: null });

    await verify(room.id, row[4]!);
    const won = await card(winner!.agent, room.id);
    expect(won).toMatchObject({ score: 5 * POINTS.event + POINTS.line, bingoCount: 1, lines: [0], rank: 1 });
    expect(won.firstBingoAt).toBeTruthy();

    let messages = (await h.agent().get<ChatMessageDto[]>(`/api/rooms/${room.id}/messages`)).data;
    expect(messages.some((m) => m.type === 'bingo' && m.content.includes('Winner') && m.content.includes('BINGO'))).toBe(true);
    expect(messages.filter((m) => m.type === 'system' && /confirmed\. 2 cards updated\./.test(m.content))).toHaveLength(5);
    expect(messages.some((m) => /1 player is one square away from bingo/.test(m.content))).toBe(true);

    // The host got it wrong: undo the last confirmation.
    const undone = await unverify(room.id, row[4]!);
    expect(undone.data.affectedCards).toBe(2);
    expect(await card(winner!.agent, room.id)).toMatchObject({ score: 40, bingoCount: 0, lines: [], firstBingoAt: null });
    const stored = (await h.pool.query('SELECT score, bingo_count, first_bingo_at FROM bingo_cards WHERE public_id = $1', [won.publicId])).rows[0];
    expect(stored).toEqual({ score: 40, bingo_count: 0, first_bingo_at: null });
    expect((await card(other!.agent, room.id)).score).toBe(40);
    messages = (await h.agent().get<ChatMessageDto[]>(`/api/rooms/${room.id}/messages`)).data;
    expect(messages.at(-1)!.content).toMatch(/^Correction: /);
  });

  it('awards corner and full-card bonuses once, and removes them on correction', async () => {
    const { room, players } = await liveRoom(['Full']);
    const p = players[0]!;
    const layout = p.mine.card!.layout;
    const corners = [0, 4, 20, 24].map((i) => layout[i]!);
    for (const id of corners) await verify(room.id, id);
    expect(await card(p.agent, room.id)).toMatchObject({ score: 4 * POINTS.event + POINTS.corners, corners: true, bingoCount: 0 });

    for (const id of layout) if (id && !corners.includes(id)) await verify(room.id, id);
    expect(await card(p.agent, room.id)).toMatchObject({ score: 2000, bingoCount: 12, fullCard: true, eventCount: 25, distance: 0 });

    await unverify(room.id, corners[0]!);
    // Without the top-left corner: 24 events, and row 0, column 0 and one diagonal are gone.
    expect(await card(p.agent, room.id)).toMatchObject({ score: 24 * 10 + 9 * 100, bingoCount: 9, corners: false, fullCard: false });
    await verify(room.id, corners[0]!);
    expect((await card(p.agent, room.id)).score).toBe(2000);
  });

  it('breaks score ties by the earliest currently valid first bingo, else shares the rank', async () => {
    const room = await h.lobby(host, 25);
    const [early, late] = await Promise.all(['Early', 'Late'].map((n) => h.join(room.id, n)));
    await host.post(`/api/rooms/${room.id}/start`);
    expect((await board(room.id)).entries.map((e) => e.rank)).toEqual([1, 1]); // tied at zero

    // Late plays Early's card with two squares swapped: cell 0 and cell 9.
    const base = early!.mine.card!.layout as string[];
    const swapped = [...base];
    [swapped[0], swapped[9]] = [base[9]!, base[0]!];
    await h.pool.query('UPDATE bingo_cards SET layout = $1 WHERE public_id = $2', [JSON.stringify(swapped), late!.mine.card!.publicId]);

    for (const id of base.slice(0, 5)) await verify(room.id, id); // Early completes the top row
    await new Promise((r) => setTimeout(r, 10));
    await verify(room.id, base[9]!); // now Late completes the top row too, later
    const [e, l] = [await card(early!.agent, room.id), await card(late!.agent, room.id)];
    expect([e.score, l.score]).toEqual([160, 160]);
    expect(Date.parse(e.firstBingoAt!)).toBeLessThan(Date.parse(l.firstBingoAt!));
    expect((await board(room.id)).entries.map((x) => [x.displayName, x.rank])).toEqual([['Early', 1], ['Late', 2]]);
    expect([e.rank, l.rank]).toEqual([1, 2]);

    // A correction removes both bingos: equal scores, no bingo time, shared rank.
    await unverify(room.id, base[1]!);
    expect((await board(room.id)).entries.map((x) => [x.score, x.rank])).toEqual([[50, 1], [50, 1]]);

    // Confirmed again: both lines complete at the same instant, so Early's old lead is gone.
    await verify(room.id, base[1]!);
    const [e2, l2] = [await card(early!.agent, room.id), await card(late!.agent, room.id)];
    expect(e2.firstBingoAt).toBe(l2.firstBingoAt);
    expect(Date.parse(e2.firstBingoAt!)).toBeGreaterThan(Date.parse(e.firstBingoAt!));
    expect([e2.rank, l2.rank]).toEqual([1, 1]);

    // A higher score beats any bingo time.
    await verify(room.id, base[10]!);
    await h.pool.query('UPDATE bingo_cards SET layout = layout WHERE room_id = $1', [room.id]);
    expect((await board(room.id)).entries.map((x) => x.score)).toEqual([170, 170]);
  });

  it('orders equal scores by first-bingo time and puts players without bingo last', async () => {
    const room = await h.lobby(host, 25);
    const players = await Promise.all(['T1', 'T2', 'T3', 'T4'].map((n) => h.join(room.id, n)));
    await host.post(`/api/rooms/${room.id}/start`);
    const t = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 12, minutes));
    const set = (i: number, score: number, first: Date | null) =>
      h.pool.query('UPDATE bingo_cards SET score = $1, first_bingo_at = $2, bingo_count = $3 WHERE public_id = $4', [score, first, first ? 1 : 0, players[i]!.mine.card!.publicId]);
    await set(0, 300, t(30));
    await set(1, 300, t(10)); // same score, earlier bingo: ahead of T1
    await set(2, 300, t(30)); // identical to T1: shared rank
    await set(3, 300, null); // same score, no bingo: last
    const entries = (await board(room.id)).entries;
    expect(entries.map((e) => [e.displayName, e.rank])).toEqual([['T2', 1], ['T1', 2], ['T3', 2], ['T4', 4]]);
  });

  it('shows the top 10 plus totals, and each player their own position', async () => {
    const room = await h.lobby(host, 25);
    const players = await Promise.all(Array.from({ length: 13 }, (_, i) => h.join(room.id, `Player${String(i).padStart(2, '0')}`)));
    await host.post(`/api/rooms/${room.id}/start`);
    for (let i = 0; i < players.length; i++) {
      await h.pool.query('UPDATE bingo_cards SET score = $1 WHERE public_id = $2', [(13 - i) * 10, players[i]!.mine.card!.publicId]);
    }
    const lb = await board(room.id);
    expect(lb.entries).toHaveLength(10);
    expect(lb.totalPlayers).toBe(13);
    expect(lb.entries.map((e) => e.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const last = await h.pool.query<{ rank: number }>(
      `SELECT rank FROM (SELECT public_id, RANK() OVER (ORDER BY score DESC) AS rank FROM bingo_cards WHERE room_id = $1) x WHERE public_id = $2`,
      [room.id, players[12]!.mine.card!.publicId]);
    expect(Number(last.rows[0]!.rank)).toBe(13);
  });
});

describe('finished matches are immutable', () => {
  it('stores final ranks and refuses every later change', async () => {
    const { room, players } = await liveRoom(['Champ', 'Second']);
    const [champ, second] = players;
    const events = await h.events(host, room);
    for (const id of lineEvents(champ!.mine.card!, 0)) await verify(room.id, id);
    // Hand Champ a clear lead that Second cannot share.
    await h.pool.query('UPDATE bingo_cards SET score = score - 20 WHERE public_id = $1', [second!.mine.card!.publicId]);
    const finished = await host.post<RoomDto>(`/api/rooms/${room.id}/finish`);
    expect(finished.data.status).toBe('FINISHED');

    const stored = await h.pool.query<{ public_id: string; final_rank: number; score: number }>('SELECT public_id, final_rank, score FROM bingo_cards WHERE room_id = $1 ORDER BY final_rank', [room.id]);
    expect(stored.rows.map((r) => r.final_rank)).toEqual([1, 2]);
    expect(stored.rows[0]!.public_id).toBe(champ!.mine.card!.publicId);

    const unconfirmed = events.find((e) => !lineEvents(champ!.mine.card!, 0).includes(e.id))!;
    const confirmed = lineEvents(champ!.mine.card!, 0)[0]!;
    const refused = [
      await verify(room.id, unconfirmed.id),
      await unverify(room.id, confirmed),
      await champ!.agent.post(`/api/rooms/${room.id}/my-card/reshuffle`),
      await host.post(`/api/rooms/${room.id}/finish`),
      await host.post(`/api/rooms/${room.id}/start`),
      await host.post(`/api/rooms/${room.id}/return-to-draft`),
      await host.patch(`/api/rooms/${room.id}`, { name: 'Rewritten history' }),
      await host.post(`/api/rooms/${room.id}/events`, { custom: { title: 'After the fact', category: 'combat', rarity: 'common' } }),
      await host.post(`/api/rooms/${room.id}/participants/${second!.mine.participant!.id}/ban`),
      await champ!.agent.post(`/api/rooms/${room.id}/messages`, { content: 'gg' }),
    ];
    expect(refused.map((r) => r.status)).toEqual(Array(refused.length).fill(409));

    const after = await h.pool.query('SELECT public_id, final_rank, score FROM bingo_cards WHERE room_id = $1 ORDER BY final_rank', [room.id]);
    expect(after.rows).toEqual(stored.rows);
    const result = (await h.agent().get<PublicCardDto>(`/api/cards/${champ!.mine.card!.publicId}`)).data;
    expect(result.card).toMatchObject({ rank: 1, totalPlayers: 2, bingoCount: 1 });
    expect((await board(room.id)).entries.map((e) => e.displayName)).toEqual(['Champ', 'Second']);
  });

  it('is enforced by the database even if application checks are bypassed', async () => {
    const { room, players } = await liveRoom(['Trigger']);
    const [event] = await h.events(host, room);
    await host.post(`/api/rooms/${room.id}/finish`);
    const publicId = players[0]!.mine.card!.publicId;
    await expect(h.pool.query('UPDATE bingo_cards SET score = 9999 WHERE public_id = $1', [publicId])).rejects.toThrow(/finished/);
    await expect(h.pool.query('UPDATE room_events SET verified_at = now() WHERE id = $1', [event!.id])).rejects.toThrow(/finished/);
    await expect(h.pool.query(`INSERT INTO room_events (room_id, title, category, rarity) VALUES ($1, 'Late event', 'combat', 'rare')`, [room.id])).rejects.toThrow(/finished/);
  });

  it('announces how many players achieved bingo', async () => {
    const { room, players } = await liveRoom(['B1', 'B2', 'B3']);
    for (const id of lineEvents(players[0]!.mine.card!, 0)) await verify(room.id, id);
    const withBingo = (await Promise.all(players.map((p) => card(p.agent, room.id)))).filter((c) => c.bingoCount > 0).length;
    await host.post(`/api/rooms/${room.id}/finish`);
    const messages = (await h.agent().get<ChatMessageDto[]>(`/api/rooms/${room.id}/messages`)).data;
    expect(messages.at(-1)!.content).toBe(`The match has ended. ${withBingo} ${withBingo === 1 ? 'player' : 'players'} achieved bingo.`);
    expect((await board(room.id)).bingoPlayers).toBe(withBingo);
  });
});
