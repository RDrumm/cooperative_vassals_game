-- The inactivity kick (#299, design MH-13, architecture D1). A kick clears a seat's account and records the
-- (game, account) pair, which may never take a seat in that game again.

-- Game time (ms) the seat's account last opened the game (fetched its view); set when the account takes the seat.
ALTER TABLE seats ADD COLUMN last_opened_at bigint NOT NULL DEFAULT 0 CHECK (last_opened_at >= 0);

CREATE TABLE kicked_accounts (
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts (id),
  -- Game time of the kick.
  kicked_at bigint NOT NULL CHECK (kicked_at >= 0),
  PRIMARY KEY (game_id, account_id)
);

-- Enforced here rather than in one server function, so every way of seating an account (the claim flow of #302, a
-- hand edit in a database client) is refused alike.
CREATE FUNCTION seats_refuse_kicked_account() RETURNS trigger AS $$
BEGIN
  IF NEW.account_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM kicked_accounts WHERE game_id = NEW.game_id AND account_id = NEW.account_id) THEN
    RAISE EXCEPTION 'this account was kicked from this game'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'seats_no_kicked_account';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER seats_refuse_kicked_account BEFORE INSERT OR UPDATE OF game_id, account_id ON seats
  FOR EACH ROW EXECUTE FUNCTION seats_refuse_kicked_account();
