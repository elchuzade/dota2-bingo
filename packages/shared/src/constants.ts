export const ROOM_STATUSES = ['DRAFT', 'LOBBY', 'LIVE', 'FINISHED'] as const;
export type RoomStatus = (typeof ROOM_STATUSES)[number];

export const RARITIES = ['common', 'uncommon', 'rare'] as const;
export type Rarity = (typeof RARITIES)[number];

export const CATEGORIES = ['combat', 'roshan', 'items', 'strategy', 'duration', 'community'] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABELS: Record<Category, string> = {
  combat: 'Combat',
  roshan: 'Roshan',
  items: 'Items',
  strategy: 'Strategy',
  duration: 'Match duration',
  community: 'Community',
};

/** One event per square: a card needs 25. */
export const MIN_EVENTS = 25;
export const MAX_EVENTS = 100;
export const CHAT_MAX_LENGTH = 250;
export const QUICK_REACTIONS = ['GG', '322', '?', 'BINGO!', 'EZ'] as const;
export type QuickReaction = (typeof QUICK_REACTIONS)[number];

/** Required on every state-changing request; a cross-site form cannot send it. */
export const CSRF_HEADER = 'x-dota-bingo';

export const STREAM_HOSTS = ['twitch.tv', 'youtube.com', 'youtu.be', 'kick.com'];
