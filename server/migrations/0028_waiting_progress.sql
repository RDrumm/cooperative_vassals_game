-- A bearer or Builder that waits outside a fight goes on building up progress on its step (#443, design MH-22); one in
-- the fight does not. `waiting_outside` says which of the two it has been since `paused_at`, and means nothing while
-- `paused_at` is null.
ALTER TABLE bearers ADD COLUMN waiting_outside boolean NOT NULL DEFAULT false;
ALTER TABLE units ADD COLUMN waiting_outside boolean NOT NULL DEFAULT false;
-- Those already stopped: outside when no fight runs where they are. No sync may come for a while to say so.
UPDATE bearers b SET waiting_outside = true WHERE b.paused_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM fights f WHERE f.game_id = b.game_id AND f.space = b.route[b.from_index + 1]);
UPDATE units u SET waiting_outside = true WHERE u.paused_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM fights f WHERE f.game_id = u.game_id AND f.space = u.space);
