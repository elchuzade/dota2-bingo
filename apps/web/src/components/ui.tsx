import type { RoomStatus } from '@dota-bingo/shared';
import { Check, Copy, Loader2, X } from 'lucide-react';
import { useEffect, useId, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router';
import { useCopy } from '../lib/hooks';

const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ');
export { cx };

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-gold text-bg hover:bg-[#d4b170] font-semibold',
  secondary: 'border border-line bg-raised text-ink hover:border-muted',
  ghost: 'text-muted hover:bg-raised hover:text-ink',
  danger: 'border border-danger/60 text-[#e0968d] hover:bg-danger/15',
};
const SIZES = { sm: 'h-8 px-2.5 text-[13px] gap-1.5', md: 'h-10 px-4 gap-2', lg: 'h-12 px-6 text-base gap-2' };

const buttonClass = (variant: Variant, size: keyof typeof SIZES, extra?: string) =>
  cx('inline-flex shrink-0 items-center justify-center rounded whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50', VARIANTS[variant], SIZES[size], extra);

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: keyof typeof SIZES;
  busy?: boolean;
}

export function Button({ variant = 'secondary', size = 'md', busy, className, children, disabled, ...rest }: ButtonProps) {
  return (
    <button type="button" {...rest} disabled={disabled || busy} className={buttonClass(variant, size, className)}>
      {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

export function ButtonLink({ variant = 'secondary', size = 'md', className, ...rest }: LinkProps & { variant?: Variant; size?: keyof typeof SIZES }) {
  return <Link {...rest} className={buttonClass(variant, size, className)} />;
}

export function CopyButton({ text, label, size = 'md', variant = 'secondary' }: { text: string; label: string; size?: keyof typeof SIZES; variant?: Variant }) {
  const [copied, copy] = useCopy();
  return (
    <Button size={size} variant={variant} onClick={() => copy(text)}>
      {copied ? <Check className="size-4 text-[#8fc0a3]" aria-hidden /> : <Copy className="size-4" aria-hidden />}
      <span aria-live="polite">{copied ? 'Copied' : label}</span>
    </Button>
  );
}

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string;
  hint?: string;
}

export function Field({ label, error, hint, className, ...rest }: FieldProps) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="label mb-1.5 block">
        {label}
        {!rest.required && <span className="ml-1.5 font-sans font-normal tracking-normal normal-case opacity-70">optional</span>}
      </label>
      <input id={id} {...rest} aria-invalid={!!error} aria-describedby={error || hint ? `${id}-note` : undefined} className={cx('input', error && 'border-danger')} />
      {(error || hint) && (
        <p id={`${id}-note`} className={cx('mt-1 text-[13px]', error ? 'text-[#e0968d]' : 'text-muted')}>{error ?? hint}</p>
      )}
    </div>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  if (!children) return null;
  return <p role="alert" className="rounded border border-danger/50 bg-danger/10 px-3 py-2 text-[14px] text-[#eaa79f]">{children}</p>;
}

const STATUS: Record<RoomStatus, { label: string; className: string }> = {
  DRAFT: { label: 'Draft', className: 'border-line text-muted' },
  LOBBY: { label: 'Lobby open', className: 'border-gold/60 text-gold' },
  LIVE: { label: 'Live', className: 'border-[#6fa386] text-[#9fd0b3]' },
  FINISHED: { label: 'Finished', className: 'border-line text-muted' },
};

export function StatusBadge({ status }: { status: RoomStatus }) {
  const s = STATUS[status];
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-sm border px-1.5 py-0.5 font-condensed text-[12px] font-semibold tracking-[0.12em] uppercase', s.className)}>
      {status === 'LIVE' && <span className="size-1.5 animate-pulse rounded-full bg-[#9fd0b3]" aria-hidden />}
      {s.label}
    </span>
  );
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-muted" role="status">
      <Loader2 className="size-5 animate-spin" aria-hidden />
      <span>{label}…</span>
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-md border border-dashed border-line px-6 py-10 text-center">
      <p className="font-display text-lg">{title}</p>
      {children && <div className="mx-auto mt-2 max-w-md text-muted">{children}</div>}
    </div>
  );
}

/** A modal built on <dialog>: focus trapping, Escape and the backdrop come from the browser. */
export function Dialog({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className="m-auto w-[min(92vw,28rem)] rounded-md border border-line bg-surface p-0 text-ink backdrop:bg-black/70"
    >
      <div className="p-5">
        <div className="mb-3 flex items-start justify-between gap-4">
          <h2 className="text-xl">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-muted hover:bg-raised hover:text-ink">
            <X className="size-5" aria-hidden />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function PageHeader({ title, kicker, children }: { title: string; kicker?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        {kicker && <div className="label mb-1">{kicker}</div>}
        <h1 className="text-[28px] leading-tight sm:text-[34px]">{title}</h1>
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}
