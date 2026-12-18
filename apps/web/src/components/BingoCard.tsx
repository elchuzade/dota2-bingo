import { CATEGORY_LABELS, GRID, LINES, PHASE_LABELS, type CardLayout, type Category, type Phase, type RoomEventDto } from '@dota-bingo/shared';
import { Check, X } from 'lucide-react';
import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Logo } from './Layout';
import { cx } from './ui';

export type EventInfo = Pick<RoomEventDto, 'id' | 'title' | 'description' | 'category' | 'phase' | 'rarity' | 'verifiedAt' | 'failedAt'>;

interface Props {
  layout: CardLayout;
  events: ReadonlyMap<string, EventInfo>;
  /** Completed lines, as indexes into LINES. */
  lines: readonly number[];
  /** Event IDs confirmed a moment ago, for the completion animation. */
  fresh?: ReadonlySet<string>;
  /** Lines completed a moment ago. */
  freshLines?: readonly number[];
  onSelect?: (event: EventInfo | null) => void;
  selectedId?: string | null;
  /** Fixed pixel sizes, for the PNG export where container queries are not reliable. */
  exportSize?: number;
}

const HEADER = ['B', 'I', 'N', 'G', 'O'];

const PHASE_SHORT: Record<Phase, string> = { early: 'Early', mid: 'Mid', late: 'Late' };
const PHASE_CLASS: Record<Phase, string> = {
  early: 'border-[#7fb3d9]/60 text-[#a5cdea]',
  mid: 'border-[#b79ad6]/60 text-[#cdb6e6]',
  late: 'border-[#d98a7f]/60 text-[#eeaba1]',
};

const BADGE = 'inline-block shrink-0 rounded-sm border bg-black/30 px-1 font-condensed text-[11px] leading-[1.35] font-semibold tracking-[0.08em] whitespace-nowrap uppercase';

/** Marks an event that belongs to the early, mid or late game. Events for any time show nothing. */
export function PhaseBadge({ phase, short, className }: { phase: Phase | null; short?: boolean; className?: string }) {
  if (!phase) return null;
  return (
    <span className={cx(BADGE, PHASE_CLASS[phase], className)}>
      {short ? PHASE_SHORT[phase] : PHASE_LABELS[phase]}
    </span>
  );
}

/** The kind of event (combat, items, …), in the same shape as the phase badge. */
export function CategoryBadge({ category, className }: { category: Category; className?: string }) {
  return <span className={cx(BADGE, 'border-line text-muted', className)}>{CATEGORY_LABELS[category]}</span>;
}

export function BingoCard({ layout, events, lines, fresh, freshLines, onSelect, selectedId, exportSize }: Props) {
  const [focus, setFocus] = useState(0);
  const cells = useRef<(HTMLButtonElement | null)[]>([]);
  const gilded = useMemo(() => new Set(lines.flatMap((l) => LINES[l] ?? [])), [lines]);
  const freshGilded = useMemo(() => new Map((freshLines ?? []).flatMap((l) => (LINES[l] ?? []).map((cell, order) => [cell, order] as const))), [freshLines]);

  const onKeyDown = (e: KeyboardEvent, i: number) => {
    const moves: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: GRID, ArrowUp: -GRID };
    const delta = moves[e.key];
    if (delta === undefined) return;
    const next = i + delta;
    const sameRow = Math.abs(delta) !== 1 || Math.floor(next / GRID) === Math.floor(i / GRID);
    if (next < 0 || next >= layout.length || !sameRow) return;
    e.preventDefault();
    setFocus(next);
    cells.current[next]?.focus();
  };

  const fontSize = exportSize ? Math.round(exportSize / 34) : undefined;

  return (
    <div className="card-frame @container w-full p-[1.6cqw]" style={exportSize ? { width: exportSize, padding: exportSize * 0.016 } : undefined}>
      <div className="grid grid-cols-5 pb-[1cqw]" aria-hidden style={exportSize ? { paddingBottom: exportSize * 0.01 } : undefined}>
        {HEADER.map((letter) => (
          <div key={letter} className="text-center font-display text-[5.2cqw] leading-none text-gold/80" style={exportSize ? { fontSize: exportSize * 0.052 } : undefined}>{letter}</div>
        ))}
      </div>
      <div role="grid" aria-label="Bingo card" className="grid grid-cols-5 gap-[1cqw]" style={exportSize ? { gap: exportSize * 0.01 } : undefined}>
        {Array.from({ length: GRID }, (_, row) => (
          <div role="row" key={row} className="contents">
            {layout.slice(row * GRID, row * GRID + GRID).map((id, col) => {
              const i = row * GRID + col;
              const event = id ? events.get(id) : undefined;
              // Only cards dealt before the centre became a normal square have an empty cell.
              const isFree = id == null;
              const done = isFree || !!event?.verifiedAt;
              const failed = !done && !!event?.failedAt;
              const gold = gilded.has(i);
              const order = freshGilded.get(i);
              const status = isFree ? 'Free square' : `${event?.title ?? 'Unknown event'}${event?.phase ? `, ${PHASE_LABELS[event.phase].toLowerCase()}` : ''}, ${done ? 'confirmed' : 'not confirmed'}${failed ? ', failed' : ''}${gold ? ', part of a bingo line' : ''}`;
              return (
                <button
                  key={i}
                  ref={(el) => { cells.current[i] = el; }}
                  role="gridcell"
                  type="button"
                  tabIndex={exportSize ? -1 : i === focus ? 0 : -1}
                  aria-label={status}
                  aria-selected={!!id && id === selectedId}
                  title={event?.description ?? undefined}
                  onFocus={() => setFocus(i)}
                  onKeyDown={(e) => onKeyDown(e, i)}
                  onClick={() => onSelect?.(event && id !== selectedId ? event : null)}
                  style={{ fontSize, animationDelay: order !== undefined ? `${order * 70}ms` : undefined }}
                  className={cx(
                    'relative flex aspect-square items-center justify-center overflow-hidden rounded-[3px] border p-[1.2cqw] text-center font-condensed leading-[1.12] font-semibold transition-colors duration-300',
                    !exportSize && 'text-[clamp(9px,3.1cqw,17px)]',
                    !done && !failed && 'border-line bg-raised text-ink/90 hover:border-muted',
                    failed && 'border-line/60 bg-surface text-muted/60 line-through decoration-[#b85c52]/70',
                    done && !gold && 'border-[#5a8a6e] bg-ok text-ok-ink',
                    gold && 'border-gold bg-[#4a4430] text-[#f3e3bd] shadow-[inset_0_0_0_2px_var(--color-gold)]',
                    id && id === selectedId && 'outline-2 outline-offset-1 outline-ink/70',
                    !!id && fresh?.has(id) && 'animate-confirm',
                    order !== undefined && 'animate-gild',
                    !onSelect && 'cursor-default!',
                  )}
                >
                  {isFree ? (
                    <span className="flex flex-col items-center gap-[0.6cqw] text-gold">
                      <Logo className="w-[7cqw]" />
                      <span className="font-display text-[2.6cqw] tracking-[0.2em]" style={exportSize ? { fontSize: exportSize * 0.026 } : undefined}>FREE</span>
                    </span>
                  ) : (
                    <>
                      {event?.phase && (
                        <span aria-hidden className={cx('absolute top-[0.6cqw] left-[0.6cqw] rounded-[2px] border bg-black/30 px-[0.7cqw] text-[1.9cqw] leading-[1.3] tracking-[0.06em] uppercase', PHASE_CLASS[event.phase])}
                          style={exportSize ? { top: exportSize * 0.006, left: exportSize * 0.006, padding: `0 ${exportSize * 0.007}px`, fontSize: exportSize * 0.019 } : undefined}>
                          {PHASE_SHORT[event.phase]}
                        </span>
                      )}
                      <span className={cx('line-clamp-4 [overflow-wrap:anywhere]', event?.phase && 'pt-[2cqw]')} style={exportSize && event?.phase ? { paddingTop: exportSize * 0.02 } : undefined}>{event?.title ?? '—'}</span>
                      {failed && <X className="absolute top-[0.8cqw] right-[0.8cqw] w-[2.6cqw] text-[#d98a7f]" strokeWidth={3} aria-hidden />}
                      {done && <Check className={cx('absolute top-[0.8cqw] right-[0.8cqw] w-[2.6cqw]', gold ? 'text-gold' : 'text-ok-ink/80')} strokeWidth={3} aria-hidden />}
                    </>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

const RARITY_CLASS = { common: 'text-muted', uncommon: 'text-[#8fc0a3]', rare: 'text-gold' };

/** The description of the square a player clicked, shown under the card. */
export function EventDetail({ event }: { event: EventInfo | null }) {
  return (
    <div className="min-h-[4.5rem] rounded border border-line bg-surface px-3 py-2.5" aria-live="polite">
      {event ? (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <p className="flex flex-wrap items-center gap-2 font-semibold">{event.title}<PhaseBadge phase={event.phase} /><CategoryBadge category={event.category} /></p>
            <p className="label">
              <span className={RARITY_CLASS[event.rarity]}>{event.rarity}</span>
              {event.verifiedAt && <span className="text-[#9fd0b3]"> · confirmed</span>}
              {!event.verifiedAt && event.failedAt && <span className="text-[#e0968d]"> · failed</span>}
            </p>
          </div>
          <p className="mt-0.5 text-[14px] text-muted">{event.description ?? 'The host decides when this has happened.'}</p>
        </>
      ) : (
        <p className="py-2.5 text-[14px] text-muted">Select a square to see exactly what counts.</p>
      )}
    </div>
  );
}
