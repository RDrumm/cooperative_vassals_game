-- Orders and messages waiting for a free bearer (#496, design MH-02). A row is private to its seat and is deleted when
-- its bearer leaves, when it is removed, when its order's unit is gone and when its seat freezes. The `orders` or
-- `messages` row is made only when the bearer leaves, with this row's id, so nothing of a waiting one is where another
-- seat's reads look.
CREATE TABLE queued_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL,
  seat smallint NOT NULL,
  -- The order they leave in, lowest first.
  position integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('order', 'message')),
  unit_id uuid,
  destination text,
  recipient_seat smallint,
  body text,
  place text,
  idempotency_key uuid NOT NULL,
  FOREIGN KEY (game_id, seat) REFERENCES seats (game_id, index) ON DELETE CASCADE,
  CONSTRAINT queued_sends_fields CHECK (
    CASE kind
      WHEN 'order' THEN unit_id IS NOT NULL AND destination IS NOT NULL
        AND recipient_seat IS NULL AND body IS NULL AND place IS NULL
      ELSE recipient_seat IS NOT NULL AND body IS NOT NULL AND unit_id IS NULL AND destination IS NULL
    END
  )
);
CREATE INDEX queued_sends_seat ON queued_sends (game_id, seat, position);

-- The key of every send that was queued, kept after it left or was removed, so a late retry answers the first reply and
-- queues nothing. `kind` keeps the two commands' keys apart, as the `orders` and `messages` tables do.
CREATE TABLE queued_send_keys (
  game_id uuid NOT NULL,
  seat smallint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('order', 'message')),
  idempotency_key uuid NOT NULL,
  item_id uuid NOT NULL,
  PRIMARY KEY (game_id, seat, kind, idempotency_key),
  FOREIGN KEY (game_id, seat) REFERENCES seats (game_id, index) ON DELETE CASCADE
);
