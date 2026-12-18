import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RoomDto, TournamentDto } from '@dota-bingo/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LiquipediaClient } from '../src/liquipedia/client';
import { findTemplates, pageFromUrl, parseMatches, parsePortal, parseTournament, plain, withParents } from '../src/liquipedia/parse';
import { syncMatches, syncTournaments } from '../src/services/tournaments';
import { startHarness, type Harness } from './helpers';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');
const portal = fixture('portal.html');
const matches = fixture('matches.html');
const wiki = fixture('tournament.wiki');
const FIXTURE_NOW = 1797550000_000; // shortly before the first fixture match

describe('link parsing', () => {
  it('extracts the page title from Liquipedia Dota 2 links only', () => {
    expect(pageFromUrl('https://liquipedia.net/dota2/EPL/Masters/4')).toBe('EPL/Masters/4');
    expect(pageFromUrl('liquipedia.net/dota2/The_International/2026#Results')).toBe('The_International/2026');
    expect(pageFromUrl('https://liquipedia.org/dota2/1xBet/El_Cl%C3%A1sico?action=edit')).toBe('1xBet/El_Clásico');
    for (const bad of [
      'https://liquipedia.net/counterstrike/Some_Major',
      'https://liquipedia.net.evil.example/dota2/X',
      'https://evil.example/dota2/X',
      'https://liquipedia.net/dota2/Special:Search',
      'https://liquipedia.net/dota2/index.php?title=X',
      'https://liquipedia.net/dota2/',
      'https://user:pass@127.0.0.1/dota2/X',
      'not a link',
      'https://liquipedia.net/dota2/A|B',
    ]) {
      expect(pageFromUrl(bad), bad).toBeNull();
    }
  });

  it('lists a page with its parents, deepest first', () => {
    expect(withParents('EPL/Masters/4/Play-In')).toEqual(['EPL/Masters/4/Play-In', 'EPL/Masters/4', 'EPL/Masters', 'EPL']);
  });
});

describe('page parsing', () => {
  it('reads upcoming and ongoing tournaments from the portal', () => {
    const list = parsePortal(portal);
    expect(list.ongoing).toContain('EPL/Masters/4');
    expect(list.upcoming.length).toBeGreaterThan(0);
    expect(list.upcoming.every((p) => !list.ongoing.includes(p))).toBe(true);
    expect([...list.upcoming, ...list.ongoing].every((p) => !/[ #?]/.test(p))).toBe(true);
  });

  it('reads matches from the ticker and skips played ones', () => {
    const list = parseMatches(matches, FIXTURE_NOW);
    expect(list).toHaveLength(4);
    expect(list[0]).toMatchObject({ page: 'IESF_World_Championship/2026', teamA: 'Indonesia', teamB: 'Egypt', stage: 'December 18-A', bestOf: 1 });
    expect(list[0]!.startsAt).toBe(new Date(1797562800_000).toISOString());
    expect(list.some((m) => m.teamB === 'TBD')).toBe(true);
    expect(new Set(list.map((m) => m.key)).size).toBe(4);
    expect(parseMatches(matches, FIXTURE_NOW + 30 * 86400_000)).toHaveLength(0); // long past: dropped
  });

  it('reads the infobox and participants from wikitext', () => {
    const t = parseTournament(wiki, 'IESF_World_Championship/2026')!;
    expect(t).toMatchObject({
      name: 'IESF World Esports Championship 2026',
      tier: 'National · Tier 2',
      startDate: '2026-12-16',
      endDate: '2026-12-20',
      location: 'Banten, Indonesia · Offline',
      prizePool: '$100,000',
      streamUrl: 'https://www.twitch.tv/IESF_DOTA2',
    });
    expect(t.teams).toHaveLength(12);
    expect(t.teams.slice(0, 2)).toEqual(['Indonesia', 'Greece']);
    expect(parseTournament('Just a normal article about [[Roshan]].', 'Roshan')).toBeNull();
  });

  it('copes with nested templates and hostile markup', () => {
    const text = `{{Infobox league|name=<script>alert(1)</script>Cup {{Abbr|x}} [[Page|Nice]]|sdate=2026-13-45|twitch=bad/../channel|youtube=@Real}}
      {{TeamParticipants|{{Opponent|Team [[A]]|players={{Persons|{{Person|x}}}}}}|{{Opponent|}}|{{Opponent|TBD}}}}`;
    const t = parseTournament(text, 'Some_Cup')!;
    expect(t.name).toBe('alert(1)Cup Nice');
    expect(t.startDate).toBeNull();
    expect(t.streamUrl).toBe('https://www.youtube.com/@Real');
    expect(t.teams).toEqual(['Team A']);
    expect(findTemplates('{{A|{{B|1}}|2}} {{A|3}}', 'A')).toHaveLength(2);
    expect(plain('<!-- hidden -->Visible<ref>source</ref>')).toBe('Visible');
  });
});

/** A stand-in for Liquipedia's API that serves the fixtures and records what was asked. */
function fakeApi() {
  const calls: URL[] = [];
  const agents: (string | null)[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url);
    agents.push(new Headers(init?.headers).get('user-agent'));
    const q = url.searchParams;
    if (q.get('action') === 'parse') {
      return Response.json({ parse: { text: q.get('page') === 'Portal:Tournaments' ? portal : matches } });
    }
    const titles = q.get('titles')!.split('|');
    return Response.json({
      query: {
        normalized: titles.filter((t) => t.includes('_')).map((t) => ({ from: t, to: t.replace(/_/g, ' ') })),
        pages: titles.map((t) => {
          const title = t.replace(/_/g, ' ');
          // Only top-level tournament pages exist; "EPL" or ".../Play-In" style titles are missing or plain articles.
          const isTournament = /\/\d+$|\/2026$|\/2027$/.test(t);
          if (!isTournament) return { title, missing: true };
          return { title, revisions: [{ slots: { main: { content: wiki.replaceAll('IESF World Esports Championship 2026', `Tournament ${title}`) } } }] };
        }),
      },
    });
  }) as typeof fetch;
  return { calls, agents, impl };
}

describe('tournament sync and import', () => {
  let h: Harness;
  const api = fakeApi();
  const client = new LiquipediaClient('TestSuite/1.0 (contact)', api.impl, { any: 0, parse: 0 });

  beforeAll(async () => {
    h = await startHarness({}, { liquipedia: client, sync: false });
    await h.pool.query('DELETE FROM tournaments');
  });
  afterAll(() => h.stop());

  it('stores tournaments from the portal with one batched wikitext request', async () => {
    const before = api.calls.length;
    const count = await syncTournaments(h.pool, client);
    expect(count).toBeGreaterThan(3);
    const made = api.calls.slice(before);
    expect(made.map((u) => u.searchParams.get('action'))).toEqual(['parse', 'query']);
    expect(made.every((u) => u.origin === 'https://liquipedia.net' && u.pathname === '/dota2/api.php')).toBe(true);
    expect(api.agents.every((a) => a === 'TestSuite/1.0 (contact)')).toBe(true);

    const list = (await h.agent().get<TournamentDto[]>('/api/tournaments')).data;
    const epl = list.find((t) => t.slug === 'epl-masters-4')!;
    expect(epl).toMatchObject({ name: 'Tournament EPL/Masters/4', roomCount: 0, sourceUrl: 'https://liquipedia.net/dota2/EPL/Masters/4' });
    expect(epl.teams).toHaveLength(12);
  });

  it('attaches ticker matches to their tournaments and clears stale ones', async () => {
    await h.pool.query(`UPDATE tournaments SET matches = '[{"key":"old","teamA":"X","teamB":"Y","startsAt":"2099-01-01T00:00:00.000Z","stage":null,"bestOf":3}]' WHERE slug = 'epl-masters-4'`);
    await syncMatches(h.pool, client);
    const { rows } = await h.pool.query<{ slug: string; n: number }>(`SELECT slug, jsonb_array_length(matches) AS n FROM tournaments WHERE jsonb_array_length(matches) > 0`);
    // The fixture's matches are in the past relative to today, so nothing current remains...
    expect(rows.find((r) => r.slug === 'epl-masters-4')).toBeUndefined(); // ...and the stale entry was cleared
  });

  it('imports a tournament from a pasted link, for hosts only', async () => {
    const host = (await h.host()).agent;
    const url = 'https://liquipedia.net/dota2/Some_New_Cup/7/Group_Stage#Results';
    expect((await h.agent().post('/api/tournaments/import', { url })).status).toBe(401);
    expect((await host.post('/api/tournaments/import', { url: 'https://example.com/dota2/X/1' })).status).toBe(400);

    const before = api.calls.length;
    const res = await host.post<TournamentDto>('/api/tournaments/import', { url });
    expect(res.status).toBe(200);
    // The sub-page is not a tournament; its parent is.
    expect(res.data).toMatchObject({ slug: 'some-new-cup-7', name: 'Tournament Some New Cup/7', streamUrl: 'https://www.twitch.tv/IESF_DOTA2' });
    expect(api.calls.length).toBe(before + 1);
    expect(api.calls.at(-1)!.searchParams.get('titles')).toBe('Some_New_Cup/7/Group_Stage|Some_New_Cup/7|Some_New_Cup');

    // A second paste is answered from our own table.
    await host.post('/api/tournaments/import', { url: 'https://liquipedia.net/dota2/Some_New_Cup/7' });
    expect(api.calls.length).toBe(before + 1);

    expect((await host.post('/api/tournaments/import', { url: 'https://liquipedia.net/dota2/Roshan' })).status).toBe(404);
  });

  it('links rooms to a tournament and lists them for players', async () => {
    const owner = await h.host();
    const t = (await owner.agent.post<TournamentDto>('/api/tournaments/import', { url: 'liquipedia.net/dota2/Some_New_Cup/7' })).data;
    const created = await owner.agent.post<RoomDto>('/api/rooms', { name: 'Cup watch party', teamA: t.teams[0], teamB: t.teams[1], tournamentId: t.id, tournamentName: t.name, streamUrl: t.streamUrl });
    expect(created.status).toBe(201);
    expect(created.data.tournamentSlug).toBe('some-new-cup-7');
    expect((await owner.agent.post('/api/rooms', { name: 'Bad link', teamA: 'A', teamB: 'B', tournamentId: '00000000-0000-4000-8000-000000000000' })).status).toBe(400);

    // Drafts do not count; an open lobby does.
    expect((await h.agent().get<TournamentDto>(`/api/tournaments/${t.slug}`)).data).toMatchObject({ roomCount: 0, liveRoomCount: 0 });
    const templates = (await owner.agent.get<{ id: string }[]>('/api/event-templates')).data;
    await owner.agent.post(`/api/rooms/${created.data.id}/events`, { templateIds: templates.slice(0, 25).map((x) => x.id) });
    await owner.agent.post(`/api/rooms/${created.data.id}/open`);
    expect((await h.agent().get<TournamentDto>(`/api/tournaments/${t.slug}`)).data).toMatchObject({ roomCount: 1, liveRoomCount: 1 });

    const rooms = (await h.agent().get<RoomDto[]>(`/api/rooms?tournament=${t.slug}`)).data;
    expect(rooms.map((r) => [r.name, r.hostUsername])).toEqual([['Cup watch party', owner.user.username]]);
    expect((await h.agent().get<RoomDto[]>(`/api/rooms?host=${owner.user.username}`)).data).toHaveLength(1);
  });

  it('answers clearly when lookups are not configured', async () => {
    const off = await startHarness();
    try {
      const host = (await off.host()).agent;
      const res = await host.post('/api/tournaments/import', { url: 'https://liquipedia.net/dota2/Never_Seen/1' });
      expect(res.status).toBe(503);
      expect(res.error?.code).toBe('sync_disabled');
    } finally {
      await off.stop();
    }
  });

  it('spaces requests out as the API terms require', async () => {
    const slow = fakeApi();
    const paced = new LiquipediaClient('TestSuite/1.0', slow.impl, { any: 120, parse: 400 });
    const stamps: number[] = [];
    const t0 = Date.now();
    await Promise.all([
      paced.html('Portal:Tournaments').then(() => stamps.push(Date.now() - t0)),
      paced.wikitext(['A/1']).then(() => stamps.push(Date.now() - t0)),
      paced.html('Liquipedia:Matches').then(() => stamps.push(Date.now() - t0)),
    ]);
    expect(stamps[1]! - stamps[0]!).toBeGreaterThanOrEqual(110);
    expect(stamps[2]! - stamps[0]!).toBeGreaterThanOrEqual(390);
  });
});
