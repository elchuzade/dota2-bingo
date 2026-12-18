import { GRID, LINES, type CardLayout, type RoomEventDto } from '@dota-bingo/shared';
import { Check } from 'lucide-react';
import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Logo } from './Layout';
import { cx } from './ui';

export type EventInfo = Pick<RoomEventDto, 'id' | 'title' | 'description' | 'category' | 'rarity' | 'verifiedAt'>;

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
              const gold = gilded.has(i);
              const order = freshGilded.get(i);
              const status = isFree ? 'Free square' : `${event?.title ?? 'Unknown event'}, ${done ? 'confirmed' : 'not confirmed'}${gold ? ', part of a bingo line' : ''}`;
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
                    !done && 'border-line bg-raised text-ink/90 hover:border-muted',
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
                      <span className="line-clamp-4 [overflow-wrap:anywhere]">{event?.title ?? '—'}</span>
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
            <p className="font-semibold">{event.title}</p>
            <p className="label">
              {event.category} · <span className={RARITY_CLASS[event.rarity]}>{event.rarity}</span>
              {event.verifiedAt && <span className="text-[#9fd0b3]"> · confirmed</span>}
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
