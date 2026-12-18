import {
  CATEGORIES, CATEGORY_LABELS, generateLayout, MAX_EVENTS, MIN_EVENTS, PHASE_LABELS, PHASES, RARITIES,
  type AuditEntryDto, type Category, type Phase, type EventTemplateDto, type ParticipantRowDto, type Rarity, type RoomDetailDto, type RoomDto, type RoomEventDto,
} from '@dota-bingo/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Check, Eye, Pencil, Plus, Search, Trash2, Undo2, UserX, Volume2, VolumeX, Wand2 } from 'lucide-react';
import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { BingoCard, CategoryBadge, PhaseBadge } from '../components/BingoCard';
import { Chat } from '../components/Chat';
import { Page } from '../components/Layout';
import { Leaderboard } from '../components/Panels';
import { Button, ButtonLink, CopyButton, cx, Dialog, Empty, ErrorNote, Field, Spinner, StatusBadge } from '../components/ui';
import { api, errorMessage, fieldErrors, RequestError } from '../lib/api';
import { clockTime, dateTime, matchTitle, plural, roomUrl, toLocalInput } from '../lib/format';
import { useTitle } from '../lib/hooks';
import { useRoom } from '../lib/useRoom';
import { RoomFields, toPayload, type RoomFormValues } from './Dashboard';

type Live = ReturnType<typeof useRoom>;

/** Loads a room for its host and hands it to the right screen for its state. */
function useStudio() {
  const { id } = useParams();
  const live = useRoom(id);
  useTitle(live.detail.data?.room.name);
  return { id: id!, live };
}

function StudioGate({ live, children }: { live: Live; children: (detail: RoomDetailDto) => ReactNode }) {
  if (live.detail.isPending) return <Spinner />;
  if (live.detail.isError || !live.detail.data.isHost) {
    const status = (live.detail.error as RequestError | null)?.status;
    return (
      <Page narrow>
        <Empty title={live.detail.isError && status !== 404 ? 'The room could not be loaded' : 'This is not one of your rooms'}>
          <ButtonLink to="/dashboard" className="mt-3">Back to the host studio</ButtonLink>
        </Empty>
      </Page>
    );
  }
  return children(live.detail.data);
}

const useRoomAction = (room: RoomDto, path: string, onSuccess?: () => void) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<RoomDto>(`/rooms/${room.id}/${path}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['room', room.id] });
      void qc.invalidateQueries({ queryKey: ['rooms'] });
      onSuccess?.();
    },
  });
};

function StudioHeader({ room, children }: { room: RoomDto; children?: ReactNode }) {
  return (
    <header className="mb-5 flex flex-wrap items-center gap-x-5 gap-y-3 border-b border-line pb-4">
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex items-center gap-2.5">
          <Link to="/dashboard" className="label hover:text-ink">Host studio</Link>
          <StatusBadge status={room.status} />
        </div>
        <h1 className="mt-1 truncate text-[26px] leading-tight">{room.name}</h1>
        <p className="truncate text-[13px] text-muted">{matchTitle(room)}{room.matchNumber > 1 && ` · Game ${room.matchNumber}`}{room.tournamentName && ` · ${room.tournamentName}`}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </header>
  );
}

// ---------------------------------------------------------------- draft

function EditDetails({ room, open, onClose }: { room: RoomDto; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const initial: RoomFormValues = {
    name: room.name, tournamentName: room.tournamentName ?? '', teamA: room.teamA, teamB: room.teamB, matchNumber: room.matchNumber,
    scheduledStartAt: toLocalInput(room.scheduledStartAt), streamUrl: room.streamUrl ?? '', chatEnabled: room.chatEnabled,
  };
  const [value, setValue] = useState(initial);
  const save = useMutation({
    mutationFn: () => api.patch<RoomDto>(`/rooms/${room.id}`, toPayload(value)),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['room', room.id] }); onClose(); },
  });
  return (
    <Dialog open={open} onClose={onClose} title="Match details">
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <RoomFields value={value} onChange={setValue} errors={fieldErrors(save.error)} />
        <ErrorNote>{save.isError && !Object.keys(fieldErrors(save.error)).length && errorMessage(save.error)}</ErrorNote>
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" busy={save.isPending}>Save</Button></div>
      </form>
    </Dialog>
  );
}

interface EventDraft { title: string; description: string; category: Category; phase: Phase | null; rarity: Rarity }
const blankEvent: EventDraft = { title: '', description: '', category: 'combat', phase: null, rarity: 'common' };

function EventForm({ initial, submitLabel, busy, error, onSubmit, onCancel }: {
  initial: EventDraft; submitLabel: string; busy: boolean; error: unknown; onSubmit: (v: EventDraft) => void; onCancel?: () => void;
}) {
  const [v, setV] = useState(initial);
  const errors = fieldErrors(error);
  const submit = (e: FormEvent) => { e.preventDefault(); onSubmit(v); };
  const select = (label: string, key: 'category' | 'rarity', options: readonly string[], text: (o: string) => string) => (
    <label className="block flex-1">
      <span className="label mb-1.5 block">{label}</span>
      <select className="input" value={v[key]} onChange={(e) => setV({ ...v, [key]: e.target.value } as EventDraft)}>
        {options.map((o) => <option key={o} value={o}>{text(o)}</option>)}
      </select>
    </label>
  );
  return (
    <form onSubmit={submit} className="space-y-3">
      <Field label="Title on the card" required maxLength={60} value={v.title} error={errors['custom.title'] ?? errors.title} placeholder="Pudge misses three hooks in a row"
        onChange={(e) => setV({ ...v, title: e.target.value })} />
      <Field label="What exactly counts" maxLength={300} value={v.description} error={errors['custom.description'] ?? errors.description} placeholder="Three consecutive Meat Hooks that hit no hero."
        hint="Players see this when they select the square. You decide when it has happened." onChange={(e) => setV({ ...v, description: e.target.value })} />
      <div className="flex gap-3">
        {select('Category', 'category', CATEGORIES, (o) => CATEGORY_LABELS[o as Category])}
        {select('Rarity', 'rarity', RARITIES, (o) => o[0]!.toUpperCase() + o.slice(1))}
      </div>
      <label className="block">
        <span className="label mb-1.5 block">Game phase</span>
        <select className="input" value={v.phase ?? ''} onChange={(e) => setV({ ...v, phase: (e.target.value || null) as Phase | null })}>
          <option value="">Any time (no badge)</option>
          {PHASES.map((p) => <option key={p} value={p}>{PHASE_LABELS[p]}</option>)}
        </select>
        <span className="mt-1 block text-[13px] text-muted">Shown as a badge on the square, so players know when to watch for it.</span>
      </label>
      <ErrorNote>{!!error && !Object.keys(errors).length && errorMessage(error)}</ErrorNote>
      <div className="flex justify-end gap-2">
        {onCancel && <Button onClick={onCancel}>Cancel</Button>}
        <Button type="submit" variant="primary" busy={busy} disabled={v.title.trim().length < 2}>{submitLabel}</Button>
      </div>
    </form>
  );
}

type PhaseFilter = Phase | 'all' | 'none';
type CategoryFilter = Category | 'all';
const matchesBadges = (e: { phase: Phase | null; category: Category }, phase: PhaseFilter, category: CategoryFilter) =>
  (phase === 'all' || (phase === 'none' ? e.phase === null : e.phase === phase)) && (category === 'all' || e.category === category);

/** Two rows of chips, one per kind of badge. A row shows events that match both choices. */
function BadgeFilters({ phase, category, onPhase, onCategory }: {
  phase: PhaseFilter; category: CategoryFilter; onPhase: (p: PhaseFilter) => void; onCategory: (c: CategoryFilter) => void;
}) {
  const row = <T extends string>(label: string, options: readonly T[], value: T, text: (o: T) => string, pick: (o: T) => void) => (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={label}>
      <span className="label w-16 shrink-0">{label}</span>
      {options.map((o) => (
        <button key={o} type="button" aria-pressed={value === o} onClick={() => pick(o)}
          className={cx('rounded-sm border px-2 py-0.5 text-[13px]', value === o ? 'border-gold bg-gold/10 text-ink' : 'border-line text-muted hover:text-ink')}>
          {text(o)}
        </button>
      ))}
    </div>
  );
  return (
    <div className="space-y-1.5">
      {row<PhaseFilter>('Phase', ['all', ...PHASES, 'none'], phase, (o) => (o === 'all' ? 'All' : o === 'none' ? 'Any time' : PHASE_LABELS[o]), onPhase)}
      {row<CategoryFilter>('Type', ['all', ...CATEGORIES], category, (o) => (o === 'all' ? 'All' : CATEGORY_LABELS[o]), onCategory)}
    </div>
  );
}

const RARITY_DOT: Record<Rarity, string> = { common: 'bg-muted', uncommon: 'bg-[#6fa386]', rare: 'bg-gold' };
const Rarity = ({ rarity }: { rarity: Rarity }) => (
  <span className="flex items-center gap-1 text-[12px] text-muted"><span className={cx('size-1.5 rounded-full', RARITY_DOT[rarity])} aria-hidden />{rarity}</span>
);

function SamplePreview({ events, open, onClose }: { events: RoomEventDto[]; open: boolean; onClose: () => void }) {
  const [seed, setSeed] = useState(0);
  const map = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);
  const layout = useMemo(
    () => (open && events.length >= MIN_EVENTS ? generateLayout(events.map((e) => e.id), (n) => Math.floor(Math.random() * n)) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [events, seed, open],
  );
  return (
    <Dialog open={open} onClose={onClose} title="Sample card">
      {layout ? (
        <div className="space-y-3">
          <div className="p-[9px]"><BingoCard layout={layout} events={map} lines={[]} /></div>
          <div className="flex items-center justify-between gap-3">
            <p className="text-[13px] text-muted">Every player gets a different random card from your {events.length} events.</p>
            <Button size="sm" onClick={() => setSeed((s) => s + 1)}>Another</Button>
          </div>
        </div>
      ) : <p className="text-muted">Add at least {MIN_EVENTS} events to preview a card.</p>}
    </Dialog>
  );
}

function DraftStudio({ detail }: { detail: RoomDetailDto }) {
  const { room, events } = detail;
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [phase, setPhase] = useState<PhaseFilter>('all');
  const [dialog, setDialog] = useState<'details' | 'custom' | 'preview' | null>(null);
  const [editing, setEditing] = useState<RoomEventDto | null>(null);

  const templates = useQuery({ queryKey: ['event-templates', 'host'], queryFn: () => api.get<EventTemplateDto[]>('/event-templates'), staleTime: Infinity });
  const myRooms = useQuery({ queryKey: ['rooms', 'mine'], queryFn: () => api.get<RoomDto[]>('/rooms?mine=1') });

  const setEvents = (next: RoomEventDto[]) => {
    qc.setQueryData<RoomDetailDto>(['room', room.id], (d) => d && { ...d, events: next, room: { ...d.room, eventCount: next.length } });
  };
  const add = useMutation({ mutationFn: (body: unknown) => api.post<RoomEventDto[]>(`/rooms/${room.id}/events`, body), onSuccess: setEvents });
  const remove = useMutation({ mutationFn: (eventId: string) => api.del<RoomEventDto[]>(`/rooms/${room.id}/events/${eventId}`), onSuccess: setEvents });
  const update = useMutation({
    mutationFn: (v: EventDraft) => api.patch<RoomEventDto[]>(`/rooms/${room.id}/events/${editing!.id}`, { ...v, description: v.description || null }),
    onSuccess: (next) => { setEvents(next); setEditing(null); },
  });
  const custom = useMutation({
    mutationFn: (v: EventDraft) => api.post<RoomEventDto[]>(`/rooms/${room.id}/events`, { custom: { ...v, description: v.description || null } }),
    onSuccess: (next) => { setEvents(next); setDialog(null); },
  });
  const open = useRoomAction(room, 'open');

  const inPool = useMemo(() => new Map(events.map((e) => [e.title.toLowerCase(), e])), [events]);
  const shown = (templates.data ?? []).filter((t) =>
    matchesBadges(t, phase, category) && (!search || `${t.title} ${t.description}`.toLowerCase().includes(search.toLowerCase())));
  const missing = shown.filter((t) => !inPool.has(t.title.toLowerCase()));
  const room_left = MAX_EVENTS - events.length;

  /** A balanced starter pool: 30 events spread over all categories, mostly common ones. */
  const quickFill = () => {
    const pool = (templates.data ?? []).filter((t) => !inPool.has(t.title.toLowerCase()));
    const weight = { common: 3, uncommon: 2, rare: 1 };
    const shuffled = pool.map((t) => ({ t, k: Math.random() ** (1 / weight[t.rarity]) })).sort((a, b) => b.k - a.k).map((x) => x.t);
    const perCategory = new Map<string, number>();
    const pick: string[] = [];
    const want = Math.min(Math.max(30 - events.length, 0), room_left);
    for (const t of shuffled) {
      if (pick.length >= want) break;
      const n = perCategory.get(t.category) ?? 0;
      if (n >= 7) continue;
      perCategory.set(t.category, n + 1);
      pick.push(t.id);
    }
    if (pick.length) add.mutate({ templateIds: pick });
  };

  const others = (myRooms.data ?? []).filter((r) => r.id !== room.id && r.eventCount > 0);
  const enough = events.length >= MIN_EVENTS;
  const error = add.error ?? remove.error ?? open.error;

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-5">
      <StudioHeader room={room}>
        <Button onClick={() => setDialog('details')}><Pencil className="size-4" aria-hidden />Match details</Button>
        <Button onClick={() => setDialog('preview')} disabled={!enough}><Eye className="size-4" aria-hidden />Preview a card</Button>
        <Button variant="primary" disabled={!enough} busy={open.isPending} onClick={() => open.mutate()}>Open the lobby</Button>
      </StudioHeader>
      <ErrorNote>{error && errorMessage(error)}</ErrorNote>

      <div className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section aria-labelledby="library">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 id="library" className="text-xl">Event library</h2>
            <div className="flex gap-2">
              <Button size="sm" onClick={quickFill} disabled={events.length >= 30 || add.isPending} title="Adds a balanced mix up to 30 events"><Wand2 className="size-3.5" aria-hidden />Quick fill</Button>
              <Button size="sm" onClick={() => add.mutate({ templateIds: missing.slice(0, room_left).map((t) => t.id) })} disabled={!missing.length || room_left <= 0 || add.isPending}>
                Add all shown ({Math.min(missing.length, Math.max(room_left, 0))})
              </Button>
            </div>
          </div>
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
            <input className="input pl-9" type="search" aria-label="Search the event library" placeholder="Search events" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div className="mb-3"><BadgeFilters phase={phase} category={category} onPhase={setPhase} onCategory={setCategory} /></div>
          {templates.isPending ? <Spinner /> : (
            <ul className="panel max-h-[62vh] divide-y divide-line/60 overflow-y-auto">
              {shown.length === 0 && <li className="px-3 py-8 text-center text-muted">No events match.</li>}
              {shown.map((t) => {
                const existing = inPool.get(t.title.toLowerCase());
                return (
                  <li key={t.id} className="flex items-start gap-3 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className={cx('font-semibold', existing && 'text-muted')}>{t.title}</p>
                      <p className="text-[13px] text-muted">{t.description}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-muted"><PhaseBadge phase={t.phase} /><CategoryBadge category={t.category} /><Rarity rarity={t.rarity} /></div>
                    </div>
                    {existing
                      ? <Button size="sm" variant="ghost" onClick={() => remove.mutate(existing.id)} aria-label={`Remove ${t.title}`}><Check className="size-3.5 text-[#8fc0a3]" aria-hidden />Added</Button>
                      : <Button size="sm" disabled={room_left <= 0} onClick={() => add.mutate({ templateIds: [t.id] })} aria-label={`Add ${t.title}`}><Plus className="size-3.5" aria-hidden />Add</Button>}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section aria-labelledby="pool">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 id="pool" className="text-xl">
              Your event pool{' '}
              <span className={cx('tabular ml-1 font-sans text-[15px]', enough ? 'text-[#9fd0b3]' : 'text-gold')} aria-live="polite">{events.length} / {MAX_EVENTS}</span>
            </h2>
            <Button size="sm" variant="primary" disabled={room_left <= 0} onClick={() => setDialog('custom')}><Plus className="size-3.5" aria-hidden />Custom event</Button>
          </div>
          <p className={cx('mb-3 rounded border px-3 py-2 text-[14px]', enough ? 'border-line text-muted' : 'border-gold/40 bg-gold/10 text-[#e6cf9c]')}>
            {enough
              ? `Ready. Each card draws 25 of these ${events.length} events at random. More events mean more varied cards.`
              : `Add ${plural(MIN_EVENTS - events.length, 'more event')}: a card needs ${MIN_EVENTS}.`}
          </p>
          {others.length > 0 && events.length < MAX_EVENTS && (
            <label className="mb-3 flex flex-wrap items-center gap-2 text-[14px] text-muted">
              Copy the pool of a previous room:
              <select className="input w-auto min-w-0 flex-1 py-1" value="" onChange={(e) => e.target.value && add.mutate({ copyFromRoomId: e.target.value })}>
                <option value="">Choose a room…</option>
                {others.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.eventCount})</option>)}
              </select>
            </label>
          )}
          {events.length === 0 ? (
            <Empty title="No events yet"><p>Add events from the library, write your own, or use Quick fill for a ready-made mix.</p></Empty>
          ) : (
            <ul className="panel max-h-[62vh] divide-y divide-line/60 overflow-y-auto">
              {events.map((e) => (
                <li key={e.id} className="flex items-start gap-2 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{e.title}{!e.templateId && <span className="ml-2 rounded-sm border border-gold/50 px-1 text-[11px] font-normal text-gold">custom</span>}</p>
                    {e.description && <p className="text-[13px] text-muted">{e.description}</p>}
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-muted"><PhaseBadge phase={e.phase} /><CategoryBadge category={e.category} /><Rarity rarity={e.rarity} /></div>
                  </div>
                  <button type="button" aria-label={`Edit ${e.title}`} title="Edit" onClick={() => setEditing(e)} className="rounded p-1.5 text-muted hover:bg-raised hover:text-ink"><Pencil className="size-4" /></button>
                  <button type="button" aria-label={`Remove ${e.title}`} title="Remove" onClick={() => remove.mutate(e.id)} className="rounded p-1.5 text-muted hover:bg-raised hover:text-[#e0968d]"><Trash2 className="size-4" /></button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {dialog === 'details' && <EditDetails room={room} open onClose={() => setDialog(null)} />}
      <SamplePreview events={events} open={dialog === 'preview'} onClose={() => setDialog(null)} />
      <Dialog open={dialog === 'custom'} onClose={() => { setDialog(null); custom.reset(); }} title="Custom event">
        {dialog === 'custom' && <EventForm initial={blankEvent} submitLabel="Add event" busy={custom.isPending} error={custom.error} onSubmit={(v) => custom.mutate(v)} onCancel={() => setDialog(null)} />}
      </Dialog>
      <Dialog open={!!editing} onClose={() => { setEditing(null); update.reset(); }} title="Edit event">
        {editing && (
          <EventForm key={editing.id} initial={{ title: editing.title, description: editing.description ?? '', category: editing.category, phase: editing.phase, rarity: editing.rarity }}
            submitLabel="Save" busy={update.isPending} error={update.error} onSubmit={(v) => update.mutate(v)} onCancel={() => setEditing(null)} />
        )}
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------- lobby

function Players({ room }: { room: RoomDto }) {
  const qc = useQueryClient();
  const players = useQuery({
    queryKey: ['participants', room.id, room.playerCount, room.cardCount],
    queryFn: () => api.get<ParticipantRowDto[]>(`/rooms/${room.id}/participants`),
    placeholderData: (prev) => prev,
  });
  const moderate = useMutation({
    mutationFn: (v: { id: string; action: 'mute' | 'ban'; value: boolean }) => api.post(`/rooms/${room.id}/participants/${v.id}/${v.action}`, { value: v.value }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['participants', room.id] }),
  });
  if (!players.data?.length) return <p className="px-3 py-6 text-center text-[13px] text-muted">Nobody has joined yet. Share the link.</p>;
  return (
    <ul className="max-h-[300px] divide-y divide-line/60 overflow-y-auto">
      {players.data.map((p) => (
        <li key={p.id} className="flex items-center gap-2 px-3 py-1.5 text-[14px]">
          <span className={cx('min-w-0 flex-1 truncate', p.isBanned && 'text-muted line-through')}>{p.displayName}</span>
          {!p.hasCard && !p.isBanned && <span className="text-[12px] text-muted">spectator</span>}
          {!p.isBanned && (
            <button type="button" title={p.isMuted ? 'Unmute' : 'Mute'} aria-label={`${p.isMuted ? 'Unmute' : 'Mute'} ${p.displayName}`}
              onClick={() => moderate.mutate({ id: p.id, action: 'mute', value: !p.isMuted })} className={cx('rounded p-1 hover:bg-raised', p.isMuted ? 'text-gold' : 'text-muted hover:text-ink')}>
              {p.isMuted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
            </button>
          )}
          {room.status !== 'FINISHED' && (
            <button type="button" title={p.isBanned ? 'Let back in' : 'Remove from room'} aria-label={`${p.isBanned ? 'Let back in' : 'Remove'} ${p.displayName}`}
              onClick={() => (p.isBanned || window.confirm(`Remove ${p.displayName}? Their card leaves the leaderboard and their messages are hidden.`)) && moderate.mutate({ id: p.id, action: 'ban', value: !p.isBanned })}
              className={cx('rounded p-1 hover:bg-raised', p.isBanned ? 'text-gold' : 'text-muted hover:text-[#e0968d]')}>
              {p.isBanned ? <Undo2 className="size-4" /> : <UserX className="size-4" />}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function ChatToggle({ room }: { room: RoomDto }) {
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: () => api.patch<RoomDto>(`/rooms/${room.id}`, { chatEnabled: !room.chatEnabled }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['room', room.id] }),
  });
  return (
    <button type="button" role="switch" aria-checked={room.chatEnabled} disabled={toggle.isPending} onClick={() => toggle.mutate()}
      className="flex items-center gap-2 font-sans text-[13px] tracking-normal text-muted normal-case hover:text-ink">
      <span className={cx('relative h-4 w-7 rounded-full transition-colors', room.chatEnabled ? 'bg-ok' : 'bg-line')}>
        <span className={cx('absolute top-0.5 size-3 rounded-full bg-ink transition-all', room.chatEnabled ? 'left-3.5' : 'left-0.5')} />
      </span>
      Player chat {room.chatEnabled ? 'on' : 'off'}
    </button>
  );
}

function SidePanels({ live, detail }: { live: Live; detail: RoomDetailDto }) {
  const { room } = detail;
  return (
    <aside className="space-y-4">
      <section className="panel">
        <h2 className="label border-b border-line px-3 py-2">Players · {room.playerCount} joined · {room.cardCount} cards · {detail.onlineCount} online</h2>
        <Players room={room} />
      </section>
      <section className="panel flex h-[380px] flex-col">
        <h2 className="label flex items-center justify-between border-b border-line px-3 py-2"><span>Chat</span><ChatToggle room={room} /></h2>
        <Chat room={room} messages={live.messages.data ?? []} blocked={null} isHost className="flex-1" />
      </section>
    </aside>
  );
}

function LobbyStudio({ live, detail }: { live: Live; detail: RoomDetailDto }) {
  const { room, events } = detail;
  const start = useRoomAction(room, 'start');
  const back = useRoomAction(room, 'return-to-draft');
  const [confirmBack, setConfirmBack] = useState(false);
  const url = roomUrl(room.slug);
  return (
    <div className="mx-auto max-w-[1200px] px-4 py-5">
      <StudioHeader room={room}>
        <Button onClick={() => setConfirmBack(true)}>Change events</Button>
        <Button variant="primary" size="lg" busy={start.isPending} onClick={() => start.mutate()}>Start match</Button>
      </StudioHeader>
      <ErrorNote>{(start.error ?? back.error) && errorMessage(start.error ?? back.error)}</ErrorNote>
      <div className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-6">
          <section className="panel p-4">
            <h2 className="label mb-2">Invite your viewers</h2>
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded bg-bg px-3 py-2 text-[15px]">{url}</code>
              <CopyButton text={url} label="Copy invitation link" variant="primary" />
              <ButtonLink to={`/room/${room.slug}`} target="_blank">Open player view</ButtonLink>
            </div>
            <dl className="mt-4 grid grid-cols-3 divide-x divide-line/70 text-center">
              {[['Players joined', room.playerCount], ['Cards generated', room.cardCount], ['Events in pool', room.eventCount]].map(([label, value]) => (
                <div key={label} className="px-2"><dd className="tabular font-display text-[30px] leading-none text-gold">{value}</dd><dt className="label mt-1.5">{label}</dt></div>
              ))}
            </dl>
            <p className="mt-4 text-[14px] text-muted">
              Players can join and reshuffle until you press <span className="text-ink">Start match</span>. That locks every card for good; people who arrive later can only watch.
            </p>
          </section>
          <section>
            <h2 className="label mb-2">Event pool (frozen while the lobby is open)</h2>
            <ul className="panel grid gap-x-6 px-3 py-2 text-[14px] sm:grid-cols-2">
              {events.map((e) => <li key={e.id} className="truncate border-b border-line/40 py-1" title={e.description ?? undefined}>{e.title}</li>)}
            </ul>
          </section>
        </div>
        <SidePanels live={live} detail={detail} />
      </div>
      <Dialog open={confirmBack} onClose={() => setConfirmBack(false)} title="Return to draft?">
        <p className="text-muted">
          You can then add, edit and remove events. Because cards are drawn from the pool, <span className="text-ink">all {room.cardCount} generated cards will be thrown away</span> and players have to get a new one when you reopen the lobby.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={() => setConfirmBack(false)}>Keep the lobby open</Button>
          <Button variant="danger" busy={back.isPending} onClick={() => back.mutate(undefined, { onSettled: () => setConfirmBack(false) })}>Reset cards and edit events</Button>
        </div>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------- live

function LiveStudio({ live, detail }: { live: Live; detail: RoomDetailDto }) {
  const { room, events } = detail;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'open' | 'confirmed' | 'failed'>('all');
  const [phase, setPhase] = useState<PhaseFilter>('all');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [ending, setEnding] = useState(false);

  const verify = useMutation({
    mutationFn: (v: { id: string; verified: boolean }) => api.post<{ verifiedAt: string | null }>(`/rooms/${room.id}/events/${v.id}/${v.verified ? 'verify' : 'unverify'}`),
    onSuccess: (data, v) => qc.setQueryData<RoomDetailDto>(['room', room.id], (d) => d && { ...d, events: d.events.map((e) => (e.id === v.id ? { ...e, verifiedAt: data.verifiedAt, failedAt: null } : e)) }),
  });
  const fail = useMutation({
    mutationFn: (v: { id: string; failed: boolean }) => api.post<{ failedAt: string | null }>(`/rooms/${room.id}/events/${v.id}/${v.failed ? 'fail' : 'unfail'}`),
    onSuccess: (data, v) => qc.setQueryData<RoomDetailDto>(['room', room.id], (d) => d && { ...d, events: d.events.map((e) => (e.id === v.id ? { ...e, failedAt: data.failedAt } : e)) }),
  });
  const stateOf = (e: RoomEventDto) => (e.verifiedAt ? 'confirmed' : e.failedAt ? 'failed' : 'open');
  const finish = useRoomAction(room, 'finish', () => void navigate(`/dashboard/rooms/${room.id}/results`));

  const confirmed = events.filter((e) => e.verifiedAt).length;
  const failedCount = events.filter((e) => stateOf(e) === 'failed').length;
  const shown = events
    .filter((e) => (filter === 'all' || filter === stateOf(e)) && matchesBadges(e, phase, category) && (!search || e.title.toLowerCase().includes(search.toLowerCase())))
    .sort((a, b) => a.title.localeCompare(b.title));

  return (
    <div className="mx-auto max-w-[1300px] px-4 py-5">
      <StudioHeader room={room}>
        <ButtonLink to={`/room/${room.slug}`} target="_blank">Player view</ButtonLink>
        <CopyButton text={roomUrl(room.slug)} label="Copy link" />
        <Button variant="danger" onClick={() => setEnding(true)}>End match</Button>
      </StudioHeader>
      {!live.connected && <p role="status" className="mb-3 rounded border border-gold/40 bg-gold/10 px-3 py-2 text-[14px] text-[#e6cf9c]">Connection lost. Reconnecting. Confirmations still go through when you are back online.</p>}
      <ErrorNote>{(verify.error ?? fail.error ?? finish.error) && errorMessage(verify.error ?? fail.error ?? finish.error)}</ErrorNote>

      <div className="mt-3 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section aria-labelledby="checklist">
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <h2 id="checklist" className="text-xl">Events <span className="tabular ml-1 font-sans text-[15px] text-muted">{confirmed} of {events.length} confirmed{failedCount > 0 && ` · ${failedCount} failed`}</span></h2>
            <div className="relative ml-auto min-w-48 flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
              <input className="input h-9 py-1 pl-9" type="search" aria-label="Search events" placeholder="Search events" value={search} autoFocus onChange={(e) => setSearch(e.target.value)} />
            </div>
            <div className="flex rounded border border-line" role="group" aria-label="Filter">
              {(['all', 'open', 'confirmed', 'failed'] as const).map((f) => (
                <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}
                  className={cx('px-2.5 py-1.5 text-[13px] capitalize first:rounded-l last:rounded-r', filter === f ? 'bg-raised text-ink' : 'text-muted hover:text-ink')}>{f}</button>
              ))}
            </div>
          </div>
          <div className="mb-3"><BadgeFilters phase={phase} category={category} onPhase={setPhase} onCategory={setCategory} /></div>
          <ul className="panel divide-y divide-line/60">
            {shown.length === 0 && <li className="px-3 py-8 text-center text-muted">No events match.</li>}
            {shown.map((e) => {
              const busy = verify.isPending && verify.variables?.id === e.id;
              const failing = fail.isPending && fail.variables?.id === e.id;
              return (
                <li key={e.id} className={cx('flex items-center gap-3 px-3 py-2 transition-colors', e.verifiedAt && 'bg-ok/20', stateOf(e) === 'failed' && 'opacity-60')}>
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 font-semibold" title={e.description ?? undefined}><span className="truncate">{e.title}</span><PhaseBadge phase={e.phase} /><CategoryBadge category={e.category} /></p>
                    {e.description && <p className="hidden truncate text-[12px] text-muted sm:block">{e.description}</p>}
                  </div>
                  {e.verifiedAt ? (
                    <>
                      <span className="tabular flex items-center gap-1 text-[13px] text-[#9fd0b3]"><Check className="size-4" aria-hidden />{clockTime(e.verifiedAt)}</span>
                      <Button size="sm" variant="ghost" busy={busy} onClick={() => verify.mutate({ id: e.id, verified: false })} aria-label={`Undo ${e.title}`}><Undo2 className="size-3.5" aria-hidden />Undo</Button>
                    </>
                  ) : e.failedAt ? (
                    <>
                      <span className="tabular flex items-center gap-1 text-[13px] text-[#e0968d]"><Ban className="size-3.5" aria-hidden />Failed {clockTime(e.failedAt)}</span>
                      <Button size="sm" variant="ghost" busy={failing} onClick={() => fail.mutate({ id: e.id, failed: false })} aria-label={`Undo failed ${e.title}`}><Undo2 className="size-3.5" aria-hidden />Undo</Button>
                    </>
                  ) : (
                    <>
                      <Button size="sm" busy={failing} onClick={() => fail.mutate({ id: e.id, failed: true })} aria-label={`Mark ${e.title} as failed`} title="It did not happen and no longer can">Failed</Button>
                      <Button size="sm" variant="primary" busy={busy} onClick={() => verify.mutate({ id: e.id, verified: true })} aria-label={`Confirm ${e.title}`}>Confirm</Button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
        <div className="space-y-4">
          <section className="panel">
            <h2 className="label border-b border-line px-3 py-2">Leaderboard</h2>
            <Leaderboard board={live.board.data} />
          </section>
          <SidePanels live={live} detail={detail} />
        </div>
      </div>

      <Dialog open={ending} onClose={() => setEnding(false)} title="End the match?">
        <p className="text-muted">
          Final ranks are calculated and saved. After this <span className="text-ink">nothing can be changed</span>: no more confirmations and no corrections.
          {' '}{confirmed} of {events.length} events are confirmed. Check the list once more before you end it.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={() => setEnding(false)}>Not yet</Button>
          <Button variant="danger" busy={finish.isPending} onClick={() => finish.mutate(undefined, { onError: () => setEnding(false) })}>End match and publish results</Button>
        </div>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------- results

function Results({ live, detail }: { live: Live; detail: RoomDetailDto }) {
  const { room, events } = detail;
  const navigate = useNavigate();
  const audit = useQuery({ queryKey: ['audit', room.id], queryFn: () => api.get<AuditEntryDto[]>(`/rooms/${room.id}/audit`) });
  const duplicate = useMutation({ mutationFn: () => api.post<RoomDto>(`/rooms/${room.id}/duplicate`), onSuccess: (r) => navigate(`/dashboard/rooms/${r.id}`) });
  const board = live.board.data;
  const stats: [string, number][] = [
    ['Players', room.playerCount], ['Cards', room.cardCount], ['Players with bingo', board?.bingoPlayers ?? 0], ['Events confirmed', events.filter((e) => e.verifiedAt).length],
  ];
  return (
    <Page>
      <StudioHeader room={room}>
        <CopyButton text={roomUrl(room.slug)} label="Copy results link" />
        <ButtonLink to={`/room/${room.slug}`}>Public page</ButtonLink>
        <Button variant="primary" busy={duplicate.isPending} onClick={() => duplicate.mutate()}>Host the next game</Button>
      </StudioHeader>
      <ErrorNote>{duplicate.isError && errorMessage(duplicate.error)}</ErrorNote>
      <dl className="panel mb-6 grid grid-cols-2 gap-y-4 py-4 text-center sm:grid-cols-4 sm:divide-x sm:divide-line/70">
        {stats.map(([label, value]) => <div key={label}><dd className="tabular font-display text-[32px] leading-none text-gold">{value}</dd><dt className="label mt-1.5">{label}</dt></div>)}
      </dl>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="panel self-start">
          <h2 className="label border-b border-line px-3 py-2">Final standings{room.finishedAt && ` · ${dateTime(room.finishedAt)}`}</h2>
          <Leaderboard board={board} />
        </section>
        <section className="panel self-start">
          <h2 className="label border-b border-line px-3 py-2">Confirmation log</h2>
          {audit.isPending ? <Spinner /> : !audit.data?.length ? <p className="px-3 py-6 text-center text-[13px] text-muted">No events were confirmed.</p> : (
            <ol className="max-h-[480px] divide-y divide-line/60 overflow-y-auto text-[14px]">
              {audit.data.map((a) => (
                <li key={a.id} className="flex items-baseline gap-2.5 px-3 py-1.5">
                  <time className="tabular text-[12px] text-muted" dateTime={a.createdAt}>{clockTime(a.createdAt)}</time>
                  <span className="min-w-0 flex-1">{a.eventTitle}</span>
                  <span className={a.action === 'verified' ? 'text-[#9fd0b3]' : 'text-[#e0968d]'}>{{ verified: 'confirmed', unverified: 'undone', failed: 'failed', unfailed: 'failure undone' }[a.action]}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </Page>
  );
}

// ---------------------------------------------------------------- routes

/** /dashboard/rooms/:id shows setup or lobby, and forwards to the live or results screen. */
export function RoomStudioPage() {
  const { id, live } = useStudio();
  return (
    <StudioGate live={live}>
      {(detail) => {
        const { status } = detail.room;
        if (status === 'LIVE') return <Navigate to={`/dashboard/rooms/${id}/live`} replace />;
        if (status === 'FINISHED') return <Navigate to={`/dashboard/rooms/${id}/results`} replace />;
        return status === 'DRAFT' ? <DraftStudio detail={detail} /> : <LobbyStudio live={live} detail={detail} />;
      }}
    </StudioGate>
  );
}

export function RoomLivePage() {
  const { id, live } = useStudio();
  return (
    <StudioGate live={live}>
      {(detail) => {
        const { status } = detail.room;
        if (status === 'FINISHED') return <Navigate to={`/dashboard/rooms/${id}/results`} replace />;
        if (status !== 'LIVE') return <Navigate to={`/dashboard/rooms/${id}`} replace />;
        return <LiveStudio live={live} detail={detail} />;
      }}
    </StudioGate>
  );
}

export function RoomResultsPage() {
  const { id, live } = useStudio();
  return (
    <StudioGate live={live}>
      {(detail) => (detail.room.status === 'FINISHED' ? <Results live={live} detail={detail} /> : <Navigate to={`/dashboard/rooms/${id}`} replace />)}
    </StudioGate>
  );
}
