-- Builders repair damaged roads (#420). The progress is on the damage, not on a Builder (designer, 2026-12-25).
-- `work_left_ms` is what one Builder would still need, in game milliseconds; null while nobody has worked on it.
-- `workers` Builders have been at it since `counted_at`, so what is left then is `work_left_ms` less the time passed
-- times `workers`.
ALTER TABLE space_damage
  ADD COLUMN work_left_ms bigint CHECK (work_left_ms > 0),
  ADD COLUMN workers integer NOT NULL DEFAULT 0 CHECK (workers >= 0),
  ADD COLUMN counted_at bigint,
  ADD CONSTRAINT space_damage_counted CHECK (
    (workers > 0) = (counted_at IS NOT NULL) AND (workers = 0 OR work_left_ms IS NOT NULL)
  );

-- The damaged space a Builder is repairing.
ALTER TABLE units
  ADD COLUMN repairing text,
  ADD CONSTRAINT units_only_builders_repair CHECK (repairing IS NULL OR kind = 'builder');
