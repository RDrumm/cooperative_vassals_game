-- Orders carried by bearers (docs/architecture.md C2, issue #198). Times are game-time milliseconds.
CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL,
  sender_seat smallint NOT NULL,
  -- No foreign key to units: an order outlives a unit that is removed while its bearer is on the way.
  unit_id uuid NOT NULL,
  destination text NOT NULL,
  sent_at bigint NOT NULL CHECK (sent_at >= 0),
  -- Per unit and strictly increasing: the send time, or one more than the last number issued when that is later.
  seq bigint NOT NULL CHECK (seq >= sent_at),
  -- The client's key for the send command; a repeat returns this row instead of creating another.
  idempotency_key uuid NOT NULL,
  FOREIGN KEY (game_id, sender_seat) REFERENCES seats (game_id, index) ON DELETE CASCADE,
  UNIQUE (game_id, sender_seat, idempotency_key),
  UNIQUE (game_id, unit_id, seq)
);

-- The highest order number the unit has received; null until the first order reaches it.
ALTER TABLE units ADD COLUMN order_seq bigint;

-- A bearer carries a message, an order, or nothing.
ALTER TABLE bearers
  ADD COLUMN order_id uuid REFERENCES orders (id) ON DELETE SET NULL,
  ADD CONSTRAINT bearers_one_payload CHECK (message_id IS NULL OR order_id IS NULL);
