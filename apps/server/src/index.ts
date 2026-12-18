import { createApp } from './app';
import { loadConfig, loadEnvFile } from './config';
import { createPool } from './db';

loadEnvFile();
const config = loadConfig();
const pool = createPool(config);
const app = createApp(config, pool);

app.server.listen(config.port, () => {
  console.log(`[server] listening on :${config.port} (${config.env}), origin ${config.appOrigin}`);
  if (!config.liquipediaUserAgent) console.log('[server] LIQUIPEDIA_USER_AGENT is not set: tournament sync is off');
  if (config.env === 'production' && !config.webDist) console.warn('[server] apps/web/dist not found: serving the API only');
});

let closing = false;
const shutdown = async (signal: string) => {
  if (closing) return;
  closing = true;
  console.log(`[server] ${signal}: shutting down`);
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
