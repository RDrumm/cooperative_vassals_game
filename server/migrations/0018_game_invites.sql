-- The host and the invite code of a running game (#302, design MH-13, architecture D1). One row per game. Games created
-- before this migration get none (there are no running games, 2026-12-13), so they have no host.
CREATE TABLE game_invites (
  game_id uuid PRIMARY KEY REFERENCES games (id) ON DELETE CASCADE,
  -- Null once no seat with a player remains: nobody holds the role and no code works.
  host_seat smallint,
  -- AES-256-GCM of the code under the server's key, so the host can read it again. Null until the host first reads it,
  -- and again after every change of host.
  code_encrypted bytea,
  -- Keyed hash of the code: how a claim finds its game.
  code_hash bytea UNIQUE,
  FOREIGN KEY (game_id, host_seat) REFERENCES seats (game_id, index) ON DELETE CASCADE,
  CHECK ((code_encrypted IS NULL) = (code_hash IS NULL)),
  CHECK (host_seat IS NOT NULL OR code_hash IS NULL)
);

-- Idempotency keys of successful claims (F2), per account: a claimant holds no seat before its claim.
CREATE TABLE claim_keys (
  account_id uuid NOT NULL REFERENCES accounts (id),
  idempotency_key uuid NOT NULL,
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  seat smallint NOT NULL,
  PRIMARY KEY (account_id, idempotency_key)
);
