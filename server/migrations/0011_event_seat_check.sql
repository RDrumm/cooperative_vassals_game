-- An event payload's `seat`, when it has one, is a whole number from 0 to 32767, the range of `seats.index` (PR 225,
-- designer 2026-11-29). Queries that cast `payload->>'seat'` to an integer rely on this, whatever the event's kind.
-- The text form is checked, so 1.0 is refused too: it would not cast.
ALTER TABLE events ADD CONSTRAINT events_payload_seat CHECK (
  CASE
    WHEN payload -> 'seat' IS NULL THEN true
    WHEN jsonb_typeof(payload -> 'seat') = 'number' AND payload ->> 'seat' ~ '^[0-9]{1,5}$'
      THEN (payload ->> 'seat')::int <= 32767
    ELSE false
  END
);

ALTER TABLE event_log ADD CONSTRAINT event_log_payload_seat CHECK (
  CASE
    WHEN payload -> 'seat' IS NULL THEN true
    WHEN jsonb_typeof(payload -> 'seat') = 'number' AND payload ->> 'seat' ~ '^[0-9]{1,5}$'
      THEN (payload ->> 'seat')::int <= 32767
    ELSE false
  END
);
