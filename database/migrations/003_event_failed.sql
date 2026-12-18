-- The host can mark an event as failed: it did not happen and no longer can.
-- A failed event scores nothing; an event is never both confirmed and failed.
ALTER TABLE room_events
  ADD COLUMN failed_at timestamptz,
  ADD CONSTRAINT room_events_outcome_check CHECK (verified_at IS NULL OR failed_at IS NULL);

ALTER TABLE event_audit_log DROP CONSTRAINT event_audit_log_action_check;
ALTER TABLE event_audit_log
  ADD CONSTRAINT event_audit_log_action_check CHECK (action IN ('verified', 'unverified', 'failed', 'unfailed'));

DROP TRIGGER room_events_immutable ON room_events;
CREATE TRIGGER room_events_immutable BEFORE INSERT OR UPDATE OF title, description, verified_at, failed_at ON room_events
  FOR EACH ROW EXECUTE FUNCTION reject_finished_room();
