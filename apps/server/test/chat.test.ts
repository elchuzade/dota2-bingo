import type { ChatMessageDto, LeaderboardDto, MyCardDto, RoomDto } from '@dota-bingo/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Agent, type Harness } from './helpers';

let h: Harness;
let host: Agent;
beforeAll(async () => {
  h = await startHarness();
  host = (await h.host()).agent;
});
afterAll(() => h.stop());

const say = (a: Agent, roomId: string, body: unknown) => a.post<ChatMessageDto>(`/api/rooms/${roomId}/messages`, body);
const history = async (roomId: string) => (await h.agent().get<ChatMessageDto[]>(`/api/rooms/${roomId}/messages`)).data;

describe('chat', () => {
  it('lets joined players talk, with name, time and type', async () => {
    const room = await h.lobby(host);
    const p = await h.join(room.id, 'Talker');
    const sent = await say(p.agent, room.id, { content: '  hello   there  ' });
    expect(sent.status).toBe(201);
    expect(sent.data).toMatchObject({ type: 'chat', content: 'hello there', author: 'Talker', participantId: p.mine.participant!.id });
    expect(Date.parse(sent.data.createdAt)).toBeGreaterThan(Date.now() - 5000);
    expect((await say(p.agent, room.id, { reaction: 'BINGO!' })).data).toMatchObject({ type: 'reaction', content: 'BINGO!' });
    expect((await say(p.agent, room.id, { reaction: 'nope' })).status).toBe(400);
    expect((await say(p.agent, room.id, { content: 'x'.repeat(251) })).status).toBe(400);
    expect((await say(p.agent, room.id, { content: '' })).status).toBe(400);
    expect((await say(h.agent(), room.id, { content: 'not joined' })).status).toBe(403);

    const log = await history(room.id);
    expect(log.map((m) => m.type)).toEqual(['system', 'chat', 'reaction']);
  });

  it('stores markup as plain text', async () => {
    const room = await h.lobby(host);
    const p = await h.join(room.id, 'Script Kid');
    const payload = '<img src=x onerror=alert(1)> <a href="https://evil.example">click</a>';
    const sent = await say(p.agent, room.id, { content: payload });
    expect(sent.data.content).toBe(payload); // unchanged text; the client renders it as text, never as HTML
    const res = await fetch(`${h.base}/api/rooms/${room.id}/messages`);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
  });

  it('posts host messages as announcements', async () => {
    const owner = await h.host();
    const room = await h.lobby(owner.agent);
    const sent = await say(owner.agent, room.id, { content: 'Draft starts in 5 minutes' });
    expect(sent.data).toMatchObject({ type: 'announcement', author: owner.user.username, participantId: null });
  });

  it('can be switched off by the host, who can still announce', async () => {
    const room = await h.lobby(host);
    const p = await h.join(room.id, 'Quieted');
    expect((await host.patch<RoomDto>(`/api/rooms/${room.id}`, { chatEnabled: false })).data.chatEnabled).toBe(false);
    expect((await say(p.agent, room.id, { content: 'hello?' })).status).toBe(403);
    expect((await say(p.agent, room.id, { reaction: 'GG' })).status).toBe(403);
    expect((await say(host, room.id, { content: 'Chat is off for now' })).status).toBe(201);
    await host.patch(`/api/rooms/${room.id}`, { chatEnabled: true });
    expect((await say(p.agent, room.id, { content: 'back' })).status).toBe(201);
  });

  it('returns recent history, oldest first, capped', async () => {
    const room = await h.lobby(host);
    const p = await h.join(room.id, 'Chatty');
    for (let i = 0; i < 85; i++) await say(p.agent, room.id, { content: `message ${i}` });
    const log = await history(room.id);
    expect(log).toHaveLength(80);
    expect(log.at(-1)!.content).toBe('message 84');
    expect(log[0]!.content).toBe('message 5');
  });
});

describe('moderation', () => {
  it('deletes messages', async () => {
    const room = await h.lobby(host);
    const p = await h.join(room.id, 'Rude');
    const msg = (await say(p.agent, room.id, { content: 'something rude' })).data;
    expect((await p.agent.del(`/api/rooms/${room.id}/messages/${msg.id}`)).status).toBe(401);
    expect((await host.del(`/api/rooms/${room.id}/messages/${msg.id}`)).status).toBe(200);
    expect((await host.del(`/api/rooms/${room.id}/messages/${msg.id}`)).status).toBe(404);
    expect((await history(room.id)).some((m) => m.id === msg.id)).toBe(false);
    const other = await h.lobby(host);
    expect((await host.del(`/api/rooms/${other.id}/messages/${msg.id}`)).status).toBe(404);
  });

  it('mutes and unmutes a player', async () => {
    const room = await h.lobby(host);
    const p = await h.join(room.id, 'Loud');
    const url = `/api/rooms/${room.id}/participants/${p.mine.participant!.id}/mute`;
    await host.post(url);
    expect((await say(p.agent, room.id, { content: 'can you hear me' })).status).toBe(403);
    expect((await p.agent.get<MyCardDto>(`/api/rooms/${room.id}/my-card`)).data.participant!.isMuted).toBe(true);
    expect((await p.agent.post(`/api/rooms/${room.id}/my-card/reshuffle`)).status).toBe(200); // still playing
    await host.post(url, { value: false });
    expect((await say(p.agent, room.id, { content: 'thanks' })).status).toBe(201);
  });

  it('bans a player: messages vanish, the card leaves the leaderboard, access ends', async () => {
    const room = await h.lobby(host);
    const bad = await h.join(room.id, 'Banned');
    const good = await h.join(room.id, 'Fine');
    await say(bad.agent, room.id, { content: 'spam spam spam' });
    await host.post(`/api/rooms/${room.id}/start`);
    await host.post(`/api/rooms/${room.id}/participants/${bad.mine.participant!.id}/ban`);

    expect((await history(room.id)).some((m) => m.author === 'Banned')).toBe(false);
    const lb = (await h.agent().get<LeaderboardDto>(`/api/rooms/${room.id}/leaderboard`)).data;
    expect(lb.entries.map((e) => e.displayName)).toEqual(['Fine']);
    expect(lb.totalPlayers).toBe(1);
    expect((await say(bad.agent, room.id, { content: 'let me in' })).status).toBe(403);
    expect((await bad.agent.get(`/api/rooms/${room.id}/my-card`)).status).toBe(403);
    expect((await bad.agent.post(`/api/rooms/${room.id}/join`, { displayName: 'Banned' })).status).toBe(403);
    expect((await h.agent().get(`/api/cards/${bad.mine.card!.publicId}`)).status).toBe(404);
    expect((await good.agent.get<MyCardDto>(`/api/rooms/${room.id}/my-card`)).data.card).toMatchObject({ rank: 1, totalPlayers: 1 });

    // Lifting the ban restores a card that kept up with confirmations made meanwhile.
    const event = bad.mine.card!.layout[0]!;
    await host.post(`/api/rooms/${room.id}/events/${event}/verify`);
    await host.post(`/api/rooms/${room.id}/participants/${bad.mine.participant!.id}/ban`, { value: false });
    expect((await bad.agent.get<MyCardDto>(`/api/rooms/${room.id}/my-card`)).data.card!.score).toBe(10);
  });
});

describe('chat rate limiting', () => {
  it('allows a burst of five messages per ten seconds per player', async () => {
    const limited = await startHarness({ rateLimits: true });
    try {
      const owner = (await limited.host()).agent;
      const room = await limited.lobby(owner);
      const a = await limited.join(room.id, 'Spammer');
      const b = await limited.join(room.id, 'Bystander');
      const statuses: number[] = [];
      for (let i = 0; i < 8; i++) statuses.push((await say(a.agent, room.id, { content: `spam ${i}` })).status);
      expect(statuses).toEqual([201, 201, 201, 201, 201, 429, 429, 429]);
      const blocked = await say(a.agent, room.id, { reaction: 'GG' });
      expect(blocked.error?.code).toBe('rate_limited');
      // Same address, different player: not affected.
      expect((await say(b.agent, room.id, { content: 'I am fine' })).status).toBe(201);
      expect((await history(room.id)).filter((m) => m.author === 'Spammer')).toHaveLength(5);
    } finally {
      await limited.stop();
    }
  });
});
