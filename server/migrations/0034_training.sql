-- Scouts and Soldiers are trained at the hold (#508, design MH-21): a seat's queue, in `position` order. The job in
-- training is the one with `finishes_at`, at most one a seat; a finished or cancelled job is deleted.
CREATE TABLE training_jobs (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  game_id uuid NOT NULL,
  seat smallint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('soldier', 'scout')),
  position integer NOT NULL,
  finishes_at bigint,
  FOREIGN KEY (game_id, seat) REFERENCES seats (game_id, index) ON DELETE CASCADE
);

CREATE UNIQUE INDEX training_jobs_one_in_training ON training_jobs (game_id, seat) WHERE finishes_at IS NOT NULL;
CREATE INDEX training_jobs_queue ON training_jobs (game_id, seat, position);

-- The idempotency keys of queued units, kept after the job is gone, so a repeated add queues and charges nothing.
CREATE TABLE training_job_keys (
  game_id uuid NOT NULL,
  seat smallint NOT NULL,
  idempotency_key uuid NOT NULL,
  job_id uuid NOT NULL,
  PRIMARY KEY (game_id, seat, idempotency_key),
  FOREIGN KEY (game_id, seat) REFERENCES seats (game_id, index) ON DELETE CASCADE
);
