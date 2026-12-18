import type { LeaderboardDto, RoomDto, RoomEventDto, TournamentDto } from '@dota-bingo/shared';
import { CalendarDays, MapPin, Radio, Users } from 'lucide-react';
import { Link } from 'react-router';
import { clockTime, dateRange, isRunning, matchTitle, plural } from '../lib/format';
import { cx, StatusBadge } from './ui';

export function Leaderboard({ board, meId, showAll }: { board: LeaderboardDto | undefined; meId?: string | null; showAll?: boolean }) {
  if (!board?.entries.length) return <p className="px-3 py-6 text-center text-[13px] text-muted">No cards yet.</p>;
  return (
    <ol className="divide-y divide-line/60">
      {board.entries.map((e) => (
        <li key={e.participantId} className={cx('flex items-center gap-2.5 px-3 py-1.5 text-[14px]', e.participantId === meId && 'bg-gold/10')}>
          <span className={cx('tabular w-6 text-right font-condensed text-[15px] font-semibold', e.rank <= 3 ? 'text-gold' : 'text-muted')}>{e.rank}</span>
          <span className="min-w-0 flex-1 truncate">{e.displayName}{e.participantId === meId && <span className="ml-1.5 text-[12px] text-gold">you</span>}</span>
          {e.bingoCount > 0 && <span className="rounded-sm bg-gold/15 px-1.5 font-condensed text-[12px] font-semibold text-gold">{e.bingoCount}×</span>}
          <span className="tabular w-11 text-right font-semibold">{e.score}</span>
        </li>
      ))}
      {!showAll && board.totalPlayers > board.entries.length && (
        <li className="px-3 py-1.5 text-center text-[12px] text-muted">Top {board.entries.length} of {board.totalPlayers}</li>
      )}
    </ol>
  );
}

/** Confirmed events, newest first. Derived from room state, so it survives reloads. */
export function EventFeed({ events }: { events: RoomEventDto[] }) {
  const confirmed = events.filter((e) => e.verifiedAt).sort((a, b) => b.verifiedAt!.localeCompare(a.verifiedAt!));
  if (!confirmed.length) return <p className="px-3 py-6 text-center text-[13px] text-muted">Nothing confirmed yet. The host confirms events as they happen.</p>;
  return (
    <ul className="divide-y divide-line/60">
      {confirmed.map((e) => (
        <li key={e.id} className="flex animate-rise items-baseline gap-2.5 px-3 py-1.5 text-[14px]">
          <span className="size-1.5 shrink-0 translate-y-[-2px] rounded-full bg-[#6fa386]" aria-hidden />
          <span className="min-w-0 flex-1">{e.title}</span>
          <time dateTime={e.verifiedAt!} className="tabular text-[12px] text-muted">{clockTime(e.verifiedAt!)}</time>
        </li>
      ))}
    </ul>
  );
}

export function RoomRow({ room }: { room: RoomDto }) {
  return (
    <Link to={`/room/${room.slug}`} className="panel group flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 transition-colors hover:border-muted">
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold group-hover:text-gold">{room.name}</p>
        <p className="truncate text-[13px] text-muted">
          {matchTitle(room)}{room.matchNumber > 1 && ` · Game ${room.matchNumber}`}{room.tournamentName && ` · ${room.tournamentName}`}
        </p>
      </div>
      <p className="text-[13px] text-muted">hosted by <span className="text-ink">{room.hostUsername}</span></p>
      <p className="flex items-center gap-1 text-[13px] text-muted"><Users className="size-3.5" aria-hidden />{room.playerCount}</p>
      <StatusBadge status={room.status} />
    </Link>
  );
}

export function TournamentCard({ t }: { t: TournamentDto }) {
  const running = isRunning(t);
  return (
    <Link to={`/tournament/${t.slug}`} className="panel group flex flex-col gap-2 p-4 transition-colors hover:border-muted">
      <div className="flex items-center justify-between gap-2">
        <span className="label">{t.tier ?? 'Tournament'}</span>
        {running && <span className="flex items-center gap-1 font-condensed text-[12px] font-semibold tracking-[0.12em] text-[#9fd0b3] uppercase"><Radio className="size-3" aria-hidden />Ongoing</span>}
      </div>
      <p className="font-display text-[19px] leading-snug group-hover:text-gold">{t.name}</p>
      <div className="mt-auto space-y-0.5 pt-1 text-[13px] text-muted">
        <p className="flex items-center gap-1.5"><CalendarDays className="size-3.5 shrink-0" aria-hidden />{dateRange(t.startDate, t.endDate)}</p>
        {t.location && <p className="flex items-center gap-1.5"><MapPin className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{t.location}</span></p>}
      </div>
      <p className={cx('border-t border-line/70 pt-2 text-[13px]', t.liveRoomCount ? 'text-gold' : 'text-muted')}>
        {t.liveRoomCount ? `${plural(t.liveRoomCount, 'bingo room')} open now` : t.roomCount ? plural(t.roomCount, 'past room') : 'No rooms yet'}
      </p>
    </Link>
  );
}
