-- The generated map of each game (#334): written once at creation, read by every rule. A later generator change
-- leaves running games alone. Games created before this table cannot be loaded (old versions are not supported).
CREATE TABLE game_maps (
  game_id uuid PRIMARY KEY REFERENCES games (id) ON DELETE CASCADE,
  map jsonb NOT NULL,
  generator_version integer NOT NULL
);

CREATE FUNCTION game_maps_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a game map is written once and cannot be changed';
END;
$$;

CREATE TRIGGER game_maps_no_update BEFORE UPDATE ON game_maps FOR EACH ROW EXECUTE FUNCTION game_maps_immutable();
