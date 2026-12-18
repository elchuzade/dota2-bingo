import { loadConfig, loadEnvFile } from '../config';
import { createPool } from '../db';
import { migrate } from '../migrations';

loadEnvFile();
const pool = createPool(loadConfig({ SESSION_SECRET: 'x'.repeat(32), ...process.env }));
const applied = await migrate(pool, (line) => console.log(line));
console.log(applied.length ? `Done: ${applied.length} migration(s) applied.` : 'Already up to date.');
await pool.end();
