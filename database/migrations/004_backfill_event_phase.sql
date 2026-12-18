-- Rooms set up before events had a phase copied their events without one.
-- Give those copies the phase of the library event they came from (or share a title with).
-- Events that already have a phase are left alone.
UPDATE room_events e
SET phase = t.phase
FROM event_templates t
WHERE e.phase IS NULL
  AND t.phase IS NOT NULL
  AND (e.template_id = t.id OR (e.template_id IS NULL AND lower(e.title) = lower(t.title)));
