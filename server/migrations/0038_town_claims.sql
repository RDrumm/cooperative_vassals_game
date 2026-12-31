-- Claiming an outer town (#505, design MH-25): a supply Wagon with `claim` set is on its way to an unclaimed town
-- reserved for its seat, which is the seat's when it arrives. One at a time per town (designer, 2026-12-27).
ALTER TABLE wagons ADD COLUMN claim boolean NOT NULL DEFAULT false;
ALTER TABLE wagons ADD CONSTRAINT wagons_claim_is_for_a_town CHECK (NOT claim OR site_id IS NULL);
CREATE UNIQUE INDEX wagons_one_claim_per_town ON wagons (game_id, destination) WHERE claim;
