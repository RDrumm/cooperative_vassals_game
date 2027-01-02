-- Town names (#457; designer, 2027-01-01). One row for every town on the game's map, the unclaimed outer towns
-- included (they have no row in `towns`), written when the game is made and never changed. A name is used once in a
-- game. The names come from `src/world/town-names.ts`; games made before this table are named when the server starts.
CREATE TABLE town_names (
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  space text NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (game_id, space),
  UNIQUE (game_id, name)
);
