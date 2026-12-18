import { loadConfig, loadEnvFile } from '../config';
import { createPool } from '../db';
import { seed } from '../migrations';

loadEnvFile();
const pool = createPool(loadConfig({ SESSION_SECRET: 'x'.repeat(32), ...process.env }));
console.log(`Event library: ${await seed(pool)} events in place.`);
await pool.end();
