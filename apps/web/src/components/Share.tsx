import type { CardDto, RoomDto, RoomEventDto } from '@dota-bingo/shared';
import { toPng } from 'html-to-image';
import { Download, ShieldCheck } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { cardUrl, matchTitle, plural, shareTexts, xIntent } from '../lib/format';
import { BingoCard } from './BingoCard';
import { Logo } from './Layout';
import { Button, CopyButton, ErrorNote } from './ui';

interface Props {
  card: CardDto;
  room: RoomDto;
  events: RoomEventDto[];
  displayName: string;
}

const W = 1080;
const H = 1350;

/** The picture players download: a fixed 1080 × 1350 portrait, laid out in plain pixels. */
function ExportCard({ card, room, events, displayName }: Props) {
  const map = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);
  const final = room.status === 'FINISHED';
  const stat = (value: string | number, label: string) => (
    <div style={{ flex: 1, textAlign: 'center' }}>
      <div className="font-display" style={{ fontSize: 60, lineHeight: 1, color: '#C6A15B' }}>{value}</div>
      <div className="font-condensed" style={{ fontSize: 22, letterSpacing: '0.16em', textTransform: 'uppercase', color: '#929B9D', marginTop: 8 }}>{label}</div>
    </div>
  );
  return (
    <div style={{ width: W, height: H, background: '#141719', color: '#E8E5DD', padding: '56px 64px', display: 'flex', flexDirection: 'column', boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, color: '#C6A15B' }}>
          <Logo className="size-11" />
          <span className="font-display" style={{ fontSize: 34, letterSpacing: '0.08em', color: '#E8E5DD' }}>DOTA2 <span style={{ color: '#C6A15B' }}>BINGO</span></span>
        </div>
        <div className="font-condensed" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 22, letterSpacing: '0.14em', textTransform: 'uppercase', color: '#9FD0B3', border: '1px solid #456B55', padding: '6px 14px', borderRadius: 4 }}>
          <ShieldCheck style={{ width: 24, height: 24 }} />
          {final ? 'Host-verified' : 'In progress'}
        </div>
      </div>

      <div style={{ marginTop: 36 }}>
        {room.tournamentName && <div className="font-condensed" style={{ fontSize: 24, letterSpacing: '0.14em', textTransform: 'uppercase', color: '#929B9D' }}>{room.tournamentName}</div>}
        <div className="font-display" style={{ fontSize: 52, lineHeight: 1.1, marginTop: 6 }}>{matchTitle(room)}</div>
        <div style={{ fontSize: 28, color: '#929B9D', marginTop: 8 }}>
          <span style={{ color: '#E8E5DD', fontWeight: 600 }}>{displayName}</span>'s card{room.matchNumber > 1 ? ` · Game ${room.matchNumber}` : ''}
        </div>
      </div>

      <div style={{ margin: '38px auto 0', padding: 9 }}>
        <BingoCard layout={card.layout} events={map} lines={card.lines} exportSize={780} />
      </div>

      <div style={{ display: 'flex', marginTop: 'auto', paddingTop: 30 }}>
        {stat(card.score, 'Points')}
        {stat(card.bingoCount, card.bingoCount === 1 ? 'Bingo line' : 'Bingo lines')}
        {stat(`#${card.rank}`, `of ${plural(card.totalPlayers, 'player')}`)}
      </div>
      <div className="font-condensed" style={{ marginTop: 30, paddingTop: 20, borderTop: '1px solid #343B3E', display: 'flex', justifyContent: 'space-between', fontSize: 22, letterSpacing: '0.06em', color: '#929B9D' }}>
        <span>Verify: {cardUrl(card.publicId).replace(/^https?:\/\//, '')}</span>
        <span>Unofficial fan project</span>
      </div>
    </div>
  );
}

export function ShareBar(props: Props) {
  const { card, room } = props;
  const node = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const texts = shareTexts(card, room);

  const download = async () => {
    if (!node.current) return;
    setBusy(true);
    setError(null);
    try {
      await document.fonts.ready;
      const url = await toPng(node.current, { width: W, height: H, pixelRatio: 1, cacheBust: true });
      const a = document.createElement('a');
      a.href = url;
      a.download = `dota2-bingo-${card.publicId}.png`;
      a.click();
    } catch {
      setError('Could not create the image in this browser. A screenshot works too.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" busy={busy} onClick={() => void download()}><Download className="size-4" aria-hidden />Download card</Button>
        <a className="inline-flex h-10 items-center gap-2 rounded border border-line bg-raised px-4 hover:border-muted" href={xIntent(texts.x)} target="_blank" rel="noreferrer">
          <svg viewBox="0 0 24 24" className="size-3.5 fill-current" aria-hidden><path d="M18.9 1.2h3.7l-8 9.2 9.4 12.4h-7.4l-5.8-7.6-6.6 7.6H.5l8.6-9.8L0 1.2h7.6l5.2 6.9zm-1.3 19.4h2L6.5 3.2H4.3z" /></svg>
          Share on X
        </a>
        <CopyButton text={texts.twitch} label="Copy for Twitch chat" />
        <CopyButton text={cardUrl(card.publicId)} label="Copy result link" />
      </div>
      <ErrorNote>{error}</ErrorNote>
      {/* Rendered off screen at full size; html-to-image reads it from here. */}
      <div aria-hidden style={{ position: 'fixed', left: -99999, top: 0, pointerEvents: 'none' }}>
        <div ref={node}><ExportCard {...props} /></div>
      </div>
    </div>
  );
}
