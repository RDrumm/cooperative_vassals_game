-- The ally kick vote (#300, design MH-13). A row lives while the vote is open: passing, expiring or the target freezing
-- deletes it. No column says who started it, and the view never reads who voted except the viewing seat's own yes.
CREATE TABLE kick_votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL,
  target_seat smallint NOT NULL,
  -- Game time the vote stops being open.
  expires_at bigint NOT NULL CHECK (expires_at >= 0),
  -- Oldest first: the order votes are checked in when several reach their majority at once.
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  UNIQUE (game_id, target_seat),
  FOREIGN KEY (game_id, target_seat) REFERENCES seats (game_id, index) ON DELETE CASCADE
);

CREATE TABLE kick_vote_yes (
  vote_id uuid NOT NULL REFERENCES kick_votes (id) ON DELETE CASCADE,
  seat smallint NOT NULL,
  PRIMARY KEY (vote_id, seat)
);

-- Idempotency keys of the vote commands (F2). Kept after the vote is gone, so a late retry changes nothing.
CREATE TABLE kick_vote_keys (
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  seat smallint NOT NULL,
  idempotency_key uuid NOT NULL,
  vote_id uuid NOT NULL,
  PRIMARY KEY (game_id, seat, idempotency_key)
);
