import type { CardDto, ChatMessageDto, LeaderboardDto, MyCardDto, RoomDetailDto, RoomDto } from '@dota-bingo/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { getSocket } from './socket';

const FRESH_MS = 2500;

export interface Celebration {
  id: number;
  lines: number[];
}

/**
 * Everything a room screen needs, kept current over the socket.
 * The server is the only source of truth: socket payloads replace cached data, and after any
 * reconnect the four queries are fetched again, so missed events cannot leave the page stale.
 */
export function useRoom(slugOrId: string | undefined) {
  const qc = useQueryClient();
  const detail = useQuery({
    queryKey: ['room', slugOrId],
    queryFn: () => api.get<RoomDetailDto>(`/rooms/${slugOrId}`),
    enabled: !!slugOrId,
    retry: (count, err) => (err as { status?: number }).status !== 404 && count < 2,
  });
  const roomId = detail.data?.room.id;
  const isHost = detail.data?.isHost ?? false;

  const mine = useQuery({ queryKey: ['my-card', roomId], queryFn: () => api.get<MyCardDto>(`/rooms/${roomId}/my-card`), enabled: !!roomId, retry: false });
  const board = useQuery({ queryKey: ['leaderboard', roomId], queryFn: () => api.get<LeaderboardDto>(`/rooms/${roomId}/leaderboard`), enabled: !!roomId });
  const messages = useQuery({ queryKey: ['messages', roomId], queryFn: () => api.get<ChatMessageDto[]>(`/rooms/${roomId}/messages`), enabled: !!roomId });

  const [connected, setConnected] = useState(true);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const [celebration, setCelebration] = useState<Celebration | null>(null);
  const knownLines = useRef<number[] | null>(null);
  const timers = useRef<number[]>([]);

  // Remember which lines the player already had, so only new ones are celebrated.
  const cardLines = mine.data?.card?.lines;
  useEffect(() => {
    if (cardLines && knownLines.current === null) knownLines.current = cardLines;
  }, [cardLines]);

  const later = useCallback((fn: () => void, ms: number) => {
    timers.current.push(window.setTimeout(fn, ms));
  }, []);

  useEffect(() => {
    if (!roomId || !slugOrId) return;
    const socket = getSocket();
    const roomKey = ['room', slugOrId];
    const patchDetail = (fn: (d: RoomDetailDto) => RoomDetailDto) => qc.setQueryData<RoomDetailDto>(roomKey, (d) => d && fn(d));
    let subscribedOnce = false;

    const subscribe = () => {
      setConnected(true);
      socket.emit('room:subscribe', roomId, () => {});
      if (subscribedOnce) {
        // Back after a drop: ask the server what is true now.
        for (const key of ['room', 'my-card', 'leaderboard', 'messages']) void qc.invalidateQueries({ queryKey: [key, key === 'room' ? slugOrId : roomId] });
      }
      subscribedOnce = true;
    };
    const onDisconnect = (reason: string) => {
      setConnected(false);
      // The server ends the connection when the host removes a player.
      if (reason === 'io server disconnect') {
        void qc.invalidateQueries({ queryKey: ['my-card', roomId] });
        socket.connect();
      }
    };

    const onRoom = (room: RoomDto) => {
      patchDetail((d) => ({ ...d, room }));
      if (isHost) void qc.invalidateQueries({ queryKey: roomKey });
    };
    const onRoomReset = (room: RoomDto) => {
      onRoom(room);
      // Opening or reopening the lobby can add or invalidate cards.
      knownLines.current = null;
      void qc.invalidateQueries({ queryKey: ['my-card', roomId] });
      void qc.invalidateQueries({ queryKey: ['leaderboard', roomId] });
      void qc.invalidateQueries({ queryKey: roomKey });
    };
    const setVerified = (eventId: string, verifiedAt: string | null) => {
      patchDetail((d) => ({ ...d, events: d.events.map((e) => (e.id === eventId ? { ...e, verifiedAt, failedAt: null } : e)) }));
    };
    const setFailed = (eventId: string, failedAt: string | null) => {
      patchDetail((d) => ({ ...d, events: d.events.map((e) => (e.id === eventId ? { ...e, failedAt } : e)) }));
    };
    const onFailed = (e: { eventId: string; failedAt: string }) => setFailed(e.eventId, e.failedAt);
    const onUnfailed = (e: { eventId: string }) => setFailed(e.eventId, null);
    const onVerified = (e: { eventId: string; verifiedAt: string }) => {
      setVerified(e.eventId, e.verifiedAt);
      setFresh((s) => new Set(s).add(e.eventId));
      later(() => setFresh((s) => { const n = new Set(s); n.delete(e.eventId); return n; }), FRESH_MS);
    };
    const onUnverified = (e: { eventId: string }) => setVerified(e.eventId, null);
    const onCard = (card: CardDto) => {
      qc.setQueryData<MyCardDto>(['my-card', roomId], (d) => d && { ...d, card });
      const before = knownLines.current ?? [];
      const added = card.lines.filter((l) => !before.includes(l));
      knownLines.current = card.lines;
      if (added.length) {
        const id = Date.now();
        setCelebration({ id, lines: added });
        later(() => setCelebration((c) => (c?.id === id ? null : c)), 3000);
      }
    };
    const onBoard = (l: LeaderboardDto) => qc.setQueryData(['leaderboard', roomId], l);
    const onJoined = (c: { playerCount: number; cardCount: number }) => patchDetail((d) => ({ ...d, room: { ...d.room, ...c } }));
    const onPresence = (p: { onlineCount: number }) => patchDetail((d) => ({ ...d, ...p }));
    const onMessage = (m: ChatMessageDto) =>
      qc.setQueryData<ChatMessageDto[]>(['messages', roomId], (list = []) => (list.some((x) => x.id === m.id) ? list : [...list, m].slice(-200)));
    const onDeleted = (e: { id: string }) => qc.setQueryData<ChatMessageDto[]>(['messages', roomId], (list = []) => list.filter((m) => m.id !== e.id));

    socket.on('connect', subscribe);
    socket.on('disconnect', onDisconnect);
    socket.on('room:updated', onRoomReset);
    socket.on('room:lobby_opened', onRoomReset);
    socket.on('room:started', onRoom);
    socket.on('room:finished', onRoom);
    socket.on('event:verified', onVerified);
    socket.on('event:unverified', onUnverified);
    socket.on('event:failed', onFailed);
    socket.on('event:unfailed', onUnfailed);
    socket.on('card:updated', onCard);
    socket.on('leaderboard:updated', onBoard);
    socket.on('participant:joined', onJoined);
    socket.on('presence:updated', onPresence);
    socket.on('chat:message', onMessage);
    socket.on('chat:deleted', onDeleted);
    if (socket.connected) subscribe();
    else socket.connect();

    const pending = timers.current;
    return () => {
      socket.off('connect', subscribe);
      socket.off('disconnect', onDisconnect);
      socket.off('room:updated', onRoomReset);
      socket.off('room:lobby_opened', onRoomReset);
      socket.off('room:started', onRoom);
      socket.off('room:finished', onRoom);
      socket.off('event:verified', onVerified);
      socket.off('event:unverified', onUnverified);
      socket.off('event:failed', onFailed);
      socket.off('event:unfailed', onUnfailed);
      socket.off('card:updated', onCard);
      socket.off('leaderboard:updated', onBoard);
      socket.off('participant:joined', onJoined);
      socket.off('presence:updated', onPresence);
      socket.off('chat:message', onMessage);
      socket.off('chat:deleted', onDeleted);
      pending.forEach((t) => window.clearTimeout(t));
    };
  }, [roomId, slugOrId, isHost, qc, later]);

  return { detail, mine, board, messages, roomId, connected, fresh, celebration };
}
