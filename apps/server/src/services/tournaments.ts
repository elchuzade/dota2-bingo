import { createHash } from 'node:crypto';
import type { TournamentDto, TournamentMatchDto } from '@dota-bingo/shared';
import type pg from 'pg';
import { isUniqueViolation, type Db } from '../db';
import { AppError, badRequest, notFound } from '../errors';
import type { LiquipediaClient } from '../liquipedia/client';
import { pageFromUrl, parseMatches, parsePortal, parseTournament, sourceUrl, withParents, type TournamentInfo } from '../liquipedia/parse';

interface TournamentRow {
  id: string;
  page: string;
  slug: string;
  name: string;
  tier: string | null;
  start_date: string | null;
  end_date: string | null;
  location: string | null;
  prize_pool: string | null;
  stream_url: string | null;
  teams: string[];
  matches: TournamentMatchDto[];
  synced_at: Date;
  room_count: number;
  live_room_count: number;
}

const VIEW = `
  SELECT t.*,
    (SELECT count(*)::int FROM rooms r WHERE r.tournament_id = t.id AND r.status <> 'DRAFT') AS room_count,
    (SELECT count(*)::int FROM rooms r WHERE r.tournament_id = t.id AND r.status IN ('LOBBY', 'LIVE')) AS live_room_count
  FROM tournaments t`;

const toDto = (t: TournamentRow): TournamentDto => ({
  id: t.id,
  slug: t.slug,
  name: t.name,
  tier: t.tier,
  startDate: t.start_date,
  endDate: t.end_date,
  location: t.location,
  prizePool: t.prize_pool,
  streamUrl: t.stream_url,
  teams: t.teams,
  // Matches that started more than half a day ago are over.
  matches: t.matches.filter((m) => Date.parse(m.startsAt) > Date.now() - 12 * 3600_000),
  sourceUrl: sourceUrl(t.page),
  roomCount: t.room_count,
  liveRoomCount: t.live_room_count,
});

/** Running and upcoming tournaments, plus recently ended ones that had rooms. */
export async function listTournaments(db: Db): Promise<TournamentDto[]> {
  const { rows } = await db.query<TournamentRow>(
    `SELECT * FROM (${VIEW}) v
     WHERE end_date >= current_date - 1 OR (room_count > 0 AND end_date >= current_date - 14)
     ORDER BY (start_date > current_date), CASE WHEN start_date > current_date THEN start_date END, end_date, name
     LIMIT 120`,
  );
  return rows.map(toDto);
}

export async function getTournament(db: Db, slugOrId: string): Promise<TournamentDto> {
  const byId = /^[0-9a-f-]{36}$/i.test(slugOrId);
  const { rows } = await db.query<TournamentRow>(`${VIEW} WHERE ${byId ? 't.id::text' : 't.slug'} = $1`, [slugOrId.toLowerCase()]);
  if (!rows[0]) throw notFound('Tournament not found');
  return toDto(rows[0]);
}

const slugify = (page: string) =>
  page.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'tournament';

async function upsert(db: Db, page: string, info: TournamentInfo): Promise<string> {
  const run = (slug: string) =>
    db.query<{ id: string }>(
      `INSERT INTO tournaments (page, slug, name, tier, start_date, end_date, location, prize_pool, stream_url, teams)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (page) DO UPDATE SET name = EXCLUDED.name, tier = EXCLUDED.tier, start_date = EXCLUDED.start_date,
         end_date = EXCLUDED.end_date, location = EXCLUDED.location, prize_pool = EXCLUDED.prize_pool,
         stream_url = EXCLUDED.stream_url, teams = EXCLUDED.teams, synced_at = now()
       RETURNING id`,
      [page, slug, info.name, info.tier, info.startDate, info.endDate, info.location, info.prizePool, info.streamUrl, JSON.stringify(info.teams)],
    );
  try {
    return (await run(slugify(page))).rows[0]!.id;
  } catch (err) {
    // Two different pages can reduce to one slug; tell them apart with a short hash.
    if (!isUniqueViolation(err, 'tournaments_slug_key')) throw err;
    const suffix = createHash('sha256').update(page).digest('hex').slice(0, 6);
    return (await run(`${slugify(page).slice(0, 72)}-${suffix}`)).rows[0]!.id;
  }
}

async function fetchAndStore(db: Db, client: LiquipediaClient, pages: string[]): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (let i = 0; i < pages.length; i += 50) {
    const batch = pages.slice(i, i + 50);
    const found = await client.wikitext(batch);
    for (const requested of batch) {
      const hit = found.get(requested);
      const info = hit && parseTournament(hit.wikitext, hit.page);
      if (hit && info) ids.set(requested, await upsert(db, hit.page, info));
    }
  }
  return ids;
}

const RECENT_MINUTES = 30;

/** Resolves a pasted Liquipedia link to a stored tournament, fetching it if we do not have it fresh. */
export async function importTournament(pool: pg.Pool, client: LiquipediaClient | null, url: string): Promise<TournamentDto> {
  const page = pageFromUrl(url);
  if (!page) throw badRequest('Paste a link to a tournament page on liquipedia.net/dota2', { url: 'Not a Liquipedia Dota 2 tournament link' });
  const candidates = withParents(page);

  const cached = await pool.query<{ id: string; fresh: boolean }>(
    `SELECT id, synced_at > now() - make_interval(mins => $2) AS fresh FROM tournaments
     WHERE lower(page) = ANY($1::text[]) ORDER BY char_length(page) DESC LIMIT 1`,
    [candidates.map((c) => c.toLowerCase()), RECENT_MINUTES],
  );
  if (cached.rows[0] && (cached.rows[0].fresh || !client)) return getTournament(pool, cached.rows[0].id);
  if (!client) throw new AppError(503, 'sync_disabled', 'Liquipedia lookups are not configured on this server. Fill the match in by hand.');

  let ids: Map<string, string>;
  try {
    ids = await fetchAndStore(pool, client, candidates);
  } catch (err) {
    console.error('[liquipedia] import failed:', (err as Error).message);
    if (cached.rows[0]) return getTournament(pool, cached.rows[0].id);
    throw new AppError(502, 'liquipedia_unavailable', 'Liquipedia did not answer. Try again in a minute, or fill the match in by hand.');
  }
  const id = candidates.map((c) => ids.get(c)).find(Boolean);
  if (!id) throw new AppError(404, 'not_a_tournament', 'That page does not look like a tournament page');
  return getTournament(pool, id);
}

/** Refreshes the tournament list from Portal:Tournaments. */
export async function syncTournaments(pool: pg.Pool, client: LiquipediaClient): Promise<number> {
  const list = parsePortal(await client.html('Portal:Tournaments'));
  const ids = await fetchAndStore(pool, client, [...new Set([...list.ongoing, ...list.upcoming])]);
  return ids.size;
}

/** Refreshes upcoming matches from the Liquipedia:Matches ticker and attaches them to tournaments. */
export async function syncMatches(pool: pg.Pool, client: LiquipediaClient): Promise<number> {
  const matches = parseMatches(await client.html('Liquipedia:Matches'));
  const pages = [...new Set(matches.map((m) => m.page))];

  const known = async () => {
    const { rows } = await pool.query<{ id: string; page: string }>('SELECT id, page FROM tournaments');
    return new Map(rows.map((r) => [r.page.toLowerCase(), r.id]));
  };
  const resolve = (map: Map<string, string>, page: string) => withParents(page).map((p) => map.get(p.toLowerCase())).find(Boolean);

  let map = await known();
  const unknown = pages.filter((p) => !resolve(map, p));
  if (unknown.length) {
    await fetchAndStore(pool, client, [...new Set(unknown.flatMap(withParents))].slice(0, 50));
    map = await known();
  }

  const byTournament = new Map<string, TournamentMatchDto[]>();
  for (const { page, ...match } of matches) {
    const id = resolve(map, page);
    if (id) byTournament.set(id, [...(byTournament.get(id) ?? []), match]);
  }
  const ids = [...byTournament.keys()];
  await pool.query(
    `UPDATE tournaments t SET matches = COALESCE(v.matches, '[]'::jsonb)
     FROM (SELECT t2.id, x.matches FROM tournaments t2
           LEFT JOIN unnest($1::uuid[], $2::jsonb[]) AS x(id, matches) ON x.id = t2.id) v
     WHERE t.id = v.id AND t.matches IS DISTINCT FROM COALESCE(v.matches, '[]'::jsonb)`,
    [ids, ids.map((id) => JSON.stringify(byTournament.get(id)))],
  );
  return matches.length;
}

const HOUR = 3600_000;
const JOBS = [
  { key: 'tournaments', everyMs: 6 * HOUR, run: syncTournaments },
  { key: 'matches', everyMs: HOUR / 3, run: syncMatches },
] as const;

/**
 * Keeps tournament data fresh in the background. Visitors only ever read our own tables.
 * Last-run times live in the database, so restarts do not cause extra requests.
 */
export function startTournamentSync(pool: pg.Pool, client: LiquipediaClient): () => void {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const job of JOBS) {
        const { rows } = await pool.query<{ synced_at: Date }>('SELECT synced_at FROM sync_state WHERE key = $1', [job.key]);
        if (rows[0] && Date.now() - rows[0].synced_at.getTime() < job.everyMs) continue;
        // Recorded first: a failing job waits for its next turn instead of retrying every minute.
        await pool.query('INSERT INTO sync_state (key, synced_at) VALUES ($1, now()) ON CONFLICT (key) DO UPDATE SET synced_at = now()', [job.key]);
        try {
          console.log(`[liquipedia] ${job.key}: synced ${await job.run(pool, client)}`);
        } catch (err) {
          console.error(`[liquipedia] ${job.key} failed:`, (err as Error).message);
        }
      }
    } catch (err) {
      console.error('[liquipedia] sync error:', (err as Error).message);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), 60_000);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}
