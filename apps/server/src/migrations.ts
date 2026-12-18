import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type pg from 'pg';
import { ROOT } from './config';
import templates from '../../../database/seeds/event-templates.json';

const DIR = resolve(ROOT, 'database/migrations');

/** Applies pending .sql files in name order, each in its own transaction. Safe to run concurrently. */
export async function migrate(pool: pg.Pool, log: (line: string) => void = () => {}): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query(`SELECT pg_advisory_lock(hashtext('dota-bingo:migrate'))`);
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    await client.query('ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY');
    const done = new Set((await client.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    for (const name of readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(name)) continue;
      await client.query('BEGIN');
      try {
        await client.query(readFileSync(join(DIR, name), 'utf8'));
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${name} failed: ${(err as Error).message}`, { cause: err });
      }
      applied.push(name);
      log(`applied ${name}`);
    }
  } finally {
    await client.query(`SELECT pg_advisory_unlock(hashtext('dota-bingo:migrate'))`).catch(() => {});
    client.release();
  }
  return applied;
}

/** Inserts or updates the standard event library. Rooms keep their own copies, so this never changes a room. */
export async function seed(pool: pg.Pool): Promise<number> {
  for (const t of templates) {
    await pool.query(
      `INSERT INTO event_templates (title, description, category, rarity, icon, phase) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (title) DO UPDATE SET description = EXCLUDED.description, category = EXCLUDED.category,
         rarity = EXCLUDED.rarity, icon = EXCLUDED.icon, phase = EXCLUDED.phase`,
      [t.title, t.description, t.category, t.rarity, t.icon, t.phase],
    );
  }
  return templates.length;
}
