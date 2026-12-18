import type { CardDto, RoomDto } from '@dota-bingo/shared';

export const clockTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export const dateTime = (iso: string) =>
  new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

const day = (d: string, withYear: boolean) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: withYear ? 'numeric' : undefined, timeZone: 'UTC' });

export function dateRange(start: string | null, end: string | null): string {
  if (!start) return 'Dates to be announced';
  if (!end || end === start) return day(start, true);
  return `${day(start, start.slice(0, 4) !== end.slice(0, 4))} – ${day(end, true)}`;
}

export const today = () => new Date().toISOString().slice(0, 10);
export const isRunning = (t: { startDate: string | null; endDate: string | null }) =>
  !!t.startDate && t.startDate <= today() && (t.endDate ?? t.startDate) >= today();

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const matchTitle = (r: Pick<RoomDto, 'teamA' | 'teamB'>) => `${r.teamA} vs ${r.teamB}`;

export const roomUrl = (slug: string) => `${location.origin}/room/${slug}`;
export const cardUrl = (publicId: string) => `${location.origin}/card/${publicId}`;

export function shareTexts(card: CardDto, room: RoomDto) {
  const url = cardUrl(card.publicId);
  const result = card.bingoCount > 0 ? `got ${plural(card.bingoCount, 'BINGO')}` : `scored ${card.score} points`;
  return {
    x: `I ${result} watching ${matchTitle(room)}. Finished #${card.rank} out of ${plural(card.totalPlayers, 'player')}. Dota Bingo: ${url}`,
    twitch: `DOTA BINGO | ${plural(card.bingoCount, 'Bingo')} | ${card.score} pts | #${card.rank}/${card.totalPlayers} | ${url}`,
  };
}

export const xIntent = (text: string) => `https://x.com/intent/post?text=${encodeURIComponent(text)}`;

/** For <input type="datetime-local">, which works in local time without a zone. */
export function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
export const fromLocalInput = (v: string): string | null => (v ? new Date(v).toISOString() : null);
