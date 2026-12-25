-- Raiders replace the enemy markers (#415). One list for every kind of enemy (designer, 2026-12-25): enemy warriors
-- (Milestone 8) join it. Markers lived only in sandbox games, and every game made before this stops loading with the
-- new ruleset version, so they are dropped rather than converted.
DELETE FROM enemies;
ALTER TABLE enemies
  ADD COLUMN kind text NOT NULL CHECK (kind IN ('raider')),
  -- Game time in milliseconds, like the event queue.
  ADD COLUMN appeared_at bigint NOT NULL CHECK (appeared_at >= 0),
  ADD COLUMN leaves_at bigint NOT NULL CHECK (leaves_at > appeared_at);
CREATE UNIQUE INDEX enemies_one_raider_per_space ON enemies (game_id, space) WHERE kind = 'raider';
