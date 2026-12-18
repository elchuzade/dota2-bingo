// Creates a single-use host invite link.
//   npm run invite                  a normal host
//   npm run invite -- --admin       a host who can also create invites (use this for the first account)
//   npm run invite -- --note "Streamer name"
import { loadConfig, loadEnvFile } from '../config';
import { createPool } from '../db';
import { createInvite } from '../services/auth';

loadEnvFile();
const config = loadConfig({ SESSION_SECRET: 'x'.repeat(32), ...process.env });
const args = process.argv.slice(2);
const noteAt = args.indexOf('--note');
const pool = createPool(config);
const invite = await createInvite(pool, {
  note: noteAt >= 0 ? (args[noteAt + 1] ?? null) : null,
  createdBy: null,
  grantsAdmin: args.includes('--admin'),
});
console.log(`${config.appOrigin}/register?invite=${invite.code}`);
console.log(`Single use. Expires ${invite.expiresAt}.${args.includes('--admin') ? ' Grants admin rights.' : ''}`);
await pool.end();
