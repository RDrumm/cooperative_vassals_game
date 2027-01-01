-- A destroyed Wagon's owner learns its place only if they could see it at that moment (#586), as for a Builder (0035):
-- `space` is then null. Wagon losses noted before this keep their place (designer, 2026-12-31).
ALTER TABLE losses
  DROP CONSTRAINT losses_space_known,
  ADD CONSTRAINT losses_space_known CHECK (space IS NOT NULL OR kind IN ('bearer', 'builder', 'wagon'));
