import { createHash } from 'node:crypto';
import session from 'express-session';
import type pg from 'pg';
import type { Config } from './config';

declare module 'express-session' {
  interface SessionData {
    /** Set once a host signs in. */
    userId?: string;
    /** Anonymous player identity, created on first join. */
    guestId?: string;
  }
}

const hash = (sid: string) => createHash('sha256').update(sid).digest('hex');
const MAX_AGE = 30 * 24 * 60 * 60 * 1000;

export class PgSessionStore extends session.Store {
  private timer: NodeJS.Timeout;

  constructor(private pool: pg.Pool) {
    super();
    this.timer = setInterval(() => void this.prune(), 60 * 60 * 1000);
    this.timer.unref();
  }

  prune() {
    return this.pool.query('DELETE FROM sessions WHERE expires_at < now()').catch((e) => console.error('[session] prune:', e.message));
  }

  stop() {
    clearInterval(this.timer);
  }

  override get(sid: string, cb: (err: unknown, data?: session.SessionData | null) => void) {
    this.pool
      .query<{ session_data: session.SessionData }>('SELECT session_data FROM sessions WHERE id = $1 AND expires_at > now()', [hash(sid)])
      .then((r) => cb(null, r.rows[0]?.session_data ?? null), cb);
  }

  override set(sid: string, data: session.SessionData, cb?: (err?: unknown) => void) {
    const expires = data.cookie.expires ? new Date(data.cookie.expires) : new Date(Date.now() + MAX_AGE);
    this.pool
      .query(
        `INSERT INTO sessions (id, session_data, expires_at) VALUES ($1, $2, $3)
         ON CONFLICT (id) DO UPDATE SET session_data = EXCLUDED.session_data, expires_at = EXCLUDED.expires_at`,
        [hash(sid), JSON.stringify(data), expires],
      )
      .then(() => cb?.(), cb);
  }

  override destroy(sid: string, cb?: (err?: unknown) => void) {
    this.pool.query('DELETE FROM sessions WHERE id = $1', [hash(sid)]).then(() => cb?.(), cb);
  }

  /** Extends the expiry at most once a day, so reads do not turn into writes. */
  override touch(sid: string, data: session.SessionData, cb?: () => void) {
    const expires = data.cookie.expires ? new Date(data.cookie.expires) : new Date(Date.now() + MAX_AGE);
    this.pool
      .query(`UPDATE sessions SET expires_at = $2 WHERE id = $1 AND expires_at < $2::timestamptz - interval '1 day'`, [hash(sid), expires])
      .then(() => cb?.(), () => cb?.());
  }
}

export function createSessionMiddleware(config: Config, store: PgSessionStore) {
  const secure = config.appOrigin.startsWith('https://');
  return session({
    store,
    name: secure ? '__Host-bingo' : 'bingo',
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    rolling: false,
    cookie: { httpOnly: true, secure, sameSite: 'lax', maxAge: MAX_AGE, path: '/' },
  });
}

export const sessionKeyHash = hash;
