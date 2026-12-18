# Architecture notes

## Shape

One Node process serves the REST API, Socket.IO and the built React app from one origin. PostgreSQL is the only stateful dependency.

```
apps/web         React client. Holds no authority: renders server state, never computes official scores.
apps/server      routes -> services -> pg. Services own authorization, locking and scoring.
packages/shared  Types, Zod schemas and the bingo/scoring functions. Imported as TypeScript source.
database/        SQL migrations and the event library.
```

## Decisions

| Decision | Why |
| --- | --- |
| Hosting is invite-only | Would-be hosts email the owner. An admin creates a single-use invite link; `/register` refuses to work without one. |
| One session mechanism for hosts and guests | `express-session` with a small custom store on the `sessions` table. Sockets reuse the same middleware. Only a SHA-256 of the session ID is stored. |
| Scores are recomputed, never incremented | `scoreCard(layout, verifiedAt)` is a pure function. Verify and undo both recompute from the confirmed events, so a correction cannot leave stale points. |
| First-bingo time is derived | A line completes when its last event was confirmed. Undoing an event therefore corrects the tiebreaker as well. |
| Final ranks are stored | Live ranks come from `RANK()`; finishing writes `final_rank` in the same transaction that sets `FINISHED`. |
| Liquipedia through its API only | Their terms forbid scraping HTML pages. Results are cached in `tournaments`; visitors never trigger a request. |
| Same origin in production | Avoids CORS and third-party cookies, and keeps `SameSite=Lax` effective. |

## Concurrency

All state changes run in a transaction that locks the room row first.

| Action | Lock on `rooms` |
| --- | --- |
| join, reshuffle | `FOR SHARE` (players do not block each other) |
| open, return to draft, start, finish, edit events, verify, undo | `FOR NO KEY UPDATE` (exclusive) |

A reshuffle that races with Start Match either commits before the start, or waits, sees `LIVE` and is rejected. Triggers also reject writes to cards and events of a `FINISHED` room, in case a future code path forgets the check.

Host actions also pass through an in-process queue per room covering the commit *and* its broadcast, so clients receive updates in commit order.

## Security

- **CSRF**: `SameSite=Lax` cookie, a required matching `Origin`, and a required custom header on every state-changing request. No CORS headers are ever sent.
- **WebSockets**: the handshake's `Origin` is checked. Sockets are receive-only apart from `room:subscribe`, which checks access.
- **Supabase Data API**: Supabase can expose the `public` schema over REST. Migrations enable row-level security with no policies on every table, so only the backend's own role can read them.
- **Liquipedia links**: only the page title is taken from a pasted URL. The server always calls a fixed API host, so a link cannot make it fetch anything else.
- **Guests**: identified by an anonymous session cookie. A second browser or cleared cookies make a second player. This is accepted; there is no fingerprinting.

## Schema changes relative to the brief

- `host_invites` and `users.is_admin`: invite-only hosting.
- `tournaments`, `sync_state` and `rooms.tournament_id`: Liquipedia data.
- `rooms.updated_at`.
- `sessions.id` holds a hash, not the raw session ID.

## Scaling

Run one instance. Presence, rate limits, the room queue and the Liquipedia request queue live in memory. Running several needs a shared Socket.IO adapter (Redis or Postgres), sticky sessions, a shared rate-limit store and a lock around the Liquipedia sync.
