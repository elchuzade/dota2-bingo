import { createServer, type Server as HttpServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CSRF_HEADER } from '@dota-bingo/shared';
import express, { type ErrorRequestHandler, type Express, type RequestHandler } from 'express';
import helmet from 'helmet';
import type pg from 'pg';
import type { Config } from './config';
import { AppError, forbidden } from './errors';
import { LiquipediaClient } from './liquipedia/client';
import { Realtime } from './realtime';
import { createRouter } from './routes';
import { startTournamentSync } from './services/tournaments';
import { createSessionMiddleware, PgSessionStore } from './session';

export interface App {
  app: Express;
  server: HttpServer;
  realtime: Realtime;
  close: () => Promise<void>;
}

/**
 * CSRF defence for cookie-authenticated requests, on top of SameSite=Lax:
 * the browser-set Origin must be ours, and a header that plain forms cannot send must be present.
 */
const csrf = (appOrigin: string): RequestHandler => (req, _res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.headers.origin !== appOrigin || !req.headers[CSRF_HEADER]) return next(forbidden('Request blocked: it did not come from this site'));
  next();
};

// Express recognises error handlers by their four parameters.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof AppError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, fields: err.fields } });
    return;
  }
  const status = (err as { status?: number }).status;
  if (status === 400 || status === 413) {
    res.status(status).json({ error: { code: 'bad_request', message: 'The request body could not be read' } });
    return;
  }
  console.error('[error]', err);
  res.status(500).json({ error: { code: 'internal', message: 'Something went wrong on our side' } });
};

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Serves the built React app, with page titles filled in for link previews of rooms and cards. */
function serveWeb(app: Express, dir: string, pool: pg.Pool, origin: string) {
  const template = readFileSync(join(dir, 'index.html'), 'utf8');
  const page = (title: string, description: string, path: string) =>
    template
      .replace(/<title>.*?<\/title>/, `<title>${escapeHtml(title)}</title>`)
      .replace('<!--meta-->', [
        `<meta property="og:title" content="${escapeHtml(title)}">`,
        `<meta property="og:description" content="${escapeHtml(description)}">`,
        `<meta property="og:url" content="${escapeHtml(origin + path)}">`,
        `<meta name="twitter:card" content="summary">`,
      ].join('\n    '));
  const fallback = page('Dota2 Bingo', 'Create a bingo card, watch the match and compete with the entire stream.', '/');

  app.use('/assets', express.static(join(dir, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
  app.use(express.static(dir, { index: false, maxAge: '1h' }));
  app.get(/.*/, async (req, res) => {
    let html = fallback;
    try {
      const room = /^\/room\/([a-z0-9-]{1,60})$/.exec(req.path);
      const card = /^\/card\/([a-z0-9]{1,32})$/.exec(req.path);
      if (room) {
        const { rows } = await pool.query<{ name: string; team_a: string; team_b: string }>(
          `SELECT name, team_a, team_b FROM rooms WHERE slug = $1 AND status <> 'DRAFT'`, [room[1]]);
        if (rows[0]) html = page(`${rows[0].name} · Dota2 Bingo`, `${rows[0].team_a} vs ${rows[0].team_b}. Grab a bingo card and play along.`, req.path);
      } else if (card) {
        const { rows } = await pool.query<{ display_name: string; score: number; bingo_count: number; team_a: string; team_b: string }>(
          `SELECT p.display_name, c.score, c.bingo_count, r.team_a, r.team_b
           FROM bingo_cards c JOIN participants p ON p.id = c.participant_id JOIN rooms r ON r.id = c.room_id
           WHERE c.public_id = $1 AND r.status IN ('LIVE', 'FINISHED') AND NOT p.is_banned`, [card[1]]);
        const c = rows[0];
        if (c) html = page(`${c.display_name}'s bingo card · Dota2 Bingo`, `${c.bingo_count} bingos and ${c.score} points watching ${c.team_a} vs ${c.team_b}.`, req.path);
      }
    } catch (err) {
      console.error('[web] preview lookup failed:', (err as Error).message);
    }
    res.set('Cache-Control', 'no-cache').type('html').send(html);
  });
}

export function createApp(config: Config, pool: pg.Pool, opts: { liquipedia?: LiquipediaClient | null; sync?: boolean } = {}): App {
  const ctx = { pool, config };
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  const { host } = new URL(config.appOrigin);
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        // Cloudflare Web Analytics: cookieless page-view counts. Cloudflare adds the script itself
        // for a proxied domain; these two entries are what lets it load and report.
        scriptSrc: ["'self'", 'https://static.cloudflareinsights.com'],
        // Inline styles: React style attributes and the PNG export.
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", `ws://${host}`, `wss://${host}`, 'https://cloudflareinsights.com'],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  }));

  const store = new PgSessionStore(pool);
  const sessionMiddleware = createSessionMiddleware(config, store);
  const server = createServer(app);
  const realtime = new Realtime(server, ctx, sessionMiddleware);

  const liquipedia = opts.liquipedia !== undefined
    ? opts.liquipedia
    : config.liquipediaUserAgent ? new LiquipediaClient(config.liquipediaUserAgent) : null;
  const stopSync = liquipedia && opts.sync !== false ? startTournamentSync(pool, liquipedia) : null;

  app.get('/healthz', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  const noStore: RequestHandler = (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  };
  app.use('/api', noStore, csrf(config.appOrigin), express.json({ limit: '32kb' }), sessionMiddleware, createRouter(ctx, realtime, liquipedia), errorHandler);

  if (config.webDist) serveWeb(app, config.webDist, pool, config.appOrigin);
  app.use(errorHandler);

  return {
    app,
    server,
    realtime,
    close: async () => {
      stopSync?.();
      store.stop();
      await realtime.close();
      await new Promise<void>((resolve) => (server.listening ? server.close(() => resolve()) : resolve()));
    },
  };
}
