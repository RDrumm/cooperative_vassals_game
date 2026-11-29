-- Scout intel and enemy markers (issue #199). Times are game-time milliseconds, like the event queue.

-- How well a seat knows a space. A row exists only where the seat's Scouts have scouted, and is deleted once it has
-- drained to 0. `level` is the level at `since`, in millionths of full; from then on it rises or drains at the rate in
-- the game's ruleset, so the current level is computed, never stored (server/src/world/intel.ts).
CREATE TABLE intel (
  game_id uuid NOT NULL,
  seat smallint NOT NULL,
  space text NOT NULL,
  level integer NOT NULL CHECK (level BETWEEN 0 AND 1000000),
  since bigint NOT NULL CHECK (since >= 0),
  -- True while one of the seat's Scouts is scouting the space.
  rising boolean NOT NULL,
  PRIMARY KEY (game_id, seat, space),
  FOREIGN KEY (game_id, seat) REFERENCES seats (game_id, index) ON DELETE CASCADE
);

-- Enemy markers (decision Q5 in #196): a stand-in for raiders and warriors until Milestone 6. They belong to no seat
-- and do not move. Kept apart from `units` so that no rule about a seat's units can show one by mistake.
CREATE TABLE enemies (
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  -- Random, so an id never says how many enemies exist.
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  space text NOT NULL,
  PRIMARY KEY (game_id, id)
);
