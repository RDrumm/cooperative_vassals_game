-- Game time stands still while the server is down (design MH-24, decided 2026-12-12). The running server keeps one row
-- saying until when it counts as alive; the next start moves every running game's clock past the time after that.

CREATE TABLE server_heartbeat (
  -- One row at most: the server is a single process.
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  -- Wall time, in milliseconds since the Unix epoch.
  alive_until bigint NOT NULL
);
