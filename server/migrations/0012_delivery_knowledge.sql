-- What the sender of a message has learned of its delivery (design OQ-24, issue #123). The sender is shown
-- `delivered_at` only once one of these two is set. Times are game-time milliseconds.
ALTER TABLE messages
  -- The sender's vision covered the bearer on its way home, from the delivery instant on (`sightings.ts`).
  ADD COLUMN sender_saw_delivery boolean NOT NULL DEFAULT false,
  -- When the bearer got back to the sender's hold after delivering.
  ADD COLUMN bearer_returned_at bigint,
  ADD CONSTRAINT messages_seen_once_delivered CHECK (NOT sender_saw_delivery OR delivered_at IS NOT NULL),
  ADD CONSTRAINT messages_returned_after_delivery
    CHECK (bearer_returned_at IS NULL OR (delivered_at IS NOT NULL AND bearer_returned_at >= delivered_at));

-- Deliveries from before this migration were already shown to their senders and stay shown, except where the bearer
-- is still on its way home: those wait for it like any other.
UPDATE messages m SET sender_saw_delivery = true
WHERE m.delivered_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM bearers b WHERE b.message_id = m.id AND b.state = 'returning');
