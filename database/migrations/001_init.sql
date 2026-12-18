CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username      text NOT NULL CHECK (username ~ '^[a-zA-Z0-9_-]{3,24}$'),
  email         text NOT NULL CHECK (char_length(email) <= 254),
  password_hash text NOT NULL,
  is_admin      boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_username_key ON users (lower(username));
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE host_invites (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash    text NOT NULL UNIQUE,
  note         text,
  grants_admin boolean NOT NULL DEFAULT false,
  created_by   uuid REFERENCES users (id) ON DELETE SET NULL,
  used_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  used_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL
);

-- id is the SHA-256 of the session ID, so a leaked table cannot be replayed as cookies.
CREATE TABLE sessions (
  id           text PRIMARY KEY,
  session_data jsonb NOT NULL,
  expires_at   timestamptz NOT NULL
);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);
CREATE INDEX sessions_user_idx ON sessions ((session_data ->> 'userId'));

CREATE TABLE tournaments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page        text NOT NULL UNIQUE, -- Liquipedia page title with underscores
  slug        text NOT NULL UNIQUE,
  name        text NOT NULL,
  tier        text,
  start_date  date,
  end_date    date,
  location    text,
  prize_pool  text,
  stream_url  text,
  teams       jsonb NOT NULL DEFAULT '[]',
  matches     jsonb NOT NULL DEFAULT '[]',
  synced_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tournaments_dates_idx ON tournaments (end_date, start_date);

CREATE TABLE sync_state (
  key       text PRIMARY KEY,
  synced_at timestamptz NOT NULL
);

CREATE TABLE rooms (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  host_id            uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  tournament_id      uuid REFERENCES tournaments (id) ON DELETE SET NULL,
  slug               text NOT NULL UNIQUE,
  name               text NOT NULL CHECK (char_length(name) BETWEEN 3 AND 80),
  tournament_name    text CHECK (char_length(tournament_name) <= 120),
  team_a             text NOT NULL CHECK (char_length(team_a) BETWEEN 1 AND 60),
  team_b             text NOT NULL CHECK (char_length(team_b) BETWEEN 1 AND 60),
  match_number       integer NOT NULL DEFAULT 1 CHECK (match_number BETWEEN 1 AND 99),
  stream_url         text,
  status             text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'LOBBY', 'LIVE', 'FINISHED')),
  chat_enabled       boolean NOT NULL DEFAULT true,
  scheduled_start_at timestamptz,
  lobby_opened_at    timestamptz,
  started_at         timestamptz,
  finished_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('LIVE', 'FINISHED') OR started_at IS NOT NULL),
  CHECK (status <> 'FINISHED' OR finished_at IS NOT NULL)
);
CREATE INDEX rooms_host_idx ON rooms (host_id, created_at DESC);
CREATE INDEX rooms_status_idx ON rooms (status, created_at DESC);
CREATE INDEX rooms_tournament_idx ON rooms (tournament_id) WHERE tournament_id IS NOT NULL;

CREATE TABLE event_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title       text NOT NULL UNIQUE CHECK (char_length(title) <= 60),
  description text NOT NULL,
  category    text NOT NULL CHECK (category IN ('combat', 'roshan', 'items', 'strategy', 'duration', 'community')),
  rarity      text NOT NULL CHECK (rarity IN ('common', 'uncommon', 'rare')),
  icon        text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE room_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id     uuid NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
  template_id uuid REFERENCES event_templates (id) ON DELETE SET NULL,
  title       text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 60),
  description text CHECK (char_length(description) <= 300),
  category    text NOT NULL CHECK (category IN ('combat', 'roshan', 'items', 'strategy', 'duration', 'community')),
  rarity      text NOT NULL CHECK (rarity IN ('common', 'uncommon', 'rare')),
  verified_at timestamptz,
  verified_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX room_events_title_key ON room_events (room_id, lower(title));

CREATE TABLE participants (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id          uuid NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
  guest_session_id uuid NOT NULL,
  display_name     text NOT NULL CHECK (char_length(display_name) BETWEEN 2 AND 24),
  joined_at        timestamptz NOT NULL DEFAULT now(),
  is_muted         boolean NOT NULL DEFAULT false,
  is_banned        boolean NOT NULL DEFAULT false,
  UNIQUE (room_id, guest_session_id)
);
CREATE UNIQUE INDEX participants_name_key ON participants (room_id, lower(display_name));

CREATE TABLE bingo_cards (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  public_id      text NOT NULL UNIQUE,
  room_id        uuid NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
  participant_id uuid NOT NULL UNIQUE REFERENCES participants (id) ON DELETE CASCADE,
  layout         jsonb NOT NULL CHECK (jsonb_typeof(layout) = 'array' AND jsonb_array_length(layout) = 25),
  version        integer NOT NULL DEFAULT 1,
  score          integer NOT NULL DEFAULT 0 CHECK (score >= 0),
  bingo_count    integer NOT NULL DEFAULT 0 CHECK (bingo_count BETWEEN 0 AND 12),
  first_bingo_at timestamptz,
  locked_at      timestamptz,
  final_rank     integer,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bingo_cards_rank_idx ON bingo_cards (room_id, score DESC, first_bingo_at);

CREATE TABLE chat_messages (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id        uuid NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
  participant_id uuid REFERENCES participants (id) ON DELETE CASCADE,
  user_id        uuid REFERENCES users (id) ON DELETE SET NULL,
  message_type   text NOT NULL CHECK (message_type IN ('chat', 'reaction', 'announcement', 'system', 'bingo')),
  content        text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 500),
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at     timestamptz
);
CREATE INDEX chat_messages_room_idx ON chat_messages (room_id, created_at DESC) WHERE deleted_at IS NULL;

CREATE TABLE event_audit_log (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id       uuid NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
  room_event_id uuid NOT NULL REFERENCES room_events (id) ON DELETE CASCADE,
  actor_id      uuid REFERENCES users (id) ON DELETE SET NULL,
  action        text NOT NULL CHECK (action IN ('verified', 'unverified')),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX event_audit_log_room_idx ON event_audit_log (room_id, created_at);

-- Last line of defence: results of a finished match cannot change.
CREATE FUNCTION reject_finished_room() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT status FROM rooms WHERE id = NEW.room_id) = 'FINISHED' THEN
    RAISE EXCEPTION 'room % is finished', NEW.room_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bingo_cards_immutable BEFORE INSERT OR UPDATE ON bingo_cards
  FOR EACH ROW EXECUTE FUNCTION reject_finished_room();
CREATE TRIGGER room_events_immutable BEFORE INSERT OR UPDATE OF title, description, verified_at ON room_events
  FOR EACH ROW EXECUTE FUNCTION reject_finished_room();

-- Supabase can expose the public schema through its Data API. With RLS on and no
-- policies, its anon and authenticated roles see nothing. The table owner (us) is exempt.
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = current_schema() LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
