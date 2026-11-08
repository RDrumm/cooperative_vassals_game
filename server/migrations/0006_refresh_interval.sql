-- A sandbox game's QA override of how often clients refresh the view, in milliseconds. Null means the client's own
-- default. The QA route accepts 0.5 to 60 seconds; the check keeps hand edits inside the same range.
ALTER TABLE games ADD COLUMN refresh_interval_ms integer
  CHECK (refresh_interval_ms IS NULL OR (refresh_interval_ms >= 500 AND refresh_interval_ms <= 60000));
