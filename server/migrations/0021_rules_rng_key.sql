-- The rules draw from their own secret instead of a state that started as the map seed, which players can work out
-- from the terrain (#340). Draw n is HMAC-SHA256(rng_key, n); games.rng_counter is how many have been made.
-- The key has a table of its own: a database error about a games row quotes the whole row, and may be logged.
CREATE TABLE game_rng_keys (
  game_id uuid PRIMARY KEY REFERENCES games (id) ON DELETE CASCADE,
  rng_key bytea NOT NULL CHECK (octet_length(rng_key) = 32)
);

-- Every existing game gets a key of its own (designer, 2026-12-25). gen_random_uuid uses the server's strong random
-- source; two of them hold 244 random bits, and the hash spreads them over the key's 32 bytes.
INSERT INTO game_rng_keys (game_id, rng_key)
  SELECT id, sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())) FROM games;

-- The upper limit is the largest whole number the server holds exactly.
ALTER TABLE games ADD COLUMN rng_counter bigint NOT NULL DEFAULT 0 CHECK (rng_counter BETWEEN 0 AND 9007199254740991);
ALTER TABLE games DROP COLUMN rng_state;
