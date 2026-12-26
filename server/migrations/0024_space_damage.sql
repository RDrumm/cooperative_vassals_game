-- Damage to what stands on a space (#418): for now only roads (designer, 2026-12-25). Every road step into or out of a
-- marked space loses nearly all of its speed-up; repair deletes the row. `damaged_at` orders the repairs (#420). Milestone 7 adds kinds
-- for towns and buildings.
CREATE TABLE space_damage (
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  space text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('road')),
  -- Game time in milliseconds, like the event queue.
  damaged_at bigint NOT NULL CHECK (damaged_at >= 0),
  PRIMARY KEY (game_id, space, kind)
);
