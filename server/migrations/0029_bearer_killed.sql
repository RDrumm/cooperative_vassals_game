-- The owner of a destroyed bearer is told (#444, design MH-22). A message whose bearer was destroyed while carrying it
-- is marked, and the loss is listed with the seat's other losses. `space` is null when the owner could not see the space
-- the bearer died in at that moment, so no later view can give it away. Bearers destroyed before this are not noted.
ALTER TABLE messages ADD COLUMN bearer_killed boolean NOT NULL DEFAULT false;

ALTER TABLE losses
  DROP CONSTRAINT losses_kind_check,
  ALTER COLUMN space DROP NOT NULL,
  ADD CONSTRAINT losses_kind_check CHECK (kind IN ('soldier', 'builder', 'bearer')),
  ADD CONSTRAINT losses_space_known CHECK (space IS NOT NULL OR kind = 'bearer');
