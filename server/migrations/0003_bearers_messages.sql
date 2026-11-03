-- Bearers and timed messages (docs/architecture.md C1). Times are game-time milliseconds, like the event queue.
CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL,
  sender_seat smallint NOT NULL,
  recipient_seat smallint NOT NULL,
  body text NOT NULL,
  sent_at bigint NOT NULL CHECK (sent_at >= 0),
  -- Null until the bearer reaches the recipient's hold. The body is only ever shown to the recipient once set.
  delivered_at bigint CHECK (delivered_at IS NULL OR delivered_at >= sent_at),
  -- The client's key for the send command; a repeat returns this row instead of creating another.
  idempotency_key uuid NOT NULL,
  FOREIGN KEY (game_id, sender_seat) REFERENCES seats (game_id, index) ON DELETE CASCADE,
  FOREIGN KEY (game_id, recipient_seat) REFERENCES seats (game_id, index) ON DELETE CASCADE,
  CHECK (sender_seat <> recipient_seat),
  UNIQUE (game_id, sender_seat, idempotency_key)
);
CREATE INDEX messages_recipient ON messages (game_id, recipient_seat);

CREATE TABLE bearers (
  game_id uuid NOT NULL,
  seat smallint NOT NULL,
  slot smallint NOT NULL CHECK (slot >= 0),
  state text NOT NULL DEFAULT 'at_hold' CHECK (state IN ('at_hold', 'outbound', 'returning')),
  message_id uuid REFERENCES messages (id) ON DELETE SET NULL,
  -- The spaces from the sender's hold to the recipient's hold. `from_index` and `to_index` are the hop in progress
  -- (adjacent entries of route); the bearer is on that edge between departed_at and arrives_at.
  route text[],
  from_index smallint,
  to_index smallint,
  departed_at bigint,
  arrives_at bigint,
  PRIMARY KEY (game_id, seat, slot),
  FOREIGN KEY (game_id, seat) REFERENCES seats (game_id, index) ON DELETE CASCADE,
  CHECK (
    (state = 'at_hold' AND route IS NULL AND from_index IS NULL AND to_index IS NULL
       AND departed_at IS NULL AND arrives_at IS NULL)
    OR (state <> 'at_hold' AND route IS NOT NULL AND from_index IS NOT NULL AND to_index IS NOT NULL
       AND departed_at IS NOT NULL AND arrives_at >= departed_at)
  )
);

-- Games created before this migration get their bearers now (createGame does it for new ones).
INSERT INTO bearers (game_id, seat, slot)
SELECT s.game_id, s.index, slot
FROM seats s
JOIN games g ON g.id = s.game_id
CROSS JOIN LATERAL generate_series(0, (g.config ->> 'bearers_per_seat')::int - 1) AS slot;
