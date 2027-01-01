-- The new fight rules (#572). `arrived_at` is when a unit came into the space it is in: with `enemies.appeared_at` it
-- says which side of a fight came last. A unit there since the game began keeps 0.
ALTER TABLE units ADD COLUMN arrived_at bigint NOT NULL DEFAULT 0 CHECK (arrived_at >= 0);

-- Fixed when the fight starts. The default only fills rows of older games, which this server no longer loads.
ALTER TABLE fights ADD COLUMN attacker text NOT NULL DEFAULT 'soldiers' CHECK (attacker IN ('soldiers', 'enemies'));
ALTER TABLE fights ALTER COLUMN attacker DROP DEFAULT;

-- What applied in the round, as the seat is told it.
ALTER TABLE fight_reports
  ADD COLUMN applied jsonb NOT NULL DEFAULT '{"attacker": "soldiers", "penalties": [], "bonus": 0}';
ALTER TABLE fight_reports ALTER COLUMN applied DROP DEFAULT;
