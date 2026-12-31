-- A destroyed Builder's owner learns its place only if they could see it at that moment (#554), as for a bearer (0029):
-- `space` is then null. Builder losses noted before this keep their place (designer, 2026-12-30).
ALTER TABLE losses
  DROP CONSTRAINT losses_space_known,
  ADD CONSTRAINT losses_space_known CHECK (space IS NOT NULL OR kind IN ('bearer', 'builder'));
