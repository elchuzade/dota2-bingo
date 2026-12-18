import { eventTotal, joinSchema, type CardDto, type MyCardDto, type RoomDetailDto } from '@dota-bingo/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Shuffle, Users, WifiOff } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { BingoCard, EventDetail, type EventInfo } from '../components/BingoCard';
import { Chat } from '../components/Chat';
import { Page } from '../components/Layout';
import { EventFeed, Leaderboard } from '../components/Panels';
import { ShareBar } from '../components/Share';
import { Button, ButtonLink, CopyButton, cx, Empty, ErrorNote, Spinner, StatusBadge } from '../components/ui';
import { api, errorMessage, RequestError } from '../lib/api';
import { dateTime, matchTitle, plural, roomUrl } from '../lib/format';
import { useTitle } from '../lib/hooks';
import { refreshSocketSession } from '../lib/socket';
import { useRoom } from '../lib/useRoom';

function JoinForm({ detail }: { detail: RoomDetailDto }) {
  const { room } = detail;
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const join = useMutation({
    mutationFn: (displayName: string) => api.post<MyCardDto>(`/rooms/${room.id}/join`, { displayName }),
    onSuccess: (mine) => {
      qc.setQueryData(['my-card', room.id], mine);
      // The socket must reconnect to pick up the new guest session.
      refreshSocketSession();
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = joinSchema.safeParse({ displayName: name });
    if (!parsed.success) return setError('Pick a name with 2 to 24 characters.');
    setError(null);
    join.mutate(parsed.data.displayName);
  };
  const live = room.status === 'LIVE';
  return (
    <form onSubmit={submit} className="panel mx-auto max-w-md space-y-4 p-6">
      <div>
        <h2 className="text-2xl">{live ? 'The match is under way' : 'Get your card'}</h2>
        <p className="mt-1 text-muted">
          {live
            ? 'Cards are locked for this match. Join as a spectator to chat and follow the leaderboard.'
            : 'Pick a name and you get a random card of 25 events. No account needed.'}
        </p>
      </div>
      <div>
        <label htmlFor="display-name" className="label mb-1.5 block">Display name</label>
        <input id="display-name" className="input" value={name} maxLength={24} autoComplete="nickname" autoFocus onChange={(e) => setName(e.target.value)} placeholder="InvokerMain" />
      </div>
      <ErrorNote>{error}</ErrorNote>
      <Button type="submit" variant="primary" size="lg" busy={join.isPending} className="w-full">{live ? 'Join as spectator' : 'Join and deal my card'}</Button>
    </form>
  );
}

function Stat({ label, value, accent }: { label: string; value: string | number; accent?: boolean }) {
  return (
    <div className="min-w-0 flex-1 px-2 py-2 text-center">
      <div data-testid={`stat-${label.toLowerCase().replace(/\s+/g, '-')}`} className={cx('tabular font-display text-[22px] leading-none', accent && 'text-gold')}>{value}</div>
      <div className="label mt-1 truncate text-[11px]">{label}</div>
    </div>
  );
}

function Stats({ card, status }: { card: CardDto; status: string }) {
  const started = status !== 'LOBBY';
  const away = card.bingoCount === 12 ? 'Full card' : card.distance === 1 ? '1 square' : `${card.distance} squares`;
  return (
    <div className="panel flex divide-x divide-line/70">
      <Stat label="Score" value={card.score} accent />
      <Stat label="Events" value={`${card.eventCount}/${eventTotal(card.layout)}`} />
      <Stat label="Bingos" value={card.bingoCount} accent={card.bingoCount > 0} />
      <Stat label={status === 'FINISHED' ? 'Final rank' : 'Rank'} value={started ? `#${card.rank}` : '—'} />
      {status !== 'FINISHED' && <Stat label="Next bingo" value={started ? away : '—'} />}
    </div>
  );
}

type Tab = 'chat' | 'board' | 'feed';

export function RoomPage() {
  const { slug } = useParams();
  const qc = useQueryClient();
  const { detail, mine, board, messages, connected, fresh, celebration } = useRoom(slug);
  const [selected, setSelected] = useState<EventInfo | null>(null);
  const [tab, setTab] = useState<Tab>('chat');
  const [shuffleError, setShuffleError] = useState<string | null>(null);
  useTitle(detail.data?.room.name);

  const roomId = detail.data?.room.id;
  const reshuffle = useMutation({
    mutationFn: () => api.post<MyCardDto>(`/rooms/${roomId}/my-card/reshuffle`),
    onSuccess: (data) => {
      qc.setQueryData(['my-card', roomId], data);
      setSelected(null);
      setShuffleError(null);
    },
    onError: (e) => {
      setShuffleError(errorMessage(e));
      void qc.invalidateQueries({ queryKey: ['room', slug] });
    },
  });

  const events = detail.data?.events;
  const eventMap = useMemo(() => new Map((events ?? []).map((e) => [e.id, e])), [events]);

  if (detail.isPending) return <Spinner label="Opening the room" />;
  if (detail.isError) {
    const missing = (detail.error as RequestError).status === 404;
    return (
      <Page narrow>
        <Empty title={missing ? 'This room does not exist' : 'The room could not be loaded'}>
          <p>{missing ? 'The link may be wrong, or the host has not opened the room yet.' : errorMessage(detail.error)}</p>
          <ButtonLink to="/rooms" className="mt-4">Find a live room</ButtonLink>
        </Empty>
      </Page>
    );
  }

  const { room, isHost, onlineCount } = detail.data;
  const removed = mine.isError && (mine.error as RequestError).status === 403;
  const participant = mine.data?.participant ?? null;
  const card = mine.data?.card ?? null;
  const selectedLive = selected ? (eventMap.get(selected.id) ?? null) : null;

  const chatBlocked = room.status === 'FINISHED' ? 'Chat closed when the match ended.'
    : isHost ? null
    : removed ? 'You were removed from this room.'
    : !participant ? 'Join the room to chat.'
    : !room.chatEnabled ? 'The host has turned chat off.'
    : participant.isMuted ? 'The host has muted you.'
    : null;

  const tabButton = (id: Tab, label: string) => (
    <button type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
      className={cx('flex-1 border-b-2 px-2 py-2.5 font-condensed text-[14px] font-semibold tracking-[0.1em] uppercase', tab === id ? 'border-gold text-ink' : 'border-transparent text-muted')}>
      {label}
    </button>
  );

  return (
    <div className="mx-auto max-w-[1400px] px-3 py-4 sm:px-4">
      {!connected && (
        <p role="status" className="mb-3 flex items-center gap-2 rounded border border-gold/40 bg-gold/10 px-3 py-2 text-[14px] text-[#e6cf9c]">
          <WifiOff className="size-4" aria-hidden />Connection lost. Reconnecting; your card will catch up by itself.
        </p>
      )}

      <header className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-line pb-3">
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <StatusBadge status={room.status} />
            {room.tournamentName && (room.tournamentSlug
              ? <Link to={`/tournament/${room.tournamentSlug}`} className="label hover:text-ink">{room.tournamentName}</Link>
              : <span className="label">{room.tournamentName}</span>)}
          </div>
          <h1 className="mt-1 truncate text-[24px] leading-tight sm:text-[28px]">{matchTitle(room)}</h1>
          <p className="truncate text-[13px] text-muted">
            {room.name}{room.matchNumber > 1 && ` · Game ${room.matchNumber}`} · hosted by{' '}
            <Link to={`/host/${room.hostUsername}`} className="text-ink hover:text-gold">{room.hostUsername}</Link>
            {room.status === 'LOBBY' && room.scheduledStartAt && ` · starts ${dateTime(room.scheduledStartAt)}`}
          </p>
        </div>
        <p className="flex items-center gap-1.5 text-[13px] text-muted" title="Players in the room, and people watching right now">
          <Users className="size-4" aria-hidden />
          <span><span className="text-ink">{room.playerCount}</span> {room.playerCount === 1 ? 'player' : 'players'} · <span className="text-ink">{onlineCount}</span> online</span>
        </p>
        <div className="flex flex-wrap gap-2">
          {room.streamUrl && (
            <a href={room.streamUrl} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded border border-line bg-raised px-2.5 text-[13px] hover:border-muted">
              <ExternalLink className="size-3.5" aria-hidden />Watch stream
            </a>
          )}
          <CopyButton size="sm" text={roomUrl(room.slug)} label="Copy invite link" />
          {isHost && <ButtonLink size="sm" variant="primary" to={`/dashboard/rooms/${room.id}`}>Host studio</ButtonLink>}
        </div>
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_minmax(0,1fr)_320px] lg:items-start">
        <section className="order-1 min-w-0 lg:order-2" aria-label="Your bingo card">
          <div className="mx-auto max-w-[600px] space-y-3">
            {removed ? (
              <Empty title="You were removed from this room"><p>The host removed you. You can still watch the leaderboard.</p></Empty>
            ) : mine.isPending ? (
              <Spinner label="Fetching your card" />
            ) : card ? (
              <>
                <div className="relative px-[9px] pt-[9px] pb-[9px]">
                  <BingoCard layout={card.layout} events={eventMap} lines={card.lines} fresh={fresh} freshLines={celebration?.lines}
                    onSelect={setSelected} selectedId={selected?.id} />
                  {celebration && (
                    <div key={celebration.id} role="status" className="pointer-events-none absolute inset-x-0 top-1/2 flex -translate-y-1/2 animate-banner justify-center">
                      <span className="rounded border border-gold bg-bg/95 px-8 py-3 font-display text-[40px] tracking-[0.2em] text-gold shadow-2xl">BINGO</span>
                    </div>
                  )}
                </div>
                <Stats card={card} status={room.status} />
                <EventDetail event={selectedLive} />
                {room.status === 'LOBBY' && (
                  <div className="flex flex-wrap items-center gap-3">
                    <Button onClick={() => reshuffle.mutate()} busy={reshuffle.isPending}><Shuffle className="size-4" aria-hidden />Reshuffle</Button>
                    <p className="text-[13px] text-muted">Reshuffle as often as you like. Cards lock when the host starts the match.</p>
                  </div>
                )}
                <ErrorNote>{shuffleError}</ErrorNote>
                {room.status === 'LIVE' && <p className="text-center text-[13px] text-muted">Your card is locked. Squares fill in when the host confirms an event.</p>}
                {room.status === 'FINISHED' && participant && (
                  <div className="panel space-y-3 p-4">
                    <div>
                      <h2 className="text-xl">Final result</h2>
                      <p className="text-muted">
                        You finished <span className="text-ink">#{card.rank}</span> of {plural(card.totalPlayers, 'player')} with {plural(card.bingoCount, 'bingo')} and {card.score} points.
                        {' '}<Link className="link" to={`/card/${card.publicId}`}>Public result page</Link>
                      </p>
                    </div>
                    <ShareBar card={card} room={room} events={detail.data.events} displayName={participant.displayName} />
                  </div>
                )}
              </>
            ) : participant && room.status === 'LOBBY' ? (
              <Empty title="Your card was reset">
                <p>The host changed the events, so everyone gets a fresh card.</p>
                <Button variant="primary" className="mt-4" busy={reshuffle.isPending} onClick={() => reshuffle.mutate()}>Deal me a new card</Button>
                <div className="mt-3"><ErrorNote>{shuffleError}</ErrorNote></div>
              </Empty>
            ) : participant ? (
              <Empty title={room.status === 'FINISHED' ? 'The match is over' : 'You are spectating'}>
                <p>{room.status === 'FINISHED' ? 'You joined after the cards were locked.' : 'You joined after the cards were locked. Chat and follow the leaderboard; join earlier next time for a card.'}</p>
              </Empty>
            ) : room.status === 'FINISHED' ? (
              <Empty title="This match is over"><p>{plural(board.data?.bingoPlayers ?? 0, 'player')} achieved bingo. The final standings are in the leaderboard.</p></Empty>
            ) : isHost ? (
              <Empty title="This is your room">
                <p>Run the match from the host studio. To play along yourself, join with a display name like everyone else.</p>
                <div className="mt-4"><JoinForm detail={detail.data} /></div>
              </Empty>
            ) : (
              <JoinForm detail={detail.data} />
            )}
          </div>
        </section>

        <div role="tablist" aria-label="Room panels" className="order-2 flex border-b border-line lg:hidden">
          {tabButton('chat', 'Chat')}
          {tabButton('board', 'Leaderboard')}
          {tabButton('feed', 'Events')}
        </div>

        <aside className={cx('order-3 space-y-4 lg:order-1 lg:block', tab === 'chat' && 'hidden')}>
          <section className={cx('panel lg:block', tab !== 'feed' && 'hidden')}>
            <h2 className="label border-b border-line px-3 py-2">Confirmed events</h2>
            <div className="max-h-[320px] overflow-y-auto"><EventFeed events={detail.data.events} /></div>
          </section>
          <section className={cx('panel lg:block', tab !== 'board' && 'hidden')}>
            <h2 className="label flex justify-between border-b border-line px-3 py-2">
              <span>Leaderboard</span>
              {!!board.data?.totalPlayers && <span className="tracking-normal normal-case">{plural(board.data.totalPlayers, 'card')}</span>}
            </h2>
            <Leaderboard board={board.data} meId={participant?.id} />
            {card && room.status !== 'LOBBY' && card.rank > 10 && (
              <p className="border-t border-line bg-gold/10 px-3 py-1.5 text-[13px]">You are <span className="font-semibold text-gold">#{card.rank}</span> with {card.score} points.</p>
            )}
          </section>
        </aside>

        <aside className={cx('panel order-4 flex h-[420px] flex-col lg:sticky lg:top-4 lg:order-3 lg:flex lg:h-[calc(100dvh-11rem)] lg:max-h-[720px]', tab !== 'chat' && 'hidden')}>
          <h2 className="label border-b border-line px-3 py-2">Chat</h2>
          <Chat room={room} messages={messages.data ?? []} blocked={chatBlocked} isHost={isHost} className="flex-1" />
        </aside>
      </div>
    </div>
  );
}
