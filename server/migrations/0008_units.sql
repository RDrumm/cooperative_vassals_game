-- Units and per-game road condition (issue #197). Times are game-time milliseconds, like the event queue.
-- `space` is the one space the unit is in: while it travels, the space it left until it arrives (MH-22 location rule).
-- The last four columns are all null (idle) or all set (on the edge from `space` to `next_space`, heading for
-- `destination`). The path is not stored: the next hop is chosen when each hop starts.
CREATE TABLE units (
  game_id uuid NOT NULL,
  -- Random, so an id never says how many units exist.
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  seat smallint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('soldier', 'scout', 'builder')),
  space text NOT NULL,
  destination text,
  next_space text,
  departed_at bigint,
  arrives_at bigint,
  PRIMARY KEY (game_id, id),
  FOREIGN KEY (game_id, seat) REFERENCES seats (game_id, index) ON DELETE CASCADE,
  CHECK (
    (destination IS NULL AND next_space IS NULL AND departed_at IS NULL AND arrives_at IS NULL)
    OR (destination IS NOT NULL AND next_space IS NOT NULL AND departed_at IS NOT NULL AND arrives_at IS NOT NULL
        AND arrives_at > departed_at AND destination <> space AND next_space <> space)
  )
);

-- A road's condition where a game has changed it; no row means the map's starting condition. The two spaces are in
-- the order the map lists the edge.
CREATE TABLE road_conditions (
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  from_space text NOT NULL,
  to_space text NOT NULL,
  condition smallint NOT NULL CHECK (condition BETWEEN 0 AND 100),
  PRIMARY KEY (game_id, from_space, to_space)
);
