-- What each place holds of each good (#502, design MH-12): one list for every kind of place. Only the hold's supply so
-- far; later economy issues widen `place_kind` (a town's place_id is its space, like a hold's). The goods are not listed
-- here, so a new one needs no migration: the server checks them and applies the cap, which is per game.
CREATE TABLE stores (
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  place_kind text NOT NULL CHECK (place_kind IN ('hold')),
  -- For a hold: its space.
  place_id text NOT NULL,
  good text NOT NULL,
  amount integer NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (game_id, place_kind, place_id, good)
);
