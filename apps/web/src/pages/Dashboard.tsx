import { createRoomSchema, type RoomDto, type TournamentDto, type TournamentMatchDto } from '@dota-bingo/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CopyPlus, Plus, Search } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Page } from '../components/Layout';
import { Button, ButtonLink, cx, Empty, ErrorNote, Field, PageHeader, Spinner, StatusBadge } from '../components/ui';
import { api, errorMessage, fieldErrors } from '../lib/api';
import { dateTime, fromLocalInput, matchTitle, plural, toLocalInput } from '../lib/format';
import { useConfig, useMe, useTitle } from '../lib/hooks';

export function DashboardPage() {
  useTitle('Host studio');
  const { data: me } = useMe();
  const navigate = useNavigate();
  const rooms = useQuery({ queryKey: ['rooms', 'mine'], queryFn: () => api.get<RoomDto[]>('/rooms?mine=1') });
  const duplicate = useMutation({
    mutationFn: (id: string) => api.post<RoomDto>(`/rooms/${id}/duplicate`),
    onSuccess: (room) => navigate(`/dashboard/rooms/${room.id}`),
  });

  return (
    <Page>
      <PageHeader title="Host studio" kicker={me?.username}>
        <ButtonLink to="/dashboard/rooms/new" variant="primary"><Plus className="size-4" aria-hidden />New room</ButtonLink>
      </PageHeader>
      <ErrorNote>{duplicate.isError && errorMessage(duplicate.error)}</ErrorNote>
      {rooms.isPending ? <Spinner /> : !rooms.data?.length ? (
        <Empty title="No rooms yet">
          <p>Create a room, pick your events and share the link with your viewers.</p>
          <ButtonLink to="/dashboard/rooms/new" variant="primary" className="mt-4">Create your first room</ButtonLink>
        </Empty>
      ) : (
        <ul className="space-y-2">
          {rooms.data.map((room) => (
            <li key={room.id} className="panel flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1 basis-56">
                <Link to={`/dashboard/rooms/${room.id}`} className="block truncate font-semibold hover:text-gold">{room.name}</Link>
                <p className="truncate text-[13px] text-muted">
                  {matchTitle(room)}{room.matchNumber > 1 && ` · Game ${room.matchNumber}`} · {plural(room.eventCount, 'event')} · {plural(room.playerCount, 'player')} · created {dateTime(room.createdAt)}
                </p>
              </div>
              <StatusBadge status={room.status} />
              <Button size="sm" variant="ghost" busy={duplicate.isPending && duplicate.variables === room.id} onClick={() => duplicate.mutate(room.id)} title="New draft with the same settings and events">
                <CopyPlus className="size-4" aria-hidden />Duplicate
              </Button>
              <ButtonLink size="sm" to={`/dashboard/rooms/${room.id}`}>{room.status === 'DRAFT' ? 'Set up' : room.status === 'FINISHED' ? 'Results' : 'Open'}</ButtonLink>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

export interface RoomFormValues {
  name: string;
  tournamentName: string;
  teamA: string;
  teamB: string;
  matchNumber: number;
  scheduledStartAt: string;
  streamUrl: string;
  chatEnabled: boolean;
}

export const emptyRoomForm: RoomFormValues = { name: '', tournamentName: '', teamA: '', teamB: '', matchNumber: 1, scheduledStartAt: '', streamUrl: '', chatEnabled: true };

export const toPayload = (v: RoomFormValues) => ({
  name: v.name,
  tournamentName: v.tournamentName || null,
  teamA: v.teamA,
  teamB: v.teamB,
  matchNumber: v.matchNumber,
  scheduledStartAt: fromLocalInput(v.scheduledStartAt),
  streamUrl: v.streamUrl || null,
  chatEnabled: v.chatEnabled,
});

/** The match detail fields, shared by "new room" and "edit details". */
export function RoomFields({ value, onChange, errors, teams }: { value: RoomFormValues; onChange: (v: RoomFormValues) => void; errors: Record<string, string>; teams?: string[] }) {
  const set = <K extends keyof RoomFormValues>(key: K, v: RoomFormValues[K]) => onChange({ ...value, [key]: v });
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field className="sm:col-span-2" label="Room name" required maxLength={80} value={value.name} error={errors.name} placeholder="Friday Night Dota"
        hint="Shown at the top of the room and used in its link." onChange={(e) => set('name', e.target.value)} />
      <Field className="sm:col-span-2" label="Tournament name" maxLength={120} value={value.tournamentName} error={errors.tournamentName} onChange={(e) => set('tournamentName', e.target.value)} />
      <Field label="Team A" required maxLength={60} list="team-options" value={value.teamA} error={errors.teamA} onChange={(e) => set('teamA', e.target.value)} />
      <Field label="Team B" required maxLength={60} list="team-options" value={value.teamB} error={errors.teamB} onChange={(e) => set('teamB', e.target.value)} />
      <datalist id="team-options">{teams?.map((t) => <option key={t} value={t} />)}</datalist>
      <Field label="Match number" required type="number" min={1} max={99} value={value.matchNumber} error={errors.matchNumber} hint="Game 1, 2, 3 of the series."
        onChange={(e) => set('matchNumber', Number(e.target.value))} />
      <Field label="Scheduled start" type="datetime-local" value={value.scheduledStartAt} error={errors.scheduledStartAt} hint="In your local time." onChange={(e) => set('scheduledStartAt', e.target.value)} />
      <Field className="sm:col-span-2" label="Stream link" type="url" maxLength={300} value={value.streamUrl} error={errors.streamUrl} placeholder="https://www.twitch.tv/yourchannel"
        hint="Twitch, YouTube or Kick. Players get a Watch stream button." onChange={(e) => set('streamUrl', e.target.value)} />
      <label className="flex items-center gap-2.5 sm:col-span-2">
        <input type="checkbox" className="size-4 accent-[#c6a15b]" checked={value.chatEnabled} onChange={(e) => set('chatEnabled', e.target.checked)} />
        <span>Enable chat <span className="text-muted">(you can switch it off at any time)</span></span>
      </label>
    </div>
  );
}

function fromTournament(t: TournamentDto, match: TournamentMatchDto | undefined, host: string): RoomFormValues {
  const known = (team: string | undefined) => (team && team !== 'TBD' ? team : '');
  return {
    ...emptyRoomForm,
    name: match && known(match.teamA) && known(match.teamB) ? `${match.teamA} vs ${match.teamB} with ${host}` : `${t.name} with ${host}`,
    tournamentName: t.name,
    teamA: known(match?.teamA),
    teamB: known(match?.teamB),
    scheduledStartAt: match ? toLocalInput(match.startsAt) : '',
    streamUrl: t.streamUrl ?? '',
  };
}

function NewRoomForm({ tournament, matchKey }: { tournament: TournamentDto | null; matchKey: string | null }) {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [picked, setPicked] = useState<string | null>(matchKey);
  const match = tournament?.matches.find((m) => m.key === picked);
  const [value, setValue] = useState<RoomFormValues>(() => (tournament ? fromTournament(tournament, match, me?.username ?? 'me') : emptyRoomForm));
  const [clientErrors, setClientErrors] = useState<Record<string, string>>({});

  const create = useMutation({
    mutationFn: () => api.post<RoomDto>('/rooms', { ...toPayload(value), tournamentId: tournament?.id ?? null }),
    onSuccess: (room) => {
      void qc.invalidateQueries({ queryKey: ['rooms'] });
      void navigate(`/dashboard/rooms/${room.id}`);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = createRoomSchema.safeParse({ ...toPayload(value), tournamentId: tournament?.id ?? null });
    if (!parsed.success) {
      setClientErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setClientErrors({});
    create.mutate();
  };
  const pick = (m: TournamentMatchDto) => {
    setPicked(m.key);
    setValue((v) => ({ ...fromTournament(tournament!, m, me?.username ?? 'me'), matchNumber: v.matchNumber, chatEnabled: v.chatEnabled }));
  };

  return (
    <form onSubmit={submit} className="space-y-6">
      {tournament && tournament.matches.length > 0 && (
        <fieldset>
          <legend className="label mb-2">Pick a match to fill in the teams and start time</legend>
          <div className="flex flex-wrap gap-2">
            {tournament.matches.slice(0, 16).map((m) => (
              <button type="button" key={m.key} onClick={() => pick(m)} aria-pressed={picked === m.key}
                className={cx('rounded border px-3 py-1.5 text-left text-[13px] transition-colors', picked === m.key ? 'border-gold bg-gold/10' : 'border-line bg-surface hover:border-muted')}>
                <span className="block font-semibold">{m.teamA} vs {m.teamB}</span>
                <span className="text-muted">{dateTime(m.startsAt)}{m.bestOf && ` · Bo${m.bestOf}`}</span>
              </button>
            ))}
          </div>
        </fieldset>
      )}
      <RoomFields value={value} onChange={setValue} errors={{ ...fieldErrors(create.error), ...clientErrors }} teams={tournament?.teams} />
      <ErrorNote>{create.isError && !Object.keys(fieldErrors(create.error)).length && errorMessage(create.error)}</ErrorNote>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" size="lg" busy={create.isPending}>Create room and choose events</Button>
        <p className="text-[13px] text-muted">The room stays a private draft until you open the lobby.</p>
      </div>
    </form>
  );
}

export function NewRoomPage() {
  useTitle('New room');
  const [params, setParams] = useSearchParams();
  const { data: config } = useConfig();
  const slug = params.get('tournament');
  const tournament = useQuery({ queryKey: ['tournament', slug], queryFn: () => api.get<TournamentDto>(`/tournaments/${slug}`), enabled: !!slug, retry: false });
  const [url, setUrl] = useState('');
  const qc = useQueryClient();
  const lookup = useMutation({
    mutationFn: () => api.post<TournamentDto>('/tournaments/import', { url }),
    onSuccess: (t) => {
      qc.setQueryData(['tournament', t.slug], t);
      setParams({ tournament: t.slug }, { replace: true });
      setUrl('');
    },
  });

  return (
    <Page narrow>
      <PageHeader title="New bingo room" kicker="Host studio" />
      <section className="panel mb-6 p-4">
        <form onSubmit={(e) => { e.preventDefault(); lookup.mutate(); }} className="flex flex-wrap items-end gap-2">
          <Field className="min-w-56 flex-1" label="Fill in from a Liquipedia tournament link" type="text" inputMode="url" value={url} placeholder="https://liquipedia.net/dota2/…"
            onChange={(e) => setUrl(e.target.value)} />
          <Button type="submit" busy={lookup.isPending} disabled={!url.trim()}><Search className="size-4" aria-hidden />Look up</Button>
        </form>
        <div className="mt-2 text-[13px] text-muted">
          {lookup.isError ? <ErrorNote>{errorMessage(lookup.error)}</ErrorNote>
            : tournament.data ? <p>Using <Link className="link" to={`/tournament/${tournament.data.slug}`}>{tournament.data.name}</Link>. Everything below stays editable. <button type="button" className="link" onClick={() => setParams({}, { replace: true })}>Clear</button></p>
            : <p>Paste a tournament page link to fill in the name, teams, schedule and stream. {config && !config.tournamentSync && 'Lookups of new tournaments are not configured on this server yet; you can fill the form in by hand.'}</p>}
        </div>
      </section>
      {slug && tournament.isPending ? <Spinner label="Loading the tournament" /> : (
        // The key resets the form when a different tournament is chosen.
        <NewRoomForm key={tournament.data?.id ?? 'manual'} tournament={tournament.data ?? null} matchKey={params.get('match')} />
      )}
    </Page>
  );
}
