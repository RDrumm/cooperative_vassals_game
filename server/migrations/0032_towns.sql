-- Towns (#504, design MH-25). A row of `towns` is a town a seat owns: the starting towns when the game is made, and a
-- claimed outer town later (#505). Each has one line per raw good; its setting is how often the town asks the hold for
-- that good, in game hours (0: never), and `done_at` is when the piece it is refining is done (null: idle).
CREATE TABLE towns (
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  space text NOT NULL,
  seat smallint NOT NULL,
  PRIMARY KEY (game_id, space),
  FOREIGN KEY (game_id, seat) REFERENCES seats (game_id, index) ON DELETE CASCADE
);
CREATE TABLE town_lines (
  game_id uuid NOT NULL,
  space text NOT NULL,
  good text NOT NULL,
  request_hours smallint NOT NULL CHECK (request_hours >= 0),
  done_at bigint,
  PRIMARY KEY (game_id, space, good),
  FOREIGN KEY (game_id, space) REFERENCES towns (game_id, space) ON DELETE CASCADE
);
-- The keys of the two town commands, so a repeat changes nothing.
CREATE TABLE town_command_keys (
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  seat smallint NOT NULL,
  idempotency_key uuid NOT NULL,
  PRIMARY KEY (game_id, seat, idempotency_key)
);
-- At a town's space: `town` is its general pool, `refinery` the storage of its refining lines, and `ejected` what a line
-- gave up and the next Wagon takes, kept apart so no line takes it back.
ALTER TABLE stores
  DROP CONSTRAINT stores_place_kind_check,
  ADD CONSTRAINT stores_place_kind_check CHECK (place_kind IN ('hold', 'town', 'wagon', 'refinery', 'ejected'));
