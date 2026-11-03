-- World core (docs/architecture.md A2, A3, A4, B1). Game time is bigint milliseconds since the game started
-- (0 at creation); durations are game-time milliseconds. Wall time appears only in the clock's base.
CREATE TABLE games (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'finished')),
  -- 32-bit unsigned seed and PRNG state (mulberry32, see src/world/rng.ts).
  seed bigint NOT NULL CHECK (seed BETWEEN 0 AND 4294967295),
  rng_state bigint NOT NULL CHECK (rng_state BETWEEN 0 AND 4294967295),
  -- Bumped by a settle or clock change only when something changed.
  revision bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  sandbox boolean NOT NULL DEFAULT false,
  -- The full resolved ruleset, copied at creation and read only from here (A4).
  config jsonb NOT NULL,
  -- Game time now = base_game_ms + (wall now - base_wall_at) * speed, or base_game_ms while paused (A3).
  clock_base_game_ms bigint NOT NULL DEFAULT 0 CHECK (clock_base_game_ms >= 0),
  clock_base_wall_at timestamptz NOT NULL DEFAULT now(),
  clock_speed double precision NOT NULL DEFAULT 1 CHECK (clock_speed > 0),
  clock_paused boolean NOT NULL DEFAULT false
);

CREATE TABLE seats (
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  index smallint NOT NULL CHECK (index >= 0),
  account_id uuid REFERENCES accounts (id),
  hold_space text NOT NULL,
  PRIMARY KEY (game_id, index)
);

-- The pending queue. Settled events are deleted from here and appended to event_log.
CREATE TABLE events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  due_at bigint NOT NULL CHECK (due_at >= 0),
  kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  -- Who caused it: the rules themselves, or a QA tool (copied to event_log when settled).
  actor text NOT NULL DEFAULT 'system' CHECK (actor IN ('system', 'qa')),
  -- Tie-break for equal due times: insertion order.
  sequence bigint GENERATED ALWAYS AS IDENTITY
);
CREATE INDEX events_due ON events (game_id, due_at, sequence);

CREATE TABLE event_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  sequence bigint NOT NULL,
  due_at bigint NOT NULL,
  kind text NOT NULL,
  payload jsonb NOT NULL,
  outcome jsonb NOT NULL,
  actor text NOT NULL DEFAULT 'system' CHECK (actor IN ('system', 'qa')),
  settled_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX event_log_order ON event_log (game_id, due_at, sequence);
