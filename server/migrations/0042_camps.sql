-- Raider camps and their ruins (#573, design MH-06). A ruin is a camp with `ruined` set: it keeps its space for good
-- and has no units. No view reads this table.
CREATE TABLE camps (
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  space text NOT NULL,
  trolls smallint NOT NULL DEFAULT 0 CHECK (trolls >= 0),
  warriors smallint NOT NULL DEFAULT 0 CHECK (warriors >= 0),
  ruined boolean NOT NULL DEFAULT false,
  PRIMARY KEY (game_id, id),
  UNIQUE (game_id, space),
  CHECK (NOT ruined OR (trolls = 0 AND warriors = 0))
);
