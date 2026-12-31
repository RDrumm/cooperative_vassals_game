class_name ServerClock
extends RefCounted
## Game time as the server reports it (milliseconds). Every response carries `serverTime`; the
## reading is re-anchored to the device clock once per accepted refresh, and the full view adds
## the clock's speed and paused flag so game time moves at the right rate in between. Everything
## shown about time (travel positions, the game clock label, later ETAs) is read through `now_ms`,
## never from the device clock alone.

var synced: bool = false
## The game clock's speed multiplier (1.0 is real time) and whether it is paused, as last seen.
var speed: float = 1.0
var paused: bool = false
var _anchor_server_ms: int = 0
var _anchor_device_ms: int = 0
## While the clock runs at an unchanged speed, game time never reads below this (see `observe`).
var _floor_ms: int = 0


## The device clock in milliseconds since the Unix epoch.
static func device_now_ms() -> int:
	return int(Time.get_unix_time_from_system() * 1000.0)


## "H:MM:SS" for a game time in milliseconds.
static func format_game_time(ms: int) -> String:
	var total := maxi(ms, 0) / 1000
	return "%d:%02d:%02d" % [total / 3600, (total / 60) % 60, total % 60]


## "5 min", "2 h" or "2 h 5 min" for a number of whole minutes.
static func format_minutes(minutes: int) -> String:
	if minutes < 60:
		return "%d min" % minutes
	if minutes % 60 == 0:
		return "%d h" % (minutes / 60)
	return "%d h %d min" % [minutes / 60, minutes % 60]


## The game time `ms` still to go, as `format_minutes` rounded up to the whole minute. Never
## "0 min": what is shown with it is still pending.
static func format_left(ms: int) -> String:
	return format_minutes((maxi(ms, 1) + 59999) / 60000)


## How long before `now_ms` the game time `then_ms` was, rounded down: "just now", "5 min ago",
## "2 h 5 min ago", and from a day on whole days.
static func format_ago(then_ms: int, now_ms: int) -> String:
	var minutes := maxi(now_ms - then_ms, 0) / 60000
	if minutes < 1:
		return "just now"
	if minutes < 24 * 60:
		return "%s ago" % format_minutes(minutes)
	var days := minutes / (24 * 60)
	return "1 day ago" if days == 1 else "%d days ago" % days


## Records that the server said it was `server_time_ms` when the device clock read `device_ms`, with
## the game clock running at `p_speed` times real time (or held still when `p_paused`). A view
## carries both; between views the clock follows them, so progress moves smoothly at any speed.
func observe(
		server_time_ms: int,
		device_ms: int,
		p_speed: float = 1.0,
		p_paused: bool = false,
) -> void:
	# At high speed, network delay times the speed would step the shown time back at each refresh.
	# So while the clock runs at the same speed before and after, the old reading is a floor; a
	# pause, a resume or a speed change re-anchors fully.
	var keep_floor := synced and not paused and not p_paused and is_equal_approx(speed, p_speed)
	_floor_ms = now_ms(device_ms) if keep_floor else -1
	_anchor_server_ms = server_time_ms
	_anchor_device_ms = device_ms
	speed = p_speed
	paused = p_paused
	synced = true


## Records a new reading and keeps the speed and pause already known. An "unchanged" reply carries
## only the time, and a speed or pause change always moves the revision, so they still hold.
func observe_time(server_time_ms: int, device_ms: int) -> void:
	observe(server_time_ms, device_ms, speed, paused)


## Server time now, given the device clock reading: the last reading plus the device time since,
## times the speed, and nothing added while paused. It does not step back at a refresh that lands
## slightly behind the time already shown.
func now_ms(device_ms: int) -> int:
	if paused:
		return _anchor_server_ms
	var elapsed := maxi(device_ms - _anchor_device_ms, 0)
	return maxi(_anchor_server_ms + int(float(elapsed) * speed), _floor_ms)
