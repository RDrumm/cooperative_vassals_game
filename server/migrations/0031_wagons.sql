-- Wagons (#503, design MH-22). A Wagon exists only while it travels: it is in `space`, the one it left, until it
-- arrives in `next_space`, and its row goes when it delivers or is destroyed. `paused_at` and `waiting_outside` are as
-- for a bearer (0025, 0028). Times are game-time milliseconds. It is not a unit: it has no vision and takes no orders.
CREATE TABLE wagons (
  id uuid PRIMARY KEY,
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  seat smallint NOT NULL,
  space text NOT NULL,
  destination text NOT NULL,
  next_space text NOT NULL,
  departed_at bigint NOT NULL,
  arrives_at bigint NOT NULL CHECK (arrives_at >= departed_at),
  paused_at bigint,
  waiting_outside boolean NOT NULL DEFAULT false,
  FOREIGN KEY (game_id, seat) REFERENCES seats (game_id, index) ON DELETE CASCADE
);
CREATE INDEX wagons_game ON wagons (game_id);

-- A town's place_id is its space, like a hold's; a Wagon's is its id, and its rows are its cargo.
ALTER TABLE stores
  DROP CONSTRAINT stores_place_kind_check,
  ADD CONSTRAINT stores_place_kind_check CHECK (place_kind IN ('hold', 'town', 'wagon'));

-- A lost Wagon is listed with the seat's other losses, always with its space, and with what it carried: a list of
-- {"good", "amount"}.
ALTER TABLE losses
  ADD COLUMN cargo jsonb,
  DROP CONSTRAINT losses_kind_check,
  ADD CONSTRAINT losses_kind_check CHECK (kind IN ('soldier', 'builder', 'bearer', 'wagon')),
  ADD CONSTRAINT losses_cargo_is_a_wagons CHECK ((cargo IS NOT NULL) = (kind = 'wagon'));
