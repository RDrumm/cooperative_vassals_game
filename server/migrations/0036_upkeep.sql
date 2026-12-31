-- Upkeep (#509, design MH-17). A unit disbanded for lack of upkeep is listed with its owner's other losses, a Soldier or
-- a Scout, with the goods that ran short: a list of good names. Only such a row may be a Scout's.
ALTER TABLE losses
  ADD COLUMN missing jsonb,
  DROP CONSTRAINT losses_kind_check,
  ADD CONSTRAINT losses_kind_check
    CHECK (kind IN ('soldier', 'builder', 'bearer', 'wagon') OR (kind = 'scout' AND missing IS NOT NULL)),
  ADD CONSTRAINT losses_missing_is_a_units CHECK (missing IS NULL OR kind IN ('soldier', 'scout'));

-- A shortfall that found only units in a fight to disband: the first of `unit_ids` out of its fight goes. At most one a
-- seat; the next upkeep drops it.
CREATE TABLE upkeep_debts (
  game_id uuid NOT NULL,
  seat smallint NOT NULL,
  unit_ids uuid[] NOT NULL,
  missing jsonb NOT NULL,
  PRIMARY KEY (game_id, seat),
  FOREIGN KEY (game_id, seat) REFERENCES seats (game_id, index) ON DELETE CASCADE
);
