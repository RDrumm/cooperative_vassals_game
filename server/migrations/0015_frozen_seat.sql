-- A kicked seat is frozen (#301, design MH-13, architecture D1): no orders or messages are accepted for it. The reason
-- is what every other seat is told. Null means the seat is not frozen; a claim (#302) must set it back to null.
ALTER TABLE seats ADD COLUMN frozen_reason text CHECK (frozen_reason IN ('inactivity', 'vote'));
