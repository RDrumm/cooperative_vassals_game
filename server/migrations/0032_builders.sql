-- Builders work from a build queue at the hold (#530, design MH-10 and MH-15). They are no longer units.
--
-- Games made before this are of an older ruleset version, which the server does not read (`parseStoredRuleset`), so
-- their Builder units are only removed, not converted.
DELETE FROM events WHERE kind = 'unit_arrive' AND EXISTS (
  SELECT 1 FROM units u WHERE u.game_id = events.game_id AND u.id::text = events.payload->>'unitId'
    AND u.kind = 'builder');
DELETE FROM units WHERE kind = 'builder';
UPDATE losses SET returns_at = NULL;
ALTER TABLE losses DROP COLUMN returns_at;

-- Only a Builder used these.
ALTER TABLE units
  DROP COLUMN repairing,
  DROP COLUMN paused_at,
  DROP COLUMN waiting_outside,
  DROP CONSTRAINT units_kind_check,
  ADD CONSTRAINT units_kind_check CHECK (kind IN ('soldier', 'scout'));

-- A seat's build queue, in `position` order. A job is `started` once its Builder has left, and is then locked in place.
-- `paused` is set when that Builder is destroyed, until the owner resumes it. A finished or removed job is deleted.
CREATE TABLE build_jobs (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  game_id uuid NOT NULL,
  seat smallint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('repair')),
  space text NOT NULL,
  position integer NOT NULL,
  started boolean NOT NULL DEFAULT false,
  paused boolean NOT NULL DEFAULT false,
  CHECK (started OR NOT paused),
  UNIQUE (game_id, seat, kind, space),
  FOREIGN KEY (game_id, seat) REFERENCES seats (game_id, index) ON DELETE CASCADE
);

-- The idempotency keys of added jobs, kept after the job is gone, so a repeated add creates nothing.
CREATE TABLE build_job_keys (
  game_id uuid NOT NULL,
  seat smallint NOT NULL,
  idempotency_key uuid NOT NULL,
  job_id uuid NOT NULL,
  PRIMARY KEY (game_id, seat, idempotency_key),
  FOREIGN KEY (game_id, seat) REFERENCES seats (game_id, index) ON DELETE CASCADE
);

-- A seat's Builders, one for each town it owns. `space` is where one is: the space it left until it arrives, and null
-- while it is at the hold or lost. `paused_at` and `waiting_outside` are as for a bearer. A travelling Builder with no
-- job is on its way home.
CREATE TABLE builders (
  game_id uuid NOT NULL,
  seat smallint NOT NULL,
  slot smallint NOT NULL,
  state text NOT NULL DEFAULT 'at_hold' CHECK (state IN ('at_hold', 'travelling', 'working', 'lost')),
  job_id uuid REFERENCES build_jobs (id) ON DELETE SET NULL,
  space text,
  destination text,
  next_space text,
  departed_at bigint,
  arrives_at bigint,
  paused_at bigint,
  waiting_outside boolean NOT NULL DEFAULT false,
  repairing text,
  lost_until bigint,
  PRIMARY KEY (game_id, seat, slot),
  FOREIGN KEY (game_id, seat) REFERENCES seats (game_id, index) ON DELETE CASCADE,
  CHECK ((state IN ('travelling', 'working')) = (space IS NOT NULL)),
  CHECK (
    (state = 'travelling') = (destination IS NOT NULL AND next_space IS NOT NULL AND departed_at IS NOT NULL
      AND arrives_at IS NOT NULL)
  ),
  CHECK (paused_at IS NULL OR state = 'travelling'),
  CHECK (repairing IS NULL OR state = 'working'),
  CHECK ((state = 'lost') = (lost_until IS NOT NULL))
);
