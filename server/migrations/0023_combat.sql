-- Fights, wounds and losses (#416).
-- `damage` is the health a unit or raider has lost; its full health is a ruleset number. Only Soldiers and raiders
-- ever take any. `held_destination` is where a Soldier that a fight holds still means to go: it is not moving, so the
-- travel columns are empty.
ALTER TABLE units
  ADD COLUMN damage smallint NOT NULL DEFAULT 0 CHECK (damage >= 0),
  ADD COLUMN held_destination text,
  ADD CONSTRAINT units_held_is_not_moving
    CHECK (held_destination IS NULL OR (destination IS NULL AND held_destination <> space));
ALTER TABLE enemies ADD COLUMN damage smallint NOT NULL DEFAULT 0 CHECK (damage >= 0);

-- A running fight is one per space (Milestone 8 puts several enemies in one). Who is in it follows from where the
-- Soldiers and raiders are.
CREATE TABLE fights (
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  space text NOT NULL,
  PRIMARY KEY (game_id, space)
);

-- What a seat has lost, kept for it to read later. Nothing about what destroyed it.
CREATE TABLE losses (
  game_id uuid NOT NULL,
  seat smallint NOT NULL,
  unit_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('soldier', 'builder')),
  space text NOT NULL,
  lost_at bigint NOT NULL CHECK (lost_at >= 0),
  PRIMARY KEY (game_id, unit_id),
  FOREIGN KEY (game_id, seat) REFERENCES seats (game_id, index) ON DELETE CASCADE
);
