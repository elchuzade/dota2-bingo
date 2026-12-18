// A throwaway PostgreSQL for local development, stored in .local-db/. No Docker needed.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { ROOT } from '../config';
import { createPool } from '../db';
import { migrate, seed } from '../migrations';

const port = Number(process.env.LOCAL_DB_PORT ?? 54329);
const dir = resolve(ROOT, '.local-db');
const fresh = !existsSync(resolve(dir, 'PG_VERSION'));
const db = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port, persistent: true, onLog: () => {}, onError: () => {} });

if (fresh) await db.initialise();
await db.start();
if (fresh) await db.createDatabase('dota_bingo');

const url = `postgres://postgres:postgres@localhost:${port}/dota_bingo`;
const pool = createPool({ databaseUrl: url, env: 'development' });
await migrate(pool, (line) => console.log(line));
await seed(pool);
await pool.end();

console.log(`\nLocal PostgreSQL is running. Put this in .env:\n\n  DATABASE_URL=${url}\n\nPress Ctrl+C to stop it.`);
const stop = async () => {
  await db.stop();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
