import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LogOut } from 'lucide-react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router';
import { api } from '../lib/api';
import { useMe } from '../lib/hooks';
import { refreshSocketSession } from '../lib/socket';
import { cx } from './ui';

export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <path d="M16 3 29 16 16 29 3 16Z" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M16 10.5 21.5 16 16 21.5 10.5 16Z" fill="currentColor" />
    </svg>
  );
}

const navClass = ({ isActive }: { isActive: boolean }) =>
  cx('rounded px-2.5 py-1.5 text-[14px] whitespace-nowrap transition-colors', isActive ? 'text-ink' : 'text-muted hover:text-ink');

export function Layout() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const logout = useMutation({
    mutationFn: () => api.post('/auth/logout'),
    onSuccess: async () => {
      qc.setQueryData(['me'], null);
      refreshSocketSession();
      await navigate('/');
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' && q.queryKey[0] !== 'config' });
    },
  });

  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-gold focus:px-3 focus:py-2 focus:text-bg">
        Skip to content
      </a>
      <header className="border-b border-line">
        <div className="mx-auto flex h-14 max-w-[1400px] items-center gap-2 px-4">
          <Link to="/" aria-label="Dota2 Bingo home" className="mr-2 flex shrink-0 items-center gap-2.5 rounded text-gold">
            <Logo className="size-6" />
            <span className={cx('font-display text-[18px] tracking-[0.08em] whitespace-nowrap text-ink', me && 'hidden sm:inline')}>DOTA2 <span className="text-gold">BINGO</span></span>
          </Link>
          <nav className="flex min-w-0 flex-1 items-center" aria-label="Main">
            <NavLink to="/rooms" className={navClass}>Rooms</NavLink>
            {me && <NavLink to="/dashboard" className={navClass}>Host studio</NavLink>}
          </nav>
          {me ? (
            <div className="flex min-w-0 items-center">
              <NavLink to="/dashboard/settings" className={(a) => cx(navClass(a), 'max-w-[9rem] truncate')}>{me.username}</NavLink>
              <button type="button" onClick={() => logout.mutate()} aria-label="Sign out" className="flex shrink-0 items-center rounded px-2.5 py-1.5 text-[14px] whitespace-nowrap text-muted hover:text-ink">
                <LogOut className="size-4 sm:hidden" aria-hidden />
                <span className="hidden sm:inline">Sign out</span>
              </button>
            </div>
          ) : (
            <NavLink to="/login" className={navClass}>Host sign in</NavLink>
          )}
        </div>
      </header>
      <main id="main" className="flex-1">
        <Outlet />
      </main>
      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-x-6 gap-y-1 px-4 py-4 text-[13px] text-muted">
          <p>Dota2 Bingo is an unofficial fan project, not affiliated with Valve. Free to play, no prizes.</p>
          <p>
            Tournament data from{' '}
            <a className="link" href="https://liquipedia.net/dota2" target="_blank" rel="noreferrer">Liquipedia</a>, CC BY-SA 3.0.
          </p>
        </div>
      </footer>
    </div>
  );
}

export const Page = ({ children, narrow }: { children: React.ReactNode; narrow?: boolean }) => (
  <div className={cx('mx-auto px-4 py-8', narrow ? 'max-w-3xl' : 'max-w-[1100px]')}>{children}</div>
);
