import { randomInt } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CELLS, CORNERS, FREE_INDEX, generateLayout, LINES, POINTS, scoreCard, type CardLayout } from '../src/bingo';
import { chatSchema, cleanText, registerSchema, streamUrlSchema } from '../src/schemas';

const pool = (n: number) => Array.from({ length: n }, (_, i) => `e${i}`);
/** A fixed card: cell i holds event "c<i>". */
const card: CardLayout = Array.from({ length: CELLS }, (_, i) => (i === FREE_INDEX ? null : `c${i}`));
/** Confirms the given cells, one millisecond apart, in the order given. */
const confirm = (cells: number[], start = 1000) => new Map(cells.filter((i) => i !== FREE_INDEX).map((i, n) => [`c${i}`, start + n]));

describe('generateLayout', () => {
  it('deals 24 unique events around a free centre', () => {
    for (const size of [24, 25, 60, 100]) {
      const layout = generateLayout(pool(size), randomInt);
      expect(layout).toHaveLength(25);
      expect(layout[FREE_INDEX]).toBeNull();
      const events = layout.filter((x): x is string => x !== null);
      expect(events).toHaveLength(24);
      expect(new Set(events).size).toBe(24);
      expect(events.every((e) => pool(size).includes(e))).toBe(true);
    }
  });

  it('ignores duplicate IDs in the pool and refuses a pool that is too small', () => {
    expect(() => generateLayout(pool(23), randomInt)).toThrow();
    expect(() => generateLayout([...pool(23), 'e0', 'e1'], randomInt)).toThrow();
  });

  it('randomises both selection and position', () => {
    const seen = new Set<string>();
    const first = new Set<string | null>();
    for (let i = 0; i < 200; i++) {
      const layout = generateLayout(pool(40), randomInt);
      seen.add(layout.join());
      first.add(layout[0]!);
      layout.forEach((e) => e && seen.add(e));
    }
    expect(first.size).toBeGreaterThan(20); // the top-left square varies
    expect(pool(40).every((e) => seen.has(e))).toBe(true); // every event gets picked eventually
  });

  it('follows the random source exactly', () => {
    expect(generateLayout(pool(24), () => 0).filter(Boolean)).toEqual(pool(24));
  });
});

describe('scoreCard', () => {
  it('has 12 lines of 5 squares, 4 of them through the centre', () => {
    expect(LINES).toHaveLength(12);
    expect(LINES.every((l) => l.length === 5 && new Set(l).size === 5)).toBe(true);
    expect(LINES.filter((l) => l.includes(FREE_INDEX))).toHaveLength(4);
  });

  it('scores an empty card as zero, two squares from bingo through the centre', () => {
    expect(scoreCard(card, new Map())).toMatchObject({ score: 0, eventCount: 0, bingoCount: 0, lines: [], firstBingoAt: null, distance: 4 });
  });

  it('gives 10 points per confirmed event and nothing for the centre or foreign events', () => {
    const s = scoreCard(card, new Map([['c1', 5], ['c7', 6], ['not-on-card', 7]]));
    expect(s).toMatchObject({ score: 2 * POINTS.event, eventCount: 2, bingoCount: 0 });
  });

  it.each(LINES.map((line, index) => ({ index, line: [...line] })))('detects line $index on its own', ({ index, line }) => {
    const s = scoreCard(card, confirm(line));
    const events = line.filter((i) => i !== FREE_INDEX).length;
    expect(s.lines).toEqual([index]);
    expect(s.bingoCount).toBe(1);
    expect(s.eventCount).toBe(events);
    expect(s.score).toBe(events * POINTS.event + POINTS.line);
  });

  it('needs every square of a line', () => {
    for (const line of LINES) {
      const s = scoreCard(card, confirm(line.slice(1)));
      expect(s.bingoCount).toBe(0);
      expect(s.distance).toBe(1);
    }
  });

  it('counts several lines and shares squares between them', () => {
    const row0 = LINES[0]!, col0 = LINES[5]!;
    const s = scoreCard(card, confirm([...new Set([...row0, ...col0])]));
    expect(s.lines).toEqual([0, 5]);
    expect(s.eventCount).toBe(9);
    expect(s.score).toBe(9 * POINTS.event + 2 * POINTS.line);
  });

  it('awards the four-corner bonus once, and only for all four', () => {
    expect(scoreCard(card, confirm([...CORNERS])).score).toBe(4 * POINTS.event + POINTS.corners);
    expect(scoreCard(card, confirm(CORNERS.slice(0, 3))).score).toBe(3 * POINTS.event);
    expect(scoreCard(card, confirm([...CORNERS])).corners).toBe(true);
  });

  it('awards the full-card bonus with all twelve lines', () => {
    const s = scoreCard(card, confirm(card.map((_, i) => i)));
    expect(s).toMatchObject({ eventCount: 24, bingoCount: 12, corners: true, fullCard: true, distance: 0 });
    expect(s.score).toBe(24 * POINTS.event + 12 * POINTS.line + POINTS.corners + POINTS.fullCard);
    expect(s.score).toBe(1990);
    expect(scoreCard(card, confirm(card.map((_, i) => i).slice(1))).fullCard).toBe(false);
  });

  it('times the first bingo by the last square of the earliest finished line', () => {
    const verified = new Map<string, number>();
    LINES[1]!.forEach((i, n) => verified.set(`c${i}`, 5000 + n)); // row 1 done at 5004
    LINES[0]!.forEach((i, n) => verified.set(`c${i}`, 100 + n * 1000)); // row 0 done at 4100
    expect(scoreCard(card, verified).firstBingoAt).toBe(4100);
  });

  it('drops points, lines and the bingo time again when a confirmation is undone', () => {
    const verified = confirm([...LINES[0]!]);
    const before = scoreCard(card, verified);
    verified.delete('c2');
    const after = scoreCard(card, verified);
    expect(before).toMatchObject({ bingoCount: 1, corners: false });
    expect(after).toMatchObject({ score: 4 * POINTS.event, bingoCount: 0, firstBingoAt: null, distance: 1 });
  });

  it('is deterministic and does not depend on confirmation order', () => {
    const cells = [3, 8, 13, 18, 23, 0, 24];
    const a = scoreCard(card, confirm(cells));
    const b = scoreCard(card, new Map([...confirm(cells)].reverse()));
    expect(a).toEqual(b);
  });
});

describe('validation', () => {
  it('strips control and direction characters from text', () => {
    expect(cleanText('  a\u0000b‮c \n d  ')).toBe('a b c d');
  });

  it('limits chat to 250 characters and to known reactions', () => {
    expect(chatSchema.safeParse({ content: 'x'.repeat(250) }).success).toBe(true);
    expect(chatSchema.safeParse({ content: 'x'.repeat(251) }).success).toBe(false);
    expect(chatSchema.safeParse({ content: '   ' }).success).toBe(false);
    expect(chatSchema.safeParse({ reaction: 'GG' }).success).toBe(true);
    expect(chatSchema.safeParse({ reaction: 'LOL' }).success).toBe(false);
  });

  it('enforces the bcrypt 72-byte password limit in bytes, not characters', () => {
    const base = { inviteCode: 'x', username: 'host_1', email: 'a@b.co' };
    expect(registerSchema.safeParse({ ...base, password: 'a'.repeat(72) }).success).toBe(true);
    expect(registerSchema.safeParse({ ...base, password: 'a'.repeat(73) }).success).toBe(false);
    expect(registerSchema.safeParse({ ...base, password: 'é'.repeat(37) }).success).toBe(false); // 74 bytes
    expect(registerSchema.safeParse({ ...base, password: 'short' }).success).toBe(false);
  });

  it('accepts only https stream links on known platforms', () => {
    const ok = (v: string) => streamUrlSchema.safeParse(v).success;
    expect(ok('https://www.twitch.tv/esl_dota2')).toBe(true);
    expect(ok('https://youtu.be/abc')).toBe(true);
    expect(ok('http://www.twitch.tv/x')).toBe(false);
    expect(ok('https://twitch.tv.evil.example/x')).toBe(false);
    expect(ok('javascript:alert(1)')).toBe(false);
  });
});
