class_name ServerClock
extends RefCounted
## Game time as the server reports it (milliseconds). Every response carries `serverTime`; the
## offset to the device clock is recomputed once per accepted refresh, and everything shown about
## time (travel positions, the game clock label, later ETAs) is read through `now_ms`, never from
## the device clock alone.

var offset_ms: int = 0
var synced: bool = false


## The device clock in milliseconds since the Unix epoch.
static func device_now_ms() -> int:
	return int(Time.get_unix_time_from_system() * 1000.0)


## "H:MM:SS" for a game time in milliseconds.
static func format_game_time(ms: int) -> String:
	var total := maxi(ms, 0) / 1000
	return "%d:%02d:%02d" % [total / 3600, (total / 60) % 60, total % 60]


## Records that the server said it was `server_time_ms` when the device clock read `device_ms`.
func observe(server_time_ms: int, device_ms: int) -> void:
	offset_ms = server_time_ms - device_ms
	synced = true


## Server time now, given the device clock reading.
func now_ms(device_ms: int) -> int:
	return device_ms + offset_ms
