import { createHash } from 'node:crypto';
import * as cheerio from 'cheerio';
import type { TournamentMatchDto } from '@dota-bingo/shared';

const WIKI_PATH = '/dota2/';

/** "/dota2/EPL/Masters/4#Dec_16" -> "EPL/Masters/4". Null for anything that is not an article. */
export function pageFromPath(path: string): string | null {
  if (!path.startsWith(WIKI_PATH)) return null;
  let page: string;
  try {
    page = decodeURIComponent(path.slice(WIKI_PATH.length).split(/[?#]/)[0]!);
  } catch {
    return null;
  }
  page = page.replace(/ /g, '_').replace(/^_+|_+$/g, '');
  if (!page || page.length > 200 || /[<>[\]{}|\n]/.test(page) || /^(index|api)\.php/i.test(page)) return null;
  if (/^(Special|Category|File|Template|User|Liquipedia|Portal|Module|Help|Talk)(_talk)?:/i.test(page)) return null;
  return page;
}

/**
 * Takes only the page title out of a pasted link. The host must be Liquipedia's Dota 2 wiki;
 * the server then calls its own fixed API URL, so a pasted link never decides where we connect.
 */
export function pageFromUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    return null;
  }
  if (!/^(www\.)?liquipedia\.(net|org)$/i.test(url.hostname)) return null;
  return pageFromPath(url.pathname);
}

/** The page and each of its parents, deepest first: tournament links often point at sub-pages. */
export const withParents = (page: string): string[] => {
  const parts = page.split('/');
  return parts.map((_, i) => parts.slice(0, parts.length - i).join('/'));
};

export const sourceUrl = (page: string) => `https://liquipedia.net${WIKI_PATH}${page.split('/').map(encodeURIComponent).join('/')}`;

export interface PortalList {
  upcoming: string[];
  ongoing: string[];
}

/** Reads the tournament links under the Upcoming and Ongoing headings of Portal:Tournaments. */
export function parsePortal(html: string): PortalList {
  const $ = cheerio.load(html);
  const section = (id: string) => {
    const table = $(`h3#${id}`).closest('.mw-heading').nextAll('.tournaments-listing').first();
    const pages = table
      .find('td.column__tournament a')
      .map((_, a) => pageFromPath($(a).attr('href') ?? ''))
      .get()
      .filter((p): p is string => !!p);
    return [...new Set(pages)];
  };
  return { upcoming: section('Upcoming'), ongoing: section('Ongoing') };
}

export interface TickerMatch extends TournamentMatchDto {
  page: string;
}

/** Reads upcoming and running matches from the Liquipedia:Matches ticker. Played matches are skipped. */
export function parseMatches(html: string, now = Date.now()): TickerMatch[] {
  const $ = cheerio.load(html);
  const out = new Map<string, TickerMatch>();
  $('.match-ticker-card').each((_, el) => {
    const card = $(el);
    const ts = Number(card.attr('data-match-timestamp')) * 1000;
    const page = pageFromPath(card.find('.match-ticker-card-tournament-name a').attr('href') ?? '');
    const teams = card.find('.match-ticker-card__opponent').map((_, o) => $(o).find('.team-name').first().text().trim() || 'TBD').get();
    const played = card.find('.match-ticker-card__opponent-score').text().trim() !== '';
    if (!page || !Number.isFinite(ts) || teams.length !== 2 || played || ts < now - 8 * 3600_000) return;

    const header = card.find('.match-ticker-card__header').children('div').last().text().trim();
    const bestOf = /\bBo(\d)\b/.exec(header);
    const stage = header.replace(/\s*-?\s*Bo\d\s*$/, '').trim();
    const startsAt = new Date(ts).toISOString();
    const key = createHash('sha256').update(`${page}|${teams[0]}|${teams[1]}|${startsAt}`).digest('hex').slice(0, 12);
    out.set(key, { key, page, teamA: teams[0]!, teamB: teams[1]!, startsAt, stage: stage || null, bestOf: bestOf ? Number(bestOf[1]) : null });
  });
  return [...out.values()].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

/** Returns the parameter text of each `{{name|...}}` call, honouring nested templates and links. */
export function findTemplates(wikitext: string, name: string): string[] {
  const out: string[] = [];
  const open = new RegExp(`\\{\\{\\s*${name.replace(/ /g, '[ _]')}\\s*[|}\\n]`, 'gi');
  for (let m = open.exec(wikitext); m; m = open.exec(wikitext)) {
    let depth = 0;
    for (let i = m.index; i < wikitext.length - 1; i++) {
      const two = wikitext.slice(i, i + 2);
      if (two === '{{') { depth++; i++; }
      else if (two === '}}') {
        depth--; i++;
        if (depth === 0) {
          out.push(wikitext.slice(m.index + 2, i - 1));
          break;
        }
      }
    }
  }
  return out;
}

/** Splits template text on top-level pipes. The first part is the template name. */
export function splitParams(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const two = body.slice(i, i + 2);
    if (two === '{{' || two === '[[') { depth++; i++; }
    else if (two === '}}' || two === ']]') { depth--; i++; }
    else if (body[i] === '|' && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  return parts;
}

function namedParams(body: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of splitParams(body).slice(1)) {
    const eq = part.indexOf('=');
    if (eq > 0) map.set(part.slice(0, eq).trim().toLowerCase(), part.slice(eq + 1).trim());
  }
  return map;
}

/** Reduces wikitext to plain text: no comments, refs, templates, link syntax or markup. */
export function plain(value: string | undefined, max = 120): string | null {
  if (!value) return null;
  const text = value
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<ref[\s\S]*?(<\/ref>|\/>)/gi, '')
    .replace(/<br\s*\/?>/gi, ', ')
    .replace(/<[^>]+>/g, '')
    .replace(/\{\{[^{}]*\}\}/g, '')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/\[\S+\s+([^\]]*)\]/g, '$1')
    .replace(/'{2,}/g, '')
    .replace(/[{}[\]|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text ? text.slice(0, max) : null;
}

const isoDate = (v: string | undefined): string | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v?.trim() ?? '');
  return m && !Number.isNaN(Date.parse(m[0])) ? m[0] : null;
};

const HANDLE = /^[\w.@/-]{2,80}$/;

function streamFrom(p: Map<string, string>): string | null {
  const twitch = p.get('twitch');
  if (twitch && /^\w{2,40}$/.test(twitch)) return `https://www.twitch.tv/${twitch}`;
  const youtube = p.get('youtube');
  if (youtube && HANDLE.test(youtube)) {
    return `https://www.youtube.com/${/^(@|channel\/|c\/|user\/)/.test(youtube) ? youtube : `@${youtube}`}`;
  }
  const kick = p.get('kick');
  if (kick && /^[\w-]{2,40}$/.test(kick)) return `https://kick.com/${kick}`;
  return null;
}

export interface TournamentInfo {
  name: string;
  tier: string | null;
  startDate: string | null;
  endDate: string | null;
  location: string | null;
  prizePool: string | null;
  streamUrl: string | null;
  teams: string[];
}

/** Reads a tournament page's infobox and participant list. Null when the page is not a tournament. */
export function parseTournament(wikitext: string, page: string): TournamentInfo | null {
  const infobox = findTemplates(wikitext, 'Infobox league')[0];
  if (!infobox) return null;
  const p = namedParams(infobox);

  const tierNumber = plain(p.get('liquipediatier'), 12);
  const tierType = plain(p.get('liquipediatiertype'), 20);
  const tier = [tierType, tierNumber && /^\d$/.test(tierNumber) ? `Tier ${tierNumber}` : tierNumber].filter(Boolean).join(' · ') || null;

  const place = [plain(p.get('city'), 40), plain(p.get('country'), 40)].filter(Boolean).join(', ');
  const type = plain(p.get('type'), 30);
  const location = [place, type].filter(Boolean).join(' · ') || null;

  const prize = plain(p.get('prizepoolusd'), 20)?.replace(/[^\d]/g, '');
  const teams = new Set<string>();
  for (const block of findTemplates(wikitext, 'TeamParticipants')) {
    for (const opponent of findTemplates(block, 'Opponent')) {
      const name = plain(splitParams(opponent)[1], 60);
      if (name && !name.includes('=') && !/^tbd$/i.test(name)) teams.add(name);
    }
  }

  return {
    name: plain(p.get('name')) ?? page.replace(/_/g, ' '),
    tier,
    startDate: isoDate(p.get('sdate')),
    endDate: isoDate(p.get('edate')) ?? isoDate(p.get('sdate')),
    location,
    prizePool: prize ? `$${Number(prize).toLocaleString('en-US')}` : null,
    streamUrl: streamFrom(p),
    teams: [...teams].slice(0, 64),
  };
}
