-- A bearer or Builder that waits outside a fight goes on building up progress on its step (#443, design MH-22); one in
-- the fight does not. `waiting_outside` says which of the two it has been since `paused_at`, and means nothing while
-- `paused_at` is null.
ALTER TABLE bearers ADD COLUMN waiting_outside boolean NOT NULL DEFAULT false;
ALTER TABLE units ADD COLUMN waiting_outside boolean NOT NULL DEFAULT false;
