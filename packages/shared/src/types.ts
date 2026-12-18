import type { CardLayout } from './bingo';
import type { Category, Phase, Rarity, RoomStatus } from './constants';

export interface UserDto {
  id: string;
  username: string;
  email: string;
  isAdmin: boolean;
}

export interface InviteDto {
  id: string;
  note: string | null;
  createdAt: string;
  expiresAt: string;
  usedBy: string | null;
}

export interface EventTemplateDto {
  id: string;
  title: string;
  description: string;
  category: Category;
  phase: Phase | null;
  rarity: Rarity;
  icon: string | null;
}

export interface RoomEventDto {
  id: string;
  templateId: string | null;
  title: string;
  description: string | null;
  category: Category;
  /** Early, mid or late game; null when it can happen at any time. */
  phase: Phase | null;
  rarity: Rarity;
  verifiedAt: string | null;
  /** Set when the host marked the event as failed: it did not happen and no longer can. */
  failedAt: string | null;
  /** Player cards holding this event. Host only. */
  cardCount?: number;
}

export interface RoomDto {
  id: string;
  slug: string;
  name: string;
  hostUsername: string;
  tournamentSlug: string | null;
  tournamentName: string | null;
  teamA: string;
  teamB: string;
  matchNumber: number;
  streamUrl: string | null;
  status: RoomStatus;
  chatEnabled: boolean;
  scheduledStartAt: string | null;
  lobbyOpenedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  playerCount: number;
  cardCount: number;
  eventCount: number;
}

export interface RoomDetailDto {
  room: RoomDto;
  events: RoomEventDto[];
  isHost: boolean;
  onlineCount: number;
}

export interface CardDto {
  publicId: string;
  layout: CardLayout;
  version: number;
  score: number;
  eventCount: number;
  bingoCount: number;
  lines: number[];
  corners: boolean;
  fullCard: boolean;
  distance: number;
  firstBingoAt: string | null;
  lockedAt: string | null;
  rank: number;
  totalPlayers: number;
}

export interface ParticipantDto {
  id: string;
  displayName: string;
  isMuted: boolean;
}

/** Both are null for a visitor who has not joined; card alone is null for a spectator. */
export interface MyCardDto {
  participant: ParticipantDto | null;
  card: CardDto | null;
}

export interface LeaderboardEntryDto {
  participantId: string;
  displayName: string;
  rank: number;
  score: number;
  bingoCount: number;
}

export interface LeaderboardDto {
  entries: LeaderboardEntryDto[];
  totalPlayers: number;
  bingoPlayers: number;
}

export interface PublicCardDto {
  card: CardDto;
  displayName: string;
  room: RoomDto;
  events: RoomEventDto[];
}

export type MessageType = 'chat' | 'reaction' | 'announcement' | 'system' | 'bingo';

export interface ChatMessageDto {
  id: string;
  type: MessageType;
  content: string;
  author: string | null;
  /** Set for player messages, so hosts can moderate. */
  participantId: string | null;
  createdAt: string;
}

export interface ParticipantRowDto extends ParticipantDto {
  isBanned: boolean;
  joinedAt: string;
  hasCard: boolean;
}

export interface AuditEntryDto {
  id: string;
  eventTitle: string;
  action: 'verified' | 'unverified' | 'failed' | 'unfailed';
  actor: string;
  createdAt: string;
}

export interface TournamentMatchDto {
  key: string;
  teamA: string;
  teamB: string;
  startsAt: string;
  stage: string | null;
  bestOf: number | null;
}

export interface TournamentDto {
  id: string;
  slug: string;
  name: string;
  tier: string | null;
  startDate: string | null;
  endDate: string | null;
  location: string | null;
  prizePool: string | null;
  streamUrl: string | null;
  teams: string[];
  matches: TournamentMatchDto[];
  sourceUrl: string;
  roomCount: number;
  liveRoomCount: number;
}

export interface AppConfigDto {
  hostContactEmail: string | null;
  tournamentSync: boolean;
}

export interface ServerToClientEvents {
  'room:updated': (room: RoomDto) => void;
  'room:lobby_opened': (room: RoomDto) => void;
  'room:started': (room: RoomDto) => void;
  'room:finished': (room: RoomDto) => void;
  'event:verified': (e: { eventId: string; title: string; verifiedAt: string; affectedCards: number }) => void;
  'event:unverified': (e: { eventId: string; title: string }) => void;
  'event:failed': (e: { eventId: string; title: string; failedAt: string }) => void;
  'event:unfailed': (e: { eventId: string; title: string }) => void;
  'card:updated': (card: CardDto) => void;
  'bingo:achieved': (e: { names: string[]; count: number }) => void;
  'leaderboard:updated': (l: LeaderboardDto) => void;
  'participant:joined': (e: { playerCount: number; cardCount: number }) => void;
  'presence:updated': (e: { onlineCount: number }) => void;
  'chat:message': (m: ChatMessageDto) => void;
  'chat:deleted': (e: { id: string }) => void;
}

export interface ClientToServerEvents {
  'room:subscribe': (roomId: string, ack: (result: { ok: boolean }) => void) => void;
}

export interface ApiError {
  code: string;
  message: string;
  fields?: Record<string, string>;
}
