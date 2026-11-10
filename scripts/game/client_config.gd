class_name ClientConfig
extends RefCounted
## Client tuning constants.

## The environment variable that sets the view refresh interval, in seconds.
const REFRESH_ENV_NAME := "CV_REFRESH_SEC"
## How often the open game screen asks the server for a fresh view when nothing else says.
## Stopgap: 5 s is quick for testing; architecture F1 targets 15 to 30 s.
## Remove when: push for out-of-app is proven (#125) and the playtest default is chosen.
## No issue yet.
const REFRESH_INTERVAL_SEC := 5.0
const MIN_REFRESH_SEC := 0.5
const MAX_REFRESH_SEC := 60.0


## Parses a refresh interval in seconds. Anything that is not a plain number from 0.5 to 60 (empty,
## text, NaN, infinity, out of range) gives the default.
static func parse_refresh_sec(raw: String) -> float:
	var text := raw.strip_edges()
	if not text.is_valid_float():
		return REFRESH_INTERVAL_SEC
	var value := text.to_float()
	if is_nan(value) or is_inf(value) or value < MIN_REFRESH_SEC or value > MAX_REFRESH_SEC:
		return REFRESH_INTERVAL_SEC
	return value


## The client's own refresh interval: `CV_REFRESH_SEC` if valid, else 5 seconds. A server-sent
## interval for the game wins over it.
static func refresh_interval_sec() -> float:
	return parse_refresh_sec(OS.get_environment(REFRESH_ENV_NAME))
