import type { InviteDto, UserDto } from '@dota-bingo/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';
import { Page } from '../components/Layout';
import { Button, CopyButton, Empty, ErrorNote, Field, PageHeader, Spinner } from '../components/ui';
import { api, errorMessage, fieldErrors } from '../lib/api';
import { dateTime } from '../lib/format';
import { useConfig, useMe, useTitle } from '../lib/hooks';
import { refreshSocketSession } from '../lib/socket';

function BecomeHost() {
  const { data: config } = useConfig();
  return (
    <p className="text-muted">
      Hosting is by invitation.{' '}
      {config?.hostContactEmail
        ? <>To become a host, write to <a className="link" href={`mailto:${config.hostContactEmail}?subject=${encodeURIComponent('Dota2 Bingo host access')}`}>{config.hostContactEmail}</a> and say where you stream.</>
        : 'Ask the site owner for an invite link.'}
      {' '}Players never need an account.
    </p>
  );
}

/** Sends signed-out visitors to the login page and brings them back afterwards. */
export function RequireHost({ children }: { children: ReactNode }) {
  const me = useMe();
  const location = useLocation();
  if (me.isPending) return <Spinner />;
  if (!me.data) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return children;
}

const safeNext = (next: string | null) => (next && next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard');

export function LoginPage() {
  useTitle('Host sign in');
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const me = useMe();
  const [form, setForm] = useState({ email: '', password: '' });
  const login = useMutation({
    mutationFn: () => api.post<UserDto>('/auth/login', form),
    onSuccess: (user) => {
      qc.setQueryData(['me'], user);
      refreshSocketSession();
      void navigate(safeNext(params.get('next')), { replace: true });
    },
  });
  if (me.data) return <Navigate to={safeNext(params.get('next'))} replace />;
  const submit = (e: FormEvent) => { e.preventDefault(); login.mutate(); };

  return (
    <Page narrow>
      <div className="mx-auto max-w-sm">
        <PageHeader title="Host sign in" />
        <form onSubmit={submit} className="space-y-4">
          <Field label="Email" type="email" required autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          <Field label="Password" type="password" required autoComplete="current-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          <ErrorNote>{login.isError && errorMessage(login.error)}</ErrorNote>
          <Button type="submit" variant="primary" busy={login.isPending} className="w-full">Sign in</Button>
        </form>
        <div className="mt-8 border-t border-line pt-5 text-[14px]">
          <p className="mb-1 font-semibold">Not a host yet?</p>
          <BecomeHost />
          <p className="mt-3 text-muted">Here to play? <Link className="link" to="/rooms">Find a live room</Link>.</p>
        </div>
      </div>
    </Page>
  );
}

export function RegisterPage() {
  useTitle('Create a host account');
  const [params] = useSearchParams();
  const code = params.get('invite') ?? '';
  const qc = useQueryClient();
  const navigate = useNavigate();
  const invite = useQuery({ queryKey: ['invite', code], queryFn: () => api.get<{ valid: boolean }>(`/auth/invite/${encodeURIComponent(code)}`), enabled: !!code, retry: false });
  const [form, setForm] = useState({ username: '', email: '', password: '' });
  const register = useMutation({
    mutationFn: () => api.post<UserDto>('/auth/register', { ...form, inviteCode: code }),
    onSuccess: (user) => {
      qc.setQueryData(['me'], user);
      refreshSocketSession();
      void navigate('/dashboard', { replace: true });
    },
  });
  const errors = fieldErrors(register.error);
  const submit = (e: FormEvent) => { e.preventDefault(); register.mutate(); };

  if (code && invite.isPending) return <Spinner label="Checking your invite" />;
  if (!code || !invite.data?.valid) {
    return (
      <Page narrow>
        <div className="mx-auto max-w-md">
          <PageHeader title="Become a host" />
          {code && <div className="mb-4"><ErrorNote>This invite link has been used or has expired.</ErrorNote></div>}
          <BecomeHost />
          <p className="mt-4 text-[14px] text-muted">Already have an account? <Link className="link" to="/login">Sign in</Link>.</p>
        </div>
      </Page>
    );
  }
  return (
    <Page narrow>
      <div className="mx-auto max-w-sm">
        <PageHeader title="Create your host account" kicker="You are invited" />
        <form onSubmit={submit} className="space-y-4">
          <Field label="Username" required autoComplete="username" value={form.username} error={errors.username} hint="Shown publicly as the host of your rooms."
            onChange={(e) => setForm({ ...form, username: e.target.value })} />
          <Field label="Email" type="email" required autoComplete="email" value={form.email} error={errors.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          <Field label="Password" type="password" required autoComplete="new-password" minLength={10} maxLength={72} value={form.password} error={errors.password} hint="At least 10 characters."
            onChange={(e) => setForm({ ...form, password: e.target.value })} />
          <ErrorNote>{register.isError && !Object.keys(errors).length && errorMessage(register.error)}</ErrorNote>
          <Button type="submit" variant="primary" busy={register.isPending} className="w-full">Create account</Button>
        </form>
      </div>
    </Page>
  );
}

function Invites() {
  const qc = useQueryClient();
  const invites = useQuery({ queryKey: ['invites'], queryFn: () => api.get<InviteDto[]>('/admin/invites') });
  const [note, setNote] = useState('');
  const create = useMutation({
    mutationFn: () => api.post<{ url: string }>('/admin/invites', { note: note || null }),
    onSuccess: () => { setNote(''); void qc.invalidateQueries({ queryKey: ['invites'] }); },
  });
  return (
    <section className="panel p-5">
      <h2 className="text-xl">Host invites</h2>
      <p className="mt-1 text-[14px] text-muted">Each link creates one host account and expires after 14 days. Send it to the person who asked.</p>
      <form className="mt-4 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
        <Field className="min-w-48 flex-1" label="Note" placeholder="Who is this for?" maxLength={100} value={note} onChange={(e) => setNote(e.target.value)} />
        <Button type="submit" variant="primary" busy={create.isPending}>Create invite link</Button>
      </form>
      {create.data && (
        <div className="mt-3 rounded border border-gold/50 bg-gold/10 p-3">
          <p className="text-[13px] text-[#e6cf9c]">Copy this link now. It is shown only once.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-bg px-2 py-1.5 text-[13px]">{create.data.url}</code>
            <CopyButton size="sm" text={create.data.url} label="Copy" />
          </div>
        </div>
      )}
      <div className="mt-3"><ErrorNote>{create.isError && errorMessage(create.error)}</ErrorNote></div>
      {invites.data && invites.data.length > 0 && (
        <ul className="mt-4 divide-y divide-line/60 text-[14px]">
          {invites.data.map((i) => {
            const expired = !i.usedBy && Date.parse(i.expiresAt) < Date.now();
            return (
              <li key={i.id} className="flex flex-wrap justify-between gap-x-4 py-2">
                <span>{i.note ?? <span className="text-muted">No note</span>}</span>
                <span className="text-muted">{i.usedBy ? <>used by <span className="text-ink">{i.usedBy}</span></> : expired ? 'expired' : `open until ${dateTime(i.expiresAt)}`}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function SettingsPage() {
  useTitle('Settings');
  const { data: me } = useMe();
  const [form, setForm] = useState({ currentPassword: '', newPassword: '' });
  const change = useMutation({
    mutationFn: () => api.post('/auth/password', form),
    onSuccess: () => setForm({ currentPassword: '', newPassword: '' }),
  });
  const errors = fieldErrors(change.error);
  if (!me) return <Empty title="Not signed in" />;
  return (
    <Page narrow>
      <PageHeader title="Settings" kicker={me.username} />
      <div className="space-y-6">
        <section className="panel p-5">
          <h2 className="text-xl">Account</h2>
          <p className="mt-1 text-[14px] text-muted">Signed in as <span className="text-ink">{me.email}</span>. Your public host page is <Link className="link" to={`/host/${me.username}`}>/host/{me.username}</Link>.</p>
          <form className="mt-4 max-w-sm space-y-4" onSubmit={(e) => { e.preventDefault(); change.mutate(); }}>
            <Field label="Current password" type="password" required autoComplete="current-password" value={form.currentPassword} error={errors.currentPassword}
              onChange={(e) => setForm({ ...form, currentPassword: e.target.value })} />
            <Field label="New password" type="password" required autoComplete="new-password" minLength={10} maxLength={72} value={form.newPassword} error={errors.newPassword}
              hint="At least 10 characters. Other devices are signed out." onChange={(e) => setForm({ ...form, newPassword: e.target.value })} />
            <ErrorNote>{change.isError && !Object.keys(errors).length && errorMessage(change.error)}</ErrorNote>
            {change.isSuccess && <p role="status" className="text-[14px] text-[#9fd0b3]">Password changed.</p>}
            <Button type="submit" busy={change.isPending}>Change password</Button>
          </form>
        </section>
        {me.isAdmin && <Invites />}
      </div>
    </Page>
  );
}
