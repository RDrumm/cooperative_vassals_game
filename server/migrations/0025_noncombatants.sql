-- Raiders destroy bearers and Builders, which come back (#419, design MH-22). Times are game-time milliseconds.
-- A destroyed bearer keeps its row as `lost`, carrying nothing, until `lost_until` and its hold has no raider.
-- `paused_at` is set while a fight stops a bearer or Builder: the travel columns are kept, so it resumes with the
-- progress it had.
ALTER TABLE bearers
  ADD COLUMN paused_at bigint,
  ADD COLUMN lost_until bigint,
  DROP CONSTRAINT bearers_state_check,
  DROP CONSTRAINT bearers_check,
  ADD CONSTRAINT bearers_state_check CHECK (state IN ('at_hold', 'outbound', 'returning', 'lost')),
  ADD CONSTRAINT bearers_check CHECK (
    (state IN ('at_hold', 'lost') AND route IS NULL AND from_index IS NULL AND to_index IS NULL
       AND departed_at IS NULL AND arrives_at IS NULL AND paused_at IS NULL)
    OR (state IN ('outbound', 'returning') AND route IS NOT NULL AND from_index IS NOT NULL AND to_index IS NOT NULL
       AND departed_at IS NOT NULL AND arrives_at >= departed_at)
  ),
  ADD CONSTRAINT bearers_lost CHECK (
    (state = 'lost') = (lost_until IS NOT NULL)
    AND (state <> 'lost' OR (message_id IS NULL AND order_id IS NULL))
  );

-- A Soldier that a fight holds also keeps the step it was on (`held_next`, how much of it was walked and how much is
-- left); all three are empty when it was given a new destination during the fight, so it starts over.
ALTER TABLE units
  ADD COLUMN paused_at bigint,
  ADD COLUMN held_next text,
  ADD COLUMN held_done_ms bigint,
  ADD COLUMN held_left_ms bigint,
  ADD CONSTRAINT units_paused_is_moving CHECK (paused_at IS NULL OR next_space IS NOT NULL),
  ADD CONSTRAINT units_held_step CHECK (
    (held_next IS NULL) = (held_done_ms IS NULL) AND (held_next IS NULL) = (held_left_ms IS NULL)
    AND (held_next IS NULL OR held_destination IS NOT NULL)
  );

-- When a destroyed Builder is due back; null for a Soldier's loss, and once the Builder has been replaced.
ALTER TABLE losses ADD COLUMN returns_at bigint;
