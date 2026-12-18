import { eventTotal, generateLayout, MIN_EVENTS, scoreCard, type EventTemplateDto, type PublicCardDto, type RoomDto, type TournamentDto } from '@dota-bingo/shared';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, ExternalLink, MapPin, ShieldCheck, Shuffle, Trophy } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { BingoCard, EventDetail, type EventInfo } from '../components/BingoCard';
import { Page } from '../components/Layout';
import { RoomRow, TournamentCard } from '../components/Panels';
import { ShareBar } from '../components/Share';
import { Button, ButtonLink, Empty, PageHeader, Spinner, StatusBadge } from '../components/ui';
import { api, RequestError } from '../lib/api';
import { dateRange, dateTime, isRunning, matchTitle, plural } from '../lib/format';
import { useConfig, useMe, useTitle } from '../lib/hooks';

const useRooms = (query: string, enabled = true) =>
  useQuery({ queryKey: ['rooms', query], queryFn: () => api.get<RoomDto[]>(`/rooms${query}`), refetchInterval: 30_000, enabled });
const useTournaments = () => useQuery({ queryKey: ['tournaments'], queryFn: () => api.get<TournamentDto[]>('/tournaments'), staleTime: 5 * 60_000 });

/** A card visitors can click to see how squares, lines and scoring work. Nothing is saved. */
function SampleCard() {
  const { data: templates } = useQuery({ queryKey: ['event-templates'], queryFn: () => api.get<EventTemplateDto[]>('/event-templates'), staleTime: Infinity });
  const [seed, setSeed] = useState(0);
  const [marked, setMarked] = useState<ReadonlyMap<string, number>>(new Map());
  const [selected, setSelected] = useState<EventInfo | null>(null);

  const layout = useMemo(
    () => (templates && templates.length >= MIN_EVENTS ? generateLayout(templates.map((t) => t.id), (n) => Math.floor(Math.random() * n)) : null),
    // A new seed deals a new card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [templates, seed],
  );
  const events = useMemo(
    () => new Map((templates ?? []).map((t) => [t.id, { ...t, failedAt: null, verifiedAt: marked.has(t.id) ? new Date(marked.get(t.id)!).toISOString() : null }])),
    [templates, marked],
  );
  if (!layout) return <div className="aspect-square w-full animate-pulse rounded-md bg-surface" />;
  const score = scoreCard(layout, marked);

  const toggle = (event: EventInfo | null) => {
    setSelected(event);
    if (!event) return;
    setMarked((m) => {
      const next = new Map(m);
      if (!next.delete(event.id)) next.set(event.id, Date.now());
      return next;
    });
  };

  return (
    <div className="space-y-3">
      <div className="p-[9px]">
        <BingoCard layout={layout} events={events} lines={score.lines} onSelect={(e) => toggle(e ?? selected)} selectedId={selected?.id} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[14px] text-muted">
          <span className="tabular font-semibold text-gold">{score.score} pts</span> · {plural(score.bingoCount, 'bingo')} · try it: click squares
        </p>
        <Button size="sm" onClick={() => { setSeed((s) => s + 1); setMarked(new Map()); setSelected(null); }}><Shuffle className="size-3.5" aria-hidden />Reshuffle</Button>
      </div>
      <EventDetail event={selected ? (events.get(selected.id) ?? null) : null} />
      <p className="text-[13px] text-muted">In a real room you cannot mark squares yourself. Only the host confirms events, for everyone at once.</p>
    </div>
  );
}

const STEPS = [
  ['Create a room', 'A host picks the match and builds a pool of 25 to 100 events, from the library or their own.'],
  ['Everyone gets a card', 'Viewers open the link, pick a name and get a random 5 × 5 card. Reshuffle until the match starts.'],
  ['Watch and win', 'The host confirms events live. Cards fill in for everyone, lines score, and the leaderboard moves.'],
];

export function LandingPage() {
  const rooms = useRooms('');
  const tournaments = useTournaments();
  const active = (rooms.data ?? []).filter((r) => r.status === 'LIVE' || r.status === 'LOBBY').slice(0, 5);
  const listed = (tournaments.data ?? []).slice(0, 9);

  return (
    <div className="mx-auto max-w-[1100px] px-4">
      <section className="grid items-center gap-10 py-10 lg:grid-cols-[minmax(0,1fr)_460px] lg:py-16">
        <div>
          <p className="label mb-3 text-gold">Interactive watch parties</p>
          <h1 className="text-[40px] leading-[1.08] sm:text-[54px]">Watching Dota just got more interesting.</h1>
          <p className="mt-4 max-w-xl text-[18px] text-muted">Create a bingo card, watch the match and compete with the entire stream.</p>
          <div className="mt-7 flex flex-wrap gap-3">
            <ButtonLink to="/dashboard/rooms/new" variant="primary" size="lg">Create a bingo room</ButtonLink>
            <ButtonLink to="/rooms" size="lg">Find a live room</ButtonLink>
          </div>
          <p className="mt-6 font-display text-[17px] tracking-wide text-ink/80">Create a room. Make your rules. Watch together. Get BINGO.</p>
        </div>
        <SampleCard />
      </section>

      <section className="border-t border-line py-10" aria-labelledby="how">
        <h2 id="how" className="mb-5 text-2xl">How it works</h2>
        <ol className="grid gap-4 sm:grid-cols-3">
          {STEPS.map(([title, text], i) => (
            <li key={title} className="panel p-4">
              <span className="font-display text-[28px] leading-none text-gold">{i + 1}</span>
              <p className="mt-2 font-semibold">{title}</p>
              <p className="mt-1 text-[14px] text-muted">{text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="border-t border-line py-10" aria-labelledby="active">
        <div className="mb-5 flex items-end justify-between gap-4">
          <h2 id="active" className="text-2xl">Open rooms</h2>
          <Link to="/rooms" className="link text-[14px]">All rooms</Link>
        </div>
        {rooms.isPending ? <Spinner /> : active.length ? (
          <div className="space-y-2">{active.map((r) => <RoomRow key={r.id} room={r} />)}</div>
        ) : (
          <Empty title="No rooms are open right now"><p>Rooms appear here when a host opens a lobby. Pick a tournament below to see who is hosting.</p></Empty>
        )}
      </section>

      {listed.length > 0 && (
        <section className="border-t border-line py-10" aria-labelledby="tournaments">
          <div className="mb-5 flex items-end justify-between gap-4">
            <div>
              <h2 id="tournaments" className="text-2xl">Tournaments</h2>
              <p className="text-[14px] text-muted">Pick one to see every host running a bingo for it.</p>
            </div>
            <Link to="/rooms" className="link text-[14px]">All tournaments</Link>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{listed.map((t) => <TournamentCard key={t.id} t={t} />)}</div>
        </section>
      )}
    </div>
  );
}

export function RoomsPage() {
  useTitle('Rooms');
  const rooms = useRooms('');
  const tournaments = useTournaments();
  const open = (rooms.data ?? []).filter((r) => r.status !== 'FINISHED');
  const finished = (rooms.data ?? []).filter((r) => r.status === 'FINISHED').slice(0, 15);
  const running = (tournaments.data ?? []).filter(isRunning);
  const upcoming = (tournaments.data ?? []).filter((t) => !isRunning(t));

  return (
    <Page>
      <PageHeader title="Find a room" />
      <section className="mb-10" aria-labelledby="open-rooms">
        <h2 id="open-rooms" className="label mb-3">Open now</h2>
        {rooms.isPending ? <Spinner /> : open.length ? <div className="space-y-2">{open.map((r) => <RoomRow key={r.id} room={r} />)}</div>
          : <Empty title="No rooms are open right now"><p>Check a tournament below, or ask your favourite streamer to host one.</p></Empty>}
      </section>
      {[['Ongoing tournaments', running], ['Upcoming tournaments', upcoming]].map(([title, list]) => (list as TournamentDto[]).length > 0 && (
        <section key={title as string} className="mb-10">
          <h2 className="label mb-3">{title as string}</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{(list as TournamentDto[]).map((t) => <TournamentCard key={t.id} t={t} />)}</div>
        </section>
      ))}
      {finished.length > 0 && (
        <section>
          <h2 className="label mb-3">Recent results</h2>
          <div className="space-y-2">{finished.map((r) => <RoomRow key={r.id} room={r} />)}</div>
        </section>
      )}
    </Page>
  );
}

export function TournamentPage() {
  const { slug } = useParams();
  const { data: me } = useMe();
  const { data: config } = useConfig();
  const t = useQuery({ queryKey: ['tournament', slug], queryFn: () => api.get<TournamentDto>(`/tournaments/${slug}`), retry: false });
  const rooms = useRooms(`?tournament=${encodeURIComponent(slug ?? '')}`, !!slug);
  useTitle(t.data?.name);

  if (t.isPending) return <Spinner />;
  if (t.isError) return <Page narrow><Empty title="Tournament not found"><ButtonLink to="/rooms" className="mt-3">All tournaments</ButtonLink></Empty></Page>;
  const tour = t.data;
  const setup = (matchKey?: string) => `/dashboard/rooms/new?tournament=${tour.slug}${matchKey ? `&match=${matchKey}` : ''}`;
  const list = rooms.data ?? [];

  return (
    <Page>
      <PageHeader title={tour.name} kicker={tour.tier ?? 'Tournament'}>
        {me && <ButtonLink variant="primary" to={setup()}>Host a bingo for this</ButtonLink>}
      </PageHeader>
      <div className="mb-8 flex flex-wrap gap-x-6 gap-y-1 text-[14px] text-muted">
        <span className="flex items-center gap-1.5"><CalendarDays className="size-4" aria-hidden />{dateRange(tour.startDate, tour.endDate)}</span>
        {tour.location && <span className="flex items-center gap-1.5"><MapPin className="size-4" aria-hidden />{tour.location}</span>}
        {tour.prizePool && <span className="flex items-center gap-1.5"><Trophy className="size-4" aria-hidden />{tour.prizePool}</span>}
        {tour.streamUrl && <a className="link flex items-center gap-1.5" href={tour.streamUrl} target="_blank" rel="noreferrer"><ExternalLink className="size-4" aria-hidden />Official stream</a>}
        <a className="link" href={tour.sourceUrl} target="_blank" rel="noreferrer">Liquipedia page</a>
      </div>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section aria-labelledby="hosts">
          <h2 id="hosts" className="label mb-3">Bingo rooms for this tournament</h2>
          {rooms.isPending ? <Spinner /> : list.length ? <div className="space-y-2">{list.map((r) => <RoomRow key={r.id} room={r} />)}</div> : (
            <Empty title="Nobody is hosting this one yet">
              <p>{me ? 'Be the first: pick a match on the right and the room is set up for you.' : 'When a host opens a room for this tournament it shows up here.'}</p>
            </Empty>
          )}
          {!me && (
            <p className="mt-4 text-[14px] text-muted">
              Want to host? Hosting is by invitation.{' '}
              {config?.hostContactEmail ? <>Write to <a className="link" href={`mailto:${config.hostContactEmail}`}>{config.hostContactEmail}</a>.</> : <Link className="link" to="/register">How to become a host</Link>}
            </p>
          )}
        </section>

        <aside className="space-y-6">
          <section aria-labelledby="matches">
            <h2 id="matches" className="label mb-3">Upcoming matches</h2>
            {tour.matches.length ? (
              <ul className="space-y-2">
                {tour.matches.slice(0, 12).map((m) => (
                  <li key={m.key} className="panel px-3 py-2.5">
                    <p className="font-semibold">{m.teamA} <span className="font-normal text-muted">vs</span> {m.teamB}</p>
                    <p className="text-[13px] text-muted">{dateTime(m.startsAt)}{m.stage && ` · ${m.stage}`}{m.bestOf && ` · Bo${m.bestOf}`}</p>
                    {me && <Link className="link mt-1 inline-block text-[13px]" to={setup(m.key)}>Set up a room for this match</Link>}
                  </li>
                ))}
              </ul>
            ) : <p className="text-[14px] text-muted">No scheduled matches are listed right now.</p>}
          </section>
          {tour.teams.length > 0 && (
            <section aria-labelledby="teams">
              <h2 id="teams" className="label mb-3">{plural(tour.teams.length, 'team')}</h2>
              <ul className="flex flex-wrap gap-1.5">
                {tour.teams.map((team) => <li key={team} className="rounded-sm border border-line bg-surface px-2 py-0.5 text-[13px]">{team}</li>)}
              </ul>
            </section>
          )}
        </aside>
      </div>
    </Page>
  );
}

export function HostPage() {
  const { username } = useParams();
  const rooms = useRooms(`?host=${encodeURIComponent(username ?? '')}`, !!username);
  useTitle(username);
  return (
    <Page>
      <PageHeader title={username ?? ''} kicker="Host" />
      {rooms.isPending ? <Spinner /> : rooms.data?.length ? <div className="space-y-2">{rooms.data.map((r) => <RoomRow key={r.id} room={r} />)}</div>
        : <Empty title="No public rooms"><p>This host has no open or finished rooms.</p></Empty>}
    </Page>
  );
}

export function CardPage() {
  const { publicId } = useParams();
  const q = useQuery({
    queryKey: ['card', publicId],
    queryFn: () => api.get<PublicCardDto>(`/cards/${publicId}`),
    retry: false,
    refetchInterval: (query) => (query.state.data?.room.status === 'LIVE' ? 15_000 : false),
  });
  const [selected, setSelected] = useState<EventInfo | null>(null);
  const events = useMemo(() => new Map((q.data?.events ?? []).map((e) => [e.id, e])), [q.data]);
  useTitle(q.data ? `${q.data.displayName}'s card` : undefined);

  if (q.isPending) return <Spinner />;
  if (q.isError) {
    return (
      <Page narrow>
        <Empty title={(q.error as RequestError).status === 404 ? 'No such card' : 'The card could not be loaded'}>
          <p>Cards become public once the match starts.</p>
          <ButtonLink to="/" className="mt-3">Home</ButtonLink>
        </Empty>
      </Page>
    );
  }
  const { card, room, displayName } = q.data;
  const final = room.status === 'FINISHED';
  const confirmed = q.data.events.filter((e) => e.verifiedAt).length;
  const row = (label: string, value: string | number) => (
    <div className="flex items-baseline justify-between gap-4 border-b border-line/60 py-2">
      <dt className="text-muted">{label}</dt><dd className="tabular font-semibold">{value}</dd>
    </div>
  );

  return (
    <Page>
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,520px)_minmax(0,1fr)] lg:items-start">
        <div className="space-y-3">
          <div className="p-[9px]"><BingoCard layout={card.layout} events={events} lines={card.lines} onSelect={setSelected} selectedId={selected?.id} /></div>
          <EventDetail event={selected} />
        </div>
        <div>
          <div className="mb-2 flex flex-wrap items-center gap-2.5">
            <StatusBadge status={room.status} />
            {final
              ? <span className="flex items-center gap-1.5 font-condensed text-[13px] font-semibold tracking-[0.12em] text-[#9fd0b3] uppercase"><ShieldCheck className="size-4" aria-hidden />Host-verified result</span>
              : <span className="label">Still in play: this is not final</span>}
          </div>
          <h1 className="text-[30px] leading-tight">{displayName}'s card</h1>
          <p className="mt-1 text-muted">
            {matchTitle(room)}{room.matchNumber > 1 && ` · Game ${room.matchNumber}`}{room.tournamentName && ` · ${room.tournamentName}`}
          </p>
          <p className="text-[14px] text-muted">
            Room <Link className="link" to={`/room/${room.slug}`}>{room.name}</Link>, hosted by <Link className="link" to={`/host/${room.hostUsername}`}>{room.hostUsername}</Link>
            {room.finishedAt && `, finished ${dateTime(room.finishedAt)}`}
          </p>
          <dl className="mt-5 max-w-sm">
            {row('Total score', card.score)}
            {row('Bingo lines', card.bingoCount)}
            {row(final ? 'Final rank' : 'Current rank', `#${card.rank} of ${card.totalPlayers}`)}
            {row('Events on this card confirmed', `${card.eventCount} of ${eventTotal(card.layout)}`)}
            {row('Events confirmed in the match', `${confirmed} of ${q.data.events.length}`)}
            {card.corners && row('Four corners bonus', '+50')}
            {card.fullCard && row('Full card bonus', '+500')}
          </dl>
          {final && (
            <div className="mt-6"><ShareBar card={card} room={room} events={q.data.events} displayName={displayName} /></div>
          )}
          <p className="mt-6 text-[13px] text-muted">
            Scores are calculated on the server from the events the host confirmed. Players cannot mark their own squares.
          </p>
        </div>
      </div>
    </Page>
  );
}
