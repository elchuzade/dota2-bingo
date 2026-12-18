import pg from 'pg';
import type { Config } from './config';

// DATE columns stay 'YYYY-MM-DD' strings; a JS Date would shift them by the server's time zone.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

export type Db = pg.Pool | pg.PoolClient;

export function createPool(config: Pick<Config, 'databaseUrl' | 'databaseCaCert' | 'env'>): pg.Pool {
  // TLS is decided here, not by sslmode in the URL: node-postgres treats sslmode=require
  // as "encrypt but do not verify", which we never want to fall into by accident.
  const url = new URL(config.databaseUrl);
  for (const key of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert']) url.searchParams.delete(key);
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname);

  let ssl: pg.PoolConfig['ssl'] = false;
  if (config.databaseCaCert) ssl = { ca: config.databaseCaCert, rejectUnauthorized: true };
  else if (!local) ssl = { rejectUnauthorized: true };

  const pool = new pg.Pool({
    connectionString: url.toString(),
    ssl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 15_000,
  });
  pool.on('error', (err) => console.error('[db] idle client error:', err.message));
  return pool;
}

export async function tx<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export const isUniqueViolation = (err: unknown, constraint?: string): boolean =>
  err instanceof pg.DatabaseError && err.code === '23505' && (!constraint || err.constraint === constraint);

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
