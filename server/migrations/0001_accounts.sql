-- An account is a person with a device secret only (docs/architecture.md D1). Seats come later.
-- The secret itself is never stored: token_hash is the SHA-256 of the 32 random bytes handed out at registration.
CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name text NOT NULL,
  token_hash bytea NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
