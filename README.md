# Dota2 Bingo

Live bingo for Dota 2 watch parties. A host opens a room for a match, every viewer gets a different 5×5 card of things that might happen, the host confirms events as they happen on stream, and cards, scores and the leaderboard update for everyone in real time.

Unofficial fan project. Not affiliated with Valve. Free to play, no prizes.

- **Players** need no account: open the room link, pick a name, get a card.
- **Hosts** are invite-only. Each invite link is single use.
- **Tournaments** come from Liquipedia: the landing page lists them, a host can start a room from a tournament (or paste a Liquipedia link) and have the name, teams and matches filled in, and players can see every host running bingo for that tournament.

Design decisions, the concurrency model and the security model are in [docs/architecture.md](docs/architecture.md).

## Stack

| Part | What |
| --- | --- |
| `apps/web` | React, TypeScript, Vite, Tailwind, React Router, TanStack Query, Socket.IO client |
| `apps/server` | Node, Express, TypeScript, Socket.IO, Zod, bcrypt, `pg` |
| `packages/shared` | Card generation, scoring, Zod schemas and types used by both |
| `database/migrations` | Versioned SQL, applied in order |
| `database/seeds` | The built-in event library (68 events) |

PostgreSQL is the only service. Supabase is used purely as hosted Postgres over a normal connection string: no Supabase Auth, Realtime, Storage or client SDK, and the browser never talks to the database.

## Local setup

You need Node 22 or newer. No Docker and no Postgres install are required.

```bash
npm install
```

```bash
cp .env.example .env
```

Start a local database in one terminal. It keeps its data in `.local-db/`, applies migrations and seeds, and prints the connection string:

```bash
npm run db:local
```

Put that `DATABASE_URL` in `.env`, and set `SESSION_SECRET` to at least 32 random characters (`openssl rand -hex 32`). Then, in a second terminal:

```bash
npm run dev
```

The site is at http://localhost:5173. Vite proxies `/api` and `/socket.io` to the server on port 3000.

### Your first host account

Hosting is invite-only, so the first account is created from the command line:

```bash
npm run invite -- --admin
```

Open the link it prints and register. `--admin` lets that account create further invite links from the Settings page (click your name in the header). Without `--admin` you get a normal host invite. `--note "Streamer name"` labels an invite.

When someone emails you asking to host, create an invite in Settings and send them the link. It works once and expires after 14 days.

### Environment variables

| Name | Meaning |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string |
| `DATABASE_CA_CERT` | CA certificate for the database (file path or PEM text). Needed for Supabase |
| `SESSION_SECRET` | At least 32 random characters |
| `PORT` | Server port, default 3000 |
| `NODE_ENV` | `development` or `production` |
| `APP_ORIGIN` | Public origin of the site. Requests from any other origin are refused |
| `BCRYPT_ROUNDS` | Password hashing cost, default 12 |
| `TRUST_PROXY` | Number of reverse proxies in front of Node (one proxy such as Caddy: 1) |
| `HOST_CONTACT_EMAIL` | Shown on the site as the address to write to for a host invite. If empty, the site says to ask the site owner |
| `LIQUIPEDIA_USER_AGENT` | Identifies this app to Liquipedia. Tournament sync and link autofill are **off** until it is set |

## Supabase

1. Create a project. In **Connect**, copy the **Session pooler** connection string (port 5432). Do not use the transaction pooler on port 6543: the app uses row locks and advisory locks that need a real session.
2. In **Database → Settings → SSL configuration**, download the server root certificate. Point `DATABASE_CA_CERT` at the file. The server always verifies the database certificate; there is no switch to turn that off.
3. Apply the schema and the event library:

```bash
npm run migrate
```

```bash
npm run seed
```

Both are safe to run again: migrations are recorded in `schema_migrations` and run under an advisory lock, and seeding updates events by title.

Every table has row level security enabled with no policies. The app connects as the database owner and is not affected, while Supabase's auto-generated public Data API can read nothing even though it cannot be fully switched off from here. You can also disable the Data API in the Supabase dashboard.

## Tests

```bash
npm run typecheck
```

```bash
npm run lint
```

```bash
npm run test
```

```bash
npm run test:e2e
```

`npm run test` runs Vitest: unit tests for card generation and scoring, and integration tests for auth, rooms, cards, scoring, chat, realtime and the Liquipedia parser. They start their own temporary Postgres; set `TEST_DATABASE_URL` to use an existing empty database instead. Liquipedia is never contacted in tests (saved fixtures and a fake fetch).

`npm run test:e2e` builds the app and runs Playwright against a production-mode server with a throwaway database: a host signs up, builds a room, three guests join with different cards, the host confirms events, scores and the leaderboard update live, a confirmation is undone, the match is ended, and the result and a public card page are checked. It uses your installed Chrome; set `PW_CHANNEL=chromium` after `npx playwright install chromium` to use Playwright's own browser.

## Liquipedia

Tournament data comes from Liquipedia's MediaWiki API (text under CC BY-SA 3.0, credited in the site footer and on tournament pages).

- Nothing is fetched until you set `LIQUIPEDIA_USER_AGENT`. Their API terms ask for an app name plus a website or contact address in that header, for example `YourApp/1.0 (https://your-site.example; you@example.com)`.
- The server keeps to their limits: one request every 2 seconds and one `action=parse` every 30 seconds, through a single queue. The tournament list is refreshed every 6 hours and upcoming matches every 20 minutes; everything is cached in the `tournaments` table, so visitors never trigger a request.
- A pasted link is only used to read the page title. Requests always go to the fixed Liquipedia API host.
- Everything that is autofilled stays editable in the room form.

Liquipedia's terms say the MediaWiki API is meant for wiki tooling and point data consumers to their separate **LiquipediaDB API**, which needs an application. Low-volume use like this is commonly tolerated, but before a public launch it is worth writing to them, describing the site and asking for LiquipediaDB access. The fetching code is isolated in `apps/server/src/liquipedia/`, so swapping the source later does not touch the rest of the app.

## Production

One Node process serves everything: the API, the WebSocket and the built web app. `npm run build` then `npm run start` is the whole thing; the Docker image does the same and applies pending migrations and seeds on start.

### AWS + Cloudflare

The site runs on the shared `apps-server` EC2 instance (Frankfurt) next to the other apps, as one container behind Caddy, which handles HTTPS. That server's setup lives in the `elchuzade/abbox-api` repo under `deploy/aws`: the container is defined in its `docker-compose.yml`, the domain in its `Caddyfile`, and its README has the first-time steps.

- **Deploys are automatic.** The server checks `main` of this repo every minute and rebuilds when it changes. A build that fails leaves the running version in place. On start the container applies pending migrations and seeds.
- **Settings** are in `/opt/apps/env/dota2-bingo.env` on the server (template: `deploy/aws/env/dota2-bingo.env.example` in `abbox-api`). `NODE_ENV`, `PORT`, `APP_ORIGIN` and `TRUST_PROXY` are set in the compose file. The Supabase certificate goes into `DATABASE_CA_CERT` on one line, with line breaks written as `\n`.
- **Logs:** `docker logs -f --tail 200 apps-dota2-bingo-1`. `GET /healthz` reports whether the server can reach the database.
- **A new host invite from the server:** `docker exec apps-dota2-bingo-1 node apps/server/dist/invite.js --admin`
- **Cloudflare:** an `A` record for the domain to the server's Elastic IP and a `www` CNAME, proxied, SSL mode **Full (strict)**, WebSockets on (the default), and no caching of `/api/*` or `/socket.io/*`.

To run it anywhere else: `docker build -t dota2-bingo .` and start the image with the variables from `.env.example`, behind any proxy that terminates TLS, with `TRUST_PROXY` set to the number of proxies in the chain so rate limits see the real visitor address.

### Page-view analytics

Visits are counted with Cloudflare Web Analytics, which is free, sets no cookies and needs no code here. In the Cloudflare dashboard open **Analytics & Logs → Web Analytics**, add the site and leave automatic setup on: Cloudflare injects its script for a proxied domain, and it follows page changes inside the app. The site's content security policy already allows that script and its reporting endpoint, and nothing else.

## Security assumptions

- Passwords are hashed with bcrypt (cost 12 by default). Passwords longer than bcrypt's 72-byte limit are rejected rather than silently truncated.
- Sessions live in PostgreSQL; only a hash of the session ID is stored. The cookie is HttpOnly, SameSite=Lax, Secure on https, and the session ID is regenerated on sign-in, registration and sign-out.
- Every state-changing request must come from `APP_ORIGIN` and carry a custom header, which browsers will not send cross-site. There is no CORS.
- Sockets only receive. Every change goes through the REST API, where it is validated, authorised and rate limited.
- Cards are generated and scored on the server. A player cannot mark their own squares; only the host's confirmations count.
- Room changes take a row lock inside a transaction, so a card cannot be reshuffled or created at the instant a match starts, and database triggers reject changes to a finished match.
- Chat is plain text: no HTML, no clickable links, 250 characters, rate limited, with host mute, ban and delete.
- The server is meant to sit behind a TLS-terminating proxy (Caddy, behind Cloudflare). Rate limits are per address and in memory.

## Known limits of this version

- **One server instance.** Realtime fan-out, rate limits and the Liquipedia queue live in process memory. Running two instances needs a Socket.IO adapter and a shared limiter first (see the scaling notes in the architecture document).
- **Guests are tied to a browser.** A guest's card belongs to their session cookie. Clearing cookies or switching device means joining again with a new card (possible while the lobby is open; after the start they join as a spectator).
- **Hosts confirm events by hand.** There is no game-data integration, by design.
- No email is sent: no password reset and no email verification. An admin can issue a new invite; password change is in Settings.
- No Twitch or YouTube sign-in, bots or overlays. Sharing is a link, a ready-made post and a PNG of the card.
- `npm audit` reports a moderate advisory in `css-what`, pulled in by `cheerio` (the Liquipedia HTML parser). It concerns hostile CSS selectors; the selectors here are fixed in code, so it is not reachable. There is no non-breaking fix yet.
