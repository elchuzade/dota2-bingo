import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import type { TestProject } from 'vitest/node';
import { createPool } from '../src/db';
import { migrate, seed } from '../src/migrations';

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

/** Starts a real PostgreSQL in a temp folder, migrates and seeds it. Set TEST_DATABASE_URL to use your own. */
export default async function setup(project: TestProject) {
  let url = process.env.TEST_DATABASE_URL;
  let stop = async () => {};
  if (!url) {
    const dir = mkdtempSync(join(tmpdir(), 'dota-bingo-pg-'));
    const port = await freePort();
    const db = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port, persistent: false, onLog: () => {}, onError: () => {} });
    await db.initialise();
    await db.start();
    await db.createDatabase('bingo_test');
    url = `postgres://postgres:postgres@localhost:${port}/bingo_test`;
    stop = async () => {
      await db.stop();
      rmSync(dir, { recursive: true, force: true });
    };
  }
  const pool = createPool({ databaseUrl: url, env: 'test' });
  await migrate(pool);
  await seed(pool);
  await pool.end();
  project.provide('databaseUrl', url);
  return stop;
}

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}
