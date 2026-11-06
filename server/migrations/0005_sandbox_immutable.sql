-- A game's sandbox flag is set when it is created and never changes (docs/architecture.md 10.2): QA commands rely on it.
CREATE FUNCTION games_sandbox_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW.sandbox IS DISTINCT FROM OLD.sandbox THEN
    RAISE EXCEPTION 'games.sandbox cannot be changed after the game is created';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER games_sandbox_immutable BEFORE UPDATE OF sandbox ON games
  FOR EACH ROW EXECUTE FUNCTION games_sandbox_immutable();
