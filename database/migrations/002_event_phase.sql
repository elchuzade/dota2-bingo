-- When in a match an event can happen. NULL means it can happen at any time.
ALTER TABLE event_templates
  ADD COLUMN phase text CHECK (phase IN ('early', 'mid', 'late'));
ALTER TABLE room_events
  ADD COLUMN phase text CHECK (phase IN ('early', 'mid', 'late'));
