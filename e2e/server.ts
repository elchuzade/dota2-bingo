// Starts the whole app for end-to-end tests: a throwaway PostgreSQL, migrations, the event
// library, known host invites, and the production server serving the built web app.
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { createApp } from '../apps/server/src/app';
import { loadConfig } from '../apps/server/src/config';
import { createPool } from '../apps/server/src/db';
import { migrate, seed } from '../apps/server/src/migrations';

const port = Number(process.env.E2E_PORT ?? 4173);
const dbPort = port + 1;
const dir = mkdtempSync(join(tmpdir(), 'dota-bingo-e2e-'));
const db = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port: dbPort, persistent: false, onLog: () => {}, onError: () => {} });
await db.initialise();
await db.start();
await db.createDatabase('bingo_e2e');

const config = loadConfig({
  DATABASE_URL: `postgres://postgres:postgres@localhost:${dbPort}/bingo_e2e`,
  SESSION_SECRET: 'e2e-secret-e2e-secret-e2e-secret-e2e',
  NODE_ENV: 'production',
  APP_ORIGIN: `http://localhost:${port}`,
  PORT: String(port),
  BCRYPT_ROUNDS: '6',
  HOST_CONTACT_EMAIL: 'hosts@example.test',
});
if (!config.webDist) throw new Error('apps/web/dist is missing. Run "npm run build" first.');

const pool = createPool(config);
await migrate(pool);
await seed(pool);
// Invite codes the tests know: e2e-invite-1 (admin), e2e-invite-2, e2e-invite-3.
for (const n of [1, 2, 3]) {
  await pool.query(`INSERT INTO host_invites (code_hash, note, grants_admin, expires_at) VALUES ($1, $2, $3, now() + interval '1 day')`, [
    createHash('sha256').update(`e2e-invite-${n}`).digest('hex'), `e2e ${n}`, n === 1,
  ]);
}

const app = createApp(config, pool, { liquipedia: null });
app.server.listen(port, () => console.log(`e2e app on http://localhost:${port}`));

const stop = async () => {
  await app.close();
  await pool.end();
  await db.stop();
  rmSync(dir, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
