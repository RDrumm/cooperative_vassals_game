-- Push notifications (issue #57, architecture F1). Device tokens belong to an account; a token is unique.
CREATE TABLE device_tokens (
  token text PRIMARY KEY CHECK (char_length(token) BETWEEN 1 AND 4096),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform = 'android'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX device_tokens_account ON device_tokens (account_id, created_at);

-- One row per delivered message, written in the settle's transaction (so it commits or rolls back with the delivery).
-- The primary key is what makes a push happen at most once per delivery, however often a settle is retried.
-- The dispatcher deletes a row when it claims it, then sends outside any transaction.
CREATE TABLE push_outbox (
  message_id uuid PRIMARY KEY REFERENCES messages (id) ON DELETE CASCADE,
  game_id uuid NOT NULL,
  recipient_seat smallint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
