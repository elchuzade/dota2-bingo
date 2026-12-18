import { CHAT_MAX_LENGTH, QUICK_REACTIONS, type ChatMessageDto, type RoomDto } from '@dota-bingo/shared';
import { useMutation } from '@tanstack/react-query';
import { Megaphone, Send, Trash2, Trophy, VolumeX, UserX } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../lib/api';
import { clockTime } from '../lib/format';
import { cx } from './ui';

interface Props {
  room: RoomDto;
  messages: ChatMessageDto[];
  /** Why the viewer cannot write, or null when they can. */
  blocked: string | null;
  isHost?: boolean;
  className?: string;
}

/**
 * Message text is always rendered as a React text node, so markup in a message shows up as
 * the characters that were typed. Links are deliberately not made clickable.
 */
function Message({ m, isHost, roomId }: { m: ChatMessageDto; isHost?: boolean; roomId: string }) {
  const remove = useMutation({ mutationFn: () => api.del(`/rooms/${roomId}/messages/${m.id}`) });
  const moderate = useMutation({ mutationFn: (action: 'mute' | 'ban') => api.post(`/rooms/${roomId}/participants/${m.participantId}/${action}`) });
  const time = <time dateTime={m.createdAt} className="tabular shrink-0 text-[11px] text-muted/70">{clockTime(m.createdAt)}</time>;

  if (m.type === 'system' || m.type === 'bingo') {
    return (
      <li className={cx('flex items-start gap-2 rounded px-2 py-1 text-[13px]', m.type === 'bingo' ? 'bg-gold/10 text-[#e6cf9c]' : 'text-muted')}>
        {m.type === 'bingo' && <Trophy className="mt-0.5 size-3.5 shrink-0 text-gold" aria-hidden />}
        <span className="min-w-0 flex-1 break-words">{m.content}</span>
        {time}
      </li>
    );
  }
  const announcement = m.type === 'announcement' || (m.type === 'reaction' && !m.participantId);
  return (
    <li className={cx('group flex items-start gap-2 rounded px-2 py-1 text-[14px]', m.type === 'announcement' && 'border-l-2 border-gold bg-raised')}>
      <p className="min-w-0 flex-1 break-words">
        <span className={cx('mr-1.5 font-semibold', announcement ? 'text-gold' : 'text-ink')}>
          {m.type === 'announcement' && <Megaphone className="mr-1 inline size-3.5 -translate-y-px" aria-label="Host announcement" />}
          {m.author ?? 'Unknown'}
        </span>
        {m.type === 'reaction'
          ? <span className="rounded-sm border border-line bg-raised px-1.5 py-px font-condensed font-semibold tracking-wide">{m.content}</span>
          : <span className="text-ink/90">{m.content}</span>}
      </p>
      {isHost && (
        <span className="flex shrink-0 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          {m.participantId && (
            <>
              <IconButton label={`Mute ${m.author}`} onClick={() => moderate.mutate('mute')}><VolumeX className="size-3.5" /></IconButton>
              <IconButton label={`Remove ${m.author} from the room`} onClick={() => window.confirm(`Remove ${m.author} from this room? Their card leaves the leaderboard.`) && moderate.mutate('ban')}><UserX className="size-3.5" /></IconButton>
            </>
          )}
          <IconButton label="Delete message" onClick={() => remove.mutate()}><Trash2 className="size-3.5" /></IconButton>
        </span>
      )}
      {time}
    </li>
  );
}

const IconButton = ({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) => (
  <button type="button" title={label} aria-label={label} onClick={onClick} className="rounded p-1 text-muted hover:bg-line hover:text-ink">{children}</button>
);

export function Chat({ room, messages, blocked, isHost, className }: Props) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const pinned = useRef(true);

  const send = useMutation({
    mutationFn: (body: { content: string } | { reaction: string }) => api.post(`/rooms/${room.id}/messages`, body),
    onSuccess: () => setError(null),
    onError: (e) => setError(errorMessage(e)),
  });

  // Follow new messages only while the reader is at the bottom.
  useEffect(() => {
    const el = list.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const content = text.trim();
    if (!content || send.isPending) return;
    setText('');
    send.mutate({ content });
  };

  return (
    <section className={cx('flex min-h-0 flex-col', className)} aria-label="Chat">
      <ul
        ref={list}
        onScroll={(e) => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
        className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2"
        aria-live="polite"
        aria-relevant="additions"
      >
        {messages.length === 0 && <li className="px-2 py-6 text-center text-[13px] text-muted">No messages yet.</li>}
        {messages.map((m) => <Message key={m.id} m={m} isHost={isHost} roomId={room.id} />)}
      </ul>
      <div className="border-t border-line p-2">
        {blocked ? (
          <p className="px-1 py-2 text-center text-[13px] text-muted">{blocked}</p>
        ) : (
          <>
            <div className="mb-2 flex flex-wrap gap-1" role="group" aria-label="Quick reactions">
              {QUICK_REACTIONS.map((r) => (
                <button key={r} type="button" disabled={send.isPending} onClick={() => send.mutate({ reaction: r })}
                  className="rounded-sm border border-line bg-raised px-2 py-0.5 font-condensed text-[13px] font-semibold tracking-wide text-ink/90 hover:border-gold hover:text-gold disabled:opacity-50">
                  {r}
                </button>
              ))}
            </div>
            <form onSubmit={submit} className="flex gap-2">
              <label className="sr-only" htmlFor="chat-input">Message</label>
              <input id="chat-input" className="input h-9 py-1 text-[14px]" value={text} maxLength={CHAT_MAX_LENGTH} autoComplete="off"
                placeholder={isHost ? 'Announce to the room' : 'Say something'} onChange={(e) => setText(e.target.value)} />
              <button type="submit" disabled={!text.trim() || send.isPending} aria-label="Send" className="flex size-9 shrink-0 items-center justify-center rounded bg-raised text-ink hover:text-gold disabled:opacity-40">
                <Send className="size-4" aria-hidden />
              </button>
            </form>
            {error && <p role="alert" className="mt-1 px-1 text-[12px] text-[#e0968d]">{error}</p>}
          </>
        )}
      </div>
    </section>
  );
}
