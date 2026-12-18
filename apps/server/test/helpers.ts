import type { AddressInfo } from 'node:net';
import { CSRF_HEADER, type MyCardDto, type RoomDetailDto, type RoomDto, type RoomEventDto, type UserDto } from '@dota-bingo/shared';
import { inject } from 'vitest';
import { createApp, type App } from '../src/app';
import type { Config } from '../src/config';
import { createPool } from '../src/db';
import { createInvite } from '../src/services/auth';

export const ORIGIN = 'http://bingo.test';

export interface Res<T> {
  status: number;
  data: T;
  error?: { code: string; message: string; fields?: Record<string, string> };
}

/** A browser stand-in: keeps cookies and sends the headers our CSRF check expects. */
export class Agent {
  cookie = '';
  constructor(private base: string, private headers: Record<string, string> = { Origin: ORIGIN, [CSRF_HEADER]: '1' }) {}

  async request<T = unknown>(method: string, path: string, body?: unknown): Promise<Res<T>> {
    const res = await fetch(this.base + path, {
      method,
      headers: { ...this.headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.getSetCookie()[0];
    if (set) this.cookie = set.split(';')[0]!;
    const json = (await res.json().catch(() => ({}))) as { data?: T; error?: Res<T>['error'] };
    return { status: res.status, data: json.data as T, error: json.error };
  }
  get = <T = unknown>(path: string) => this.request<T>('GET', path);
  post = <T = unknown>(path: string, body: unknown = {}) => this.request<T>('POST', path, body);
  patch = <T = unknown>(path: string, body: unknown) => this.request<T>('PATCH', path, body);
  del = <T = unknown>(path: string) => this.request<T>('DELETE', path);
}

export interface Harness extends App {
  base: string;
  pool: ReturnType<typeof createPool>;
  config: Config;
  agent: (headers?: Record<string, string>) => Agent;
  host: (admin?: boolean) => Promise<{ agent: Agent; user: UserDto; password: string }>;
  /** A room with `events` library events, in DRAFT. */
  room: (host: Agent, events?: number) => Promise<RoomDto>;
  lobby: (host: Agent, events?: number) => Promise<RoomDto>;
  join: (roomId: string, name: string) => Promise<{ agent: Agent; mine: MyCardDto }>;
  events: (host: Agent, room: RoomDto) => Promise<RoomEventDto[]>;
  stop: () => Promise<void>;
}

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;

export async function startHarness(overrides: Partial<Config> = {}, opts: Parameters<typeof createApp>[2] = {}): Promise<Harness> {
  const config: Config = {
    databaseUrl: inject('databaseUrl'),
    sessionSecret: 'test-secret-test-secret-test-secret!',
    port: 0,
    env: 'test',
    appOrigin: ORIGIN,
    bcryptRounds: 4,
    trustProxy: 0,
    hostContactEmail: 'hosts@bingo.test',
    liquipediaUserAgent: null,
    rateLimits: false,
    webDist: null,
    ...overrides,
  };
  const pool = createPool(config);
  const app = createApp(config, pool, { liquipedia: null, ...opts });
  await new Promise<void>((resolve) => app.server.listen(0, resolve));
  const base = `http://localhost:${(app.server.address() as AddressInfo).port}`;
  const agent = (headers?: Record<string, string>) => new Agent(base, headers);

  const h: Harness = {
    ...app,
    base,
    pool,
    config,
    agent,
    async host(admin = false) {
      const a = agent();
      const invite = await createInvite(pool, { note: null, createdBy: null, grantsAdmin: admin });
      const id = unique();
      const password = 'correct horse battery';
      const res = await a.post<UserDto>('/api/auth/register', { inviteCode: invite.code, username: `host_${id}`, email: `${id}@bingo.test`, password });
      if (res.status !== 201) throw new Error(`register failed: ${JSON.stringify(res.error)}`);
      return { agent: a, user: res.data, password };
    },
    async room(host, events = 30) {
      const created = await host.post<RoomDto>('/api/rooms', { name: `Test room ${unique()}`, teamA: 'Radiant', teamB: 'Dire' });
      if (created.status !== 201) throw new Error(`create room failed: ${JSON.stringify(created.error)}`);
      if (events > 0) {
        const templates = await host.get<{ id: string }[]>('/api/event-templates');
        const add = await host.post(`/api/rooms/${created.data.id}/events`, { templateIds: templates.data.slice(0, events).map((t) => t.id) });
        if (add.status !== 201) throw new Error(`add events failed: ${JSON.stringify(add.error)}`);
      }
      return created.data;
    },
    async lobby(host, events = 30) {
      const room = await h.room(host, events);
      const opened = await host.post<RoomDto>(`/api/rooms/${room.id}/open`);
      if (opened.status !== 200) throw new Error(`open failed: ${JSON.stringify(opened.error)}`);
      return opened.data;
    },
    async join(roomId, name) {
      const a = agent();
      const res = await a.post<MyCardDto>(`/api/rooms/${roomId}/join`, { displayName: name });
      if (res.status !== 201) throw new Error(`join failed: ${JSON.stringify(res.error)}`);
      return { agent: a, mine: res.data };
    },
    async events(host, room) {
      return (await host.get<RoomDetailDto>(`/api/rooms/${room.id}`)).data.events;
    },
    async stop() {
      await app.close();
      await pool.end();
    },
  };
  return h;
}
