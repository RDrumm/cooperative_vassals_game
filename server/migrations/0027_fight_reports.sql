-- The combat log (#417). `fights.id` tells two fights in one space apart.
ALTER TABLE fights ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid();

-- One row per seat and round in which its own Soldiers rolled, filtered when written: a row holds only what that seat
-- may be told, so reading a seat's rows can't pick up another seat's secrets. `struck_unit` is set only for the seat's
-- own Soldier. `ended_at` is null while the seat still has a Soldier in the fight.
CREATE TABLE fight_reports (
  game_id uuid NOT NULL,
  seat smallint NOT NULL,
  fight_id uuid NOT NULL,
  space text NOT NULL,
  round_at bigint NOT NULL CHECK (round_at >= 0),
  soldiers smallint NOT NULL CHECK (soldiers > 0),
  hits smallint NOT NULL CHECK (hits >= 0 AND hits <= soldiers),
  struck_seat smallint,
  struck_unit uuid,
  struck_destroyed boolean,
  raider_destroyed boolean NOT NULL,
  ended_at bigint,
  PRIMARY KEY (game_id, seat, fight_id, round_at),
  FOREIGN KEY (game_id, seat) REFERENCES seats (game_id, index) ON DELETE CASCADE,
  CONSTRAINT fight_reports_struck CHECK (
    (struck_seat IS NULL) = (struck_destroyed IS NULL)
    AND (struck_unit IS NOT NULL) = (struck_seat IS NOT NULL AND struck_seat = seat)
  )
);
