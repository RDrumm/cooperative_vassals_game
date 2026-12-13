-- The forced QA kick freezes a seat with the reason 'qa' (#303, designer 2026-12-13).
ALTER TABLE seats DROP CONSTRAINT seats_frozen_reason_check;
ALTER TABLE seats ADD CONSTRAINT seats_frozen_reason_check CHECK (frozen_reason IN ('inactivity', 'vote', 'qa'));
