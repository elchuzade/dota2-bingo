export const GRID = 5;
export const CELLS = GRID * GRID;
export const CORNERS = [0, 4, 20, 24] as const;

export const POINTS = { event: 10, line: 100, corners: 50, fullCard: 500 } as const;

/**
 * 25 cells, row by row, one event ID each: every line needs five confirmed events.
 * Cards dealt before the centre became a normal square hold null there; a null cell
 * counts as already filled, so those cards keep scoring as they did.
 */
export type CardLayout = (string | null)[];

/** Rows, then columns, then the two diagonals: 12 lines. */
export const LINES: readonly (readonly number[])[] = [
  ...Array.from({ length: GRID }, (_, r) => Array.from({ length: GRID }, (_, c) => r * GRID + c)),
  ...Array.from({ length: GRID }, (_, c) => Array.from({ length: GRID }, (_, r) => r * GRID + c)),
  Array.from({ length: GRID }, (_, i) => i * (GRID + 1)),
  Array.from({ length: GRID }, (_, i) => (i + 1) * (GRID - 1)),
];

/**
 * Picks and places 25 events with a partial Fisher-Yates shuffle.
 * `randomInt(n)` must return a uniform integer in [0, n). The server passes crypto.randomInt.
 */
export function generateLayout(eventIds: readonly string[], randomInt: (max: number) => number): CardLayout {
  const pool = [...new Set(eventIds)];
  const needed = CELLS;
  if (pool.length < needed) throw new Error(`A card needs ${needed} unique events, got ${pool.length}`);
  for (let i = 0; i < needed; i++) {
    const j = i + randomInt(pool.length - i);
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  return pool.slice(0, needed);
}

/** How many events a card holds: 25, or 24 on a card from before the centre became a normal square. */
export const eventTotal = (layout: CardLayout) => layout.filter((id) => id != null).length;

export interface CardScore {
  score: number;
  /** Confirmed events on the card. */
  eventCount: number;
  bingoCount: number;
  /** Indexes into LINES. */
  lines: number[];
  corners: boolean;
  fullCard: boolean;
  /** Epoch ms at which the earliest currently complete line was completed. */
  firstBingoAt: number | null;
  /** Squares missing from the closest unfinished line; 0 when every line is complete. */
  distance: number;
}

/** `verifiedAt` maps each confirmed event ID to its confirmation time in epoch ms. */
export function scoreCard(layout: CardLayout, verifiedAt: ReadonlyMap<string, number>): CardScore {
  const timeOf = (i: number): number | undefined => {
    const id = layout[i];
    return id ? verifiedAt.get(id) : undefined;
  };
  const done = (i: number) => layout[i] == null || timeOf(i) !== undefined;

  const lines: number[] = [];
  const completedAt: number[] = [];
  let distance: number = GRID;
  LINES.forEach((line, index) => {
    const missing = line.filter((i) => !done(i)).length;
    if (missing > 0) {
      distance = Math.min(distance, missing);
      return;
    }
    lines.push(index);
    completedAt.push(Math.max(...line.map((i) => timeOf(i) ?? -Infinity)));
  });

  const eventCount = layout.filter((id, i) => id != null && done(i)).length;
  const corners = CORNERS.every(done);
  const fullCard = layout.every((_, i) => done(i));

  return {
    score:
      eventCount * POINTS.event +
      lines.length * POINTS.line +
      (corners ? POINTS.corners : 0) +
      (fullCard ? POINTS.fullCard : 0),
    eventCount,
    bingoCount: lines.length,
    lines,
    corners,
    fullCard,
    firstBingoAt: completedAt.length ? Math.min(...completedAt) : null,
    distance: lines.length === LINES.length ? 0 : distance,
  };
}
