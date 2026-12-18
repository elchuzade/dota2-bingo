import { CSRF_HEADER, type UserDto } from '@dota-bingo/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createInvite } from '../src/services/auth';
import { ORIGIN, startHarness, type Harness } from './helpers';

let h: Harness;
beforeAll(async () => { h = await startHarness(); });
afterAll(() => h.stop());

const account = (n: string) => ({ username: `user_${n}`, email: `${n}@bingo.test`, password: 'a long enough password' });

describe('host registration', () => {
  it('is impossible without a valid invite', async () => {
    const a = h.agent();
    expect((await a.post('/api/auth/register', { ...account('noinvite'), inviteCode: 'made-up' })).status).toBe(403);
    expect((await a.post('/api/auth/register', account('noinvite2'))).status).toBe(400);
    expect((await a.get('/api/auth/me')).data).toBeNull();
  });

  it('uses an invite exactly once, even under concurrent requests', async () => {
    const invite = await createInvite(h.pool, { note: 'race', createdBy: null });
    const results = await Promise.all(
      ['r1', 'r2', 'r3', 'r4'].map((n) => h.agent().post('/api/auth/register', { ...account(`race_${n}`), inviteCode: invite.code })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 403, 403, 403]);
  });

  it('rejects expired invites, weak passwords and duplicate accounts', async () => {
    const expired = await createInvite(h.pool, { note: null, createdBy: null });
    await h.pool.query(`UPDATE host_invites SET expires_at = now() - interval '1 minute' WHERE id = $1`, [expired.id]);
    expect((await h.agent().post('/api/auth/register', { ...account('expired'), inviteCode: expired.code })).status).toBe(403);

    const invite = await createInvite(h.pool, { note: null, createdBy: null });
    const weak = await h.agent().post('/api/auth/register', { ...account('weak'), password: 'short', inviteCode: invite.code });
    expect(weak.status).toBe(400);
    expect(weak.error?.fields?.password).toBeTruthy();
    const long = await h.agent().post('/api/auth/register', { ...account('long'), password: 'x'.repeat(73), inviteCode: invite.code });
    expect(long.status).toBe(400);

    const first = await h.host();
    const again = await createInvite(h.pool, { note: null, createdBy: null });
    const dup = await h.agent().post('/api/auth/register', { ...account('dup'), email: first.user.email.toUpperCase(), inviteCode: again.code });
    expect(dup.status).toBe(409);
    // A failed registration must not burn the invite.
    expect((await h.agent().post('/api/auth/register', { ...account('dup_ok'), inviteCode: again.code })).status).toBe(201);
  });

  it('stores a bcrypt hash and never returns it', async () => {
    const { user } = await h.host();
    expect(Object.keys(user).sort()).toEqual(['email', 'id', 'isAdmin', 'username']);
    const { rows } = await h.pool.query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
    expect(rows[0].password_hash).toMatch(/^\$2[aby]\$04\$/);
  });
});

describe('sessions', () => {
  it('logs in, issues a new session ID, and logs out', async () => {
    const { user, password } = await h.host();
    const a = h.agent();
    await a.post('/api/rooms/00000000-0000-4000-8000-000000000000/join', { displayName: 'Before' }); // 404, but no cookie either
    expect((await a.post('/api/auth/login', { email: user.email, password: 'wrong password!' })).status).toBe(401);
    expect((await a.post('/api/auth/login', { email: 'nobody@bingo.test', password })).status).toBe(401);

    const ok = await a.post<UserDto>('/api/auth/login', { email: user.email.toUpperCase(), password });
    expect(ok.status).toBe(200);
    const cookie = a.cookie;
    expect((await a.get<UserDto>('/api/auth/me')).data.id).toBe(user.id);

    await a.post('/api/auth/login', { email: user.email, password });
    expect(a.cookie).not.toBe(cookie); // regenerated on login

    const old = h.agent();
    old.cookie = cookie;
    expect((await old.get('/api/auth/me')).data).toBeNull(); // the previous ID is dead

    await a.post('/api/auth/logout');
    expect((await a.get('/api/auth/me')).data).toBeNull();
  });

  it('sets an HTTP-only SameSite cookie and stores only a hash of the session ID', async () => {
    const { user, password } = await h.host();
    const res = await fetch(`${h.base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN, [CSRF_HEADER]: '1' },
      body: JSON.stringify({ email: user.email, password }),
    });
    const cookie = res.headers.getSetCookie()[0]!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Expires=/i);
    const sid = decodeURIComponent(cookie.split(';')[0]!.split('=')[1]!).slice(2).split('.')[0]!;
    const { rows } = await h.pool.query('SELECT id FROM sessions WHERE id = $1', [sid]);
    expect(rows).toHaveLength(0);
  });

  it('marks the cookie Secure when the site runs on https', async () => {
    const secure = await startHarness({ appOrigin: 'https://bingo.test', trustProxy: 1 });
    try {
      const invite = await createInvite(secure.pool, { note: null, createdBy: null });
      const res = await fetch(`${secure.base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://bingo.test', [CSRF_HEADER]: '1', 'X-Forwarded-Proto': 'https' },
        body: JSON.stringify({ ...account(`sec${Date.now().toString(36)}`), inviteCode: invite.code }),
      });
      expect(res.status).toBe(201);
      expect(res.headers.getSetCookie()[0]).toMatch(/^__Host-bingo=.*Secure/i);
    } finally {
      await secure.stop();
    }
  });

  it('changing the password signs out other devices', async () => {
    const { agent, user, password } = await h.host();
    const other = h.agent();
    await other.post('/api/auth/login', { email: user.email, password });
    expect((await agent.post('/api/auth/password', { currentPassword: 'nope nope nope', newPassword: 'another long password' })).status).toBe(400);
    expect((await agent.post('/api/auth/password', { currentPassword: password, newPassword: 'another long password' })).status).toBe(200);
    expect((await agent.get<UserDto>('/api/auth/me')).data.id).toBe(user.id);
    expect((await other.get('/api/auth/me')).data).toBeNull();
    expect((await h.agent().post('/api/auth/login', { email: user.email, password })).status).toBe(401);
  });
});

describe('request forgery protection', () => {
  it('blocks state-changing requests from other origins or without the custom header', async () => {
    const { agent } = await h.host();
    const body = { name: 'Forged room', teamA: 'A', teamB: 'B' };
    for (const headers of [{ Origin: 'https://evil.example', [CSRF_HEADER]: '1' }, { Origin: ORIGIN }, { [CSRF_HEADER]: '1' }] as Record<string, string>[]) {
      const forged = h.agent(headers);
      forged.cookie = agent.cookie;
      expect((await forged.post('/api/rooms', body)).status).toBe(403);
    }
    expect((await agent.post('/api/rooms', body)).status).toBe(201);
  });

  it('sends security headers and no CORS permission', async () => {
    const res = await fetch(`${h.base}/api/config`, { headers: { Origin: 'https://evil.example' } });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-powered-by')).toBeNull();
  });
});

describe('invites', () => {
  it('only admins can create and list them', async () => {
    const admin = await h.host(true);
    const normal = await h.host();
    expect((await normal.agent.post('/api/admin/invites', {})).status).toBe(403);
    expect((await h.agent().get('/api/admin/invites')).status).toBe(401);
    const created = await admin.agent.post<{ code: string; url: string }>('/api/admin/invites', { note: 'For a streamer' });
    expect(created.status).toBe(201);
    expect(created.data.url).toBe(`${ORIGIN}/register?invite=${created.data.code}`);
    expect((await h.agent().get<{ valid: boolean }>(`/api/auth/invite/${created.data.code}`)).data.valid).toBe(true);
    const { rows } = await h.pool.query('SELECT code_hash FROM host_invites WHERE code_hash = $1', [created.data.code]);
    expect(rows).toHaveLength(0); // the code itself is not stored
  });
});

describe('rate limiting', () => {
  it('limits login attempts per address', async () => {
    const limited = await startHarness({ rateLimits: true });
    try {
      const a = limited.agent();
      const statuses: number[] = [];
      for (let i = 0; i < 22; i++) statuses.push((await a.post('/api/auth/login', { email: 'x@bingo.test', password: 'guess number one' })).status);
      expect(statuses.slice(0, 20).every((s) => s === 401)).toBe(true);
      expect(statuses.slice(20)).toEqual([429, 429]);
    } finally {
      await limited.stop();
    }
  });
});
