import { z } from 'zod';
import { CATEGORIES, CHAT_MAX_LENGTH, MAX_EVENTS, PHASES, QUICK_REACTIONS, RARITIES, ROOM_STATUSES, STREAM_HOSTS } from './constants';

/** Collapses whitespace and strips control, zero-width and text-direction characters. */
export const cleanText = (s: string) =>
  s
    .replace(/[\p{Cc}\u{200B}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2069}\u{FEFF}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const text = (min: number, max: number) =>
  z.string().max(max * 4).transform(cleanText).pipe(z.string().min(min, `Use at least ${min} characters`).max(max, `Use at most ${max} characters`));

const nullableText = (max: number) =>
  z
    .string()
    .max(max * 4)
    .nullable()
    .transform((v) => (v ? cleanText(v) || null : null))
    .pipe(z.string().max(max, `Use at most ${max} characters`).nullable());

const password = z
  .string()
  .min(10, 'Use at least 10 characters')
  .max(72, 'Use at most 72 characters')
  // bcrypt silently ignores everything after byte 72.
  .refine((p) => new TextEncoder().encode(p).length <= 72, 'Too long: use at most 72 bytes');

export const registerSchema = z.object({
  inviteCode: z.string().min(1, 'An invite is required').max(100),
  username: z.string().regex(/^[a-zA-Z0-9_-]{3,24}$/, 'Use 3-24 letters, numbers, - or _'),
  email: z.email('Enter a valid email').max(254).transform((e) => e.toLowerCase()),
  password,
});
export type RegisterInput = z.input<typeof registerSchema>;

export const loginSchema = z.object({
  email: z.string().max(254).transform((e) => e.trim().toLowerCase()),
  password: z.string().min(1).max(200),
});
export type LoginInput = z.input<typeof loginSchema>;

export const changePasswordSchema = z.object({ currentPassword: z.string().min(1).max(200), newPassword: password });

export const inviteSchema = z.object({ note: nullableText(100).default(null) });

export const streamUrlSchema = z
  .string()
  .trim()
  .max(300)
  .nullable()
  .transform((v) => v || null)
  .refine((v) => {
    if (!v) return true;
    try {
      const url = new URL(v);
      return url.protocol === 'https:' && STREAM_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`));
    } catch {
      return false;
    }
  }, 'Use an https link to Twitch, YouTube or Kick');

const roomFields = z.object({
  name: text(3, 80),
  tournamentName: nullableText(120),
  teamA: text(1, 60),
  teamB: text(1, 60),
  matchNumber: z.number().int().min(1).max(99),
  scheduledStartAt: z.iso.datetime({ offset: true }).nullable(),
  streamUrl: streamUrlSchema,
  chatEnabled: z.boolean(),
});

export const createRoomSchema = roomFields.extend({
  tournamentName: roomFields.shape.tournamentName.default(null),
  matchNumber: roomFields.shape.matchNumber.default(1),
  scheduledStartAt: roomFields.shape.scheduledStartAt.default(null),
  streamUrl: roomFields.shape.streamUrl.default(null),
  chatEnabled: roomFields.shape.chatEnabled.default(true),
  tournamentId: z.uuid().nullable().default(null),
});
export type CreateRoomInput = z.input<typeof createRoomSchema>;

export const updateRoomSchema = roomFields.partial().strict();
export type UpdateRoomInput = z.input<typeof updateRoomSchema>;

export const customEventSchema = z.object({
  title: text(2, 60),
  description: nullableText(300).default(null),
  category: z.enum(CATEGORIES),
  phase: z.enum(PHASES).nullable().optional(),
  rarity: z.enum(RARITIES),
});
export type CustomEventInput = z.input<typeof customEventSchema>;

/** A partial edit: fields that are left out stay as they are. */
export const updateEventSchema = z.object({
  title: text(2, 60),
  description: nullableText(300),
  category: z.enum(CATEGORIES),
  phase: z.enum(PHASES).nullable(),
  rarity: z.enum(RARITIES),
}).partial();

export const addEventsSchema = z.union([
  z.object({ templateIds: z.array(z.uuid()).min(1).max(MAX_EVENTS) }).strict(),
  z.object({ custom: customEventSchema }).strict(),
  z.object({ copyFromRoomId: z.uuid() }).strict(),
]);
export type AddEventsInput = z.input<typeof addEventsSchema>;

export const joinSchema = z.object({ displayName: text(2, 24) });

export const chatSchema = z.union([
  z.object({ content: text(1, CHAT_MAX_LENGTH) }).strict(),
  z.object({ reaction: z.enum(QUICK_REACTIONS) }).strict(),
]);
export type ChatInput = z.input<typeof chatSchema>;

export const moderateSchema = z.object({ value: z.boolean().default(true) });

export const roomListSchema = z.object({
  status: z.enum(ROOM_STATUSES).optional(),
  tournament: z.string().max(200).optional(),
  host: z.string().max(24).optional(),
  mine: z.literal('1').optional(),
});

export const importTournamentSchema = z.object({ url: z.string().trim().min(1).max(500) });
