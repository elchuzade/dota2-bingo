import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

/** The repository root, whether we run from src/ (tsx) or dist/ (bundle). */
export const ROOT = resolve(import.meta.dirname, '../../..');

const schema = z.object({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_CA_CERT: z.string().optional(),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  PORT: z.coerce.number().int().default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_ORIGIN: z.url().default('http://localhost:5173'),
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  HOST_CONTACT_EMAIL: z.string().optional(),
  LIQUIPEDIA_USER_AGENT: z.string().optional(),
});

export interface Config {
  databaseUrl: string;
  databaseCaCert?: string;
  sessionSecret: string;
  port: number;
  env: 'development' | 'test' | 'production';
  appOrigin: string;
  bcryptRounds: number;
  trustProxy: number;
  hostContactEmail: string | null;
  liquipediaUserAgent: string | null;
  /** Tests switch this off so that they do not trip over shared in-memory limits. */
  rateLimits: boolean;
  /** Directory of the built web app, when Express should serve it. */
  webDist: string | null;
}

export function loadEnvFile() {
  const file = resolve(ROOT, '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration. Copy .env.example to .env and fill it in.\n${lines.join('\n')}`);
  }
  const e = parsed.data;
  const origin = new URL(e.APP_ORIGIN);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  if (e.NODE_ENV === 'production' && origin.protocol !== 'https:' && !local) {
    throw new Error('APP_ORIGIN must use https in production');
  }
  const ca = e.DATABASE_CA_CERT?.trim();
  const webDist = resolve(ROOT, 'apps/web/dist');
  return {
    databaseUrl: e.DATABASE_URL,
    databaseCaCert: ca ? (ca.includes('BEGIN CERTIFICATE') ? ca.replace(/\\n/g, '\n') : readFileSync(ca, 'utf8')) : undefined,
    sessionSecret: e.SESSION_SECRET,
    port: e.PORT,
    env: e.NODE_ENV,
    appOrigin: origin.origin,
    bcryptRounds: e.BCRYPT_ROUNDS,
    trustProxy: e.TRUST_PROXY,
    hostContactEmail: e.HOST_CONTACT_EMAIL?.trim() || null,
    liquipediaUserAgent: e.LIQUIPEDIA_USER_AGENT?.trim() || null,
    rateLimits: true,
    webDist: e.NODE_ENV === 'production' && existsSync(webDist) ? webDist : null,
  };
}
