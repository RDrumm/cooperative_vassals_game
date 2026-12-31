-- Raids damage and rob towns, buildings and build sites (#507, design MH-15). `space_damage` gains a row for the town
-- or the finished building on a space; `level` is how many raids have hit it (a road is fully damaged at 1).
ALTER TABLE space_damage
  ADD COLUMN level smallint NOT NULL DEFAULT 1 CHECK (level >= 1),
  DROP CONSTRAINT space_damage_kind_check,
  ADD CONSTRAINT space_damage_kind_check CHECK (kind IN ('road', 'town', 'building'));

-- Which of the damaged things on `repairing` a Builder is on.
ALTER TABLE builders ADD COLUMN repairing_kind text;

-- A piece a fully damaged town is refining stands still: `done_at` is null and `left_ms` is what it still needs at full
-- speed.
ALTER TABLE town_lines
  ADD COLUMN left_ms bigint CHECK (left_ms >= 0),
  ADD CONSTRAINT town_lines_one_piece CHECK (done_at IS NULL OR left_ms IS NULL);

-- `raid`: what a raid took from the seat's town or build site (`robbed`), in `cargo`.
ALTER TABLE losses
  ADD COLUMN robbed text CHECK (robbed IN ('town', 'site')),
  DROP CONSTRAINT losses_kind_check,
  ADD CONSTRAINT losses_kind_check
    CHECK (kind IN ('soldier', 'builder', 'bearer', 'wagon', 'raid') OR (kind = 'scout' AND missing IS NOT NULL)),
  DROP CONSTRAINT losses_cargo_is_a_wagons,
  ADD CONSTRAINT losses_cargo_is_carried_or_taken CHECK ((cargo IS NOT NULL) = (kind IN ('wagon', 'raid'))),
  ADD CONSTRAINT losses_robbed_is_a_raids CHECK ((robbed IS NOT NULL) = (kind = 'raid'));
