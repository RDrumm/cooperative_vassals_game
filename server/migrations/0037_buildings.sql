-- Resource buildings and their build sites (#506, design MH-25). A row is a build site until `built`, then the building.
-- `access` is where its Builder and Wagons stop: `space` itself, except for a fishery, which stands on water. `revealed`
-- is set when the first Builder arrives: from then on every seat sees it, and one space takes one such row. Before that
-- only its owner knows of it, so two seats' rows may share a space. `work_done_ms` is one Builder's time already put in;
-- `counted_at` is set while a Builder is building and says since when.
CREATE TABLE buildings (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  game_id uuid NOT NULL,
  seat smallint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('farm', 'fishery', 'lumber_camp', 'quarry', 'mine', 'gold_mine')),
  space text NOT NULL,
  access text NOT NULL,
  built boolean NOT NULL DEFAULT false,
  revealed boolean NOT NULL DEFAULT false,
  work_done_ms bigint NOT NULL DEFAULT 0 CHECK (work_done_ms >= 0),
  counted_at bigint,
  CHECK (revealed OR NOT built),
  CHECK (counted_at IS NULL OR NOT built),
  UNIQUE (game_id, seat, space),
  FOREIGN KEY (game_id, seat) REFERENCES seats (game_id, index) ON DELETE CASCADE
);
CREATE UNIQUE INDEX buildings_revealed ON buildings (game_id, space) WHERE revealed;

-- A job now also builds: `building` is the kind to build, and `space` where.
ALTER TABLE build_jobs
  ADD COLUMN building text,
  DROP CONSTRAINT build_jobs_kind_check,
  ADD CONSTRAINT build_jobs_kind_check CHECK (kind IN ('repair', 'build')),
  ADD CONSTRAINT build_jobs_building_is_a_builds CHECK ((building IS NOT NULL) = (kind = 'build'));

-- The site a Wagon brings materials to, null for every other Wagon.
ALTER TABLE wagons ADD COLUMN site_id uuid REFERENCES buildings (id) ON DELETE SET NULL;

-- `site`: what has arrived at a build site. Its place_id is the row's id in `buildings`.
ALTER TABLE stores
  DROP CONSTRAINT stores_place_kind_check,
  ADD CONSTRAINT stores_place_kind_check CHECK (place_kind IN ('hold', 'town', 'wagon', 'refinery', 'site'));
