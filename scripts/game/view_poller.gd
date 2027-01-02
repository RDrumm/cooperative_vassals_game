class_name ViewPoller
extends RefCounted
## Keeps one game's view fresh while its screen is open. At most one request is in flight; a
## generation counter drops answers that arrive after `stop`; and a view with a lower revision than
## the one already held is dropped, so an older answer never replaces a newer one. Every accepted
## answer also re-syncs the server clock. Once a view is held, requests carry
## `since=<its revision>` and `map=<its map version>` (the server then leaves out the unchanging
## spaces and terrain); an "unchanged" answer keeps the view, re-syncs the clock and counts as
## accepted. The interval is the server's `refreshIntervalMs` for the game when the held view has
## one, else the client's own default; it is re-read on every tick, so a change applies without a
## restart.

signal view_changed(view: GameView)
signal refresh_failed(result: ApiResult)
## Every accepted answer, changed or not.
signal refresh_accepted

var view: GameView = null
var clock: ServerClock
## How many view requests were made, and which of them the last accepted answer was for.
var requests_made: int = 0
var accepted_request: int = 0

var _service: GameService
var _game_id: String
var _device_now: Callable
var _generation: int = 0
var _in_flight: bool = false
var _active: bool = false
var _elapsed: float = 0.0
var _default_interval: float


func _init(
		p_service: GameService,
		p_game_id: String,
		p_clock: ServerClock,
		p_device_now: Callable = Callable(ServerClock, "device_now_ms"),
		p_interval: float = ClientConfig.refresh_interval_sec(),
) -> void:
	_service = p_service
	_game_id = p_game_id
	clock = p_clock
	_device_now = p_device_now
	_default_interval = p_interval


## Starts polling; the first `tick` refreshes at once.
func start() -> void:
	_generation += 1
	_active = true
	_elapsed = current_interval()


## Stops polling. An answer still on its way is dropped.
func stop() -> void:
	_generation += 1
	_active = false


func is_in_flight() -> bool:
	return _in_flight


## Seconds between refreshes right now.
func current_interval() -> float:
	if view != null and view.refresh_interval_ms > 0:
		return float(view.refresh_interval_ms) / 1000.0
	return _default_interval


## Game time now, or `shown`'s own before the clock has a reading.
func game_now_ms(shown: GameView) -> int:
	if clock.synced:
		return clock.now_ms(int(_device_now.call()))
	return shown.server_time


## Called every frame with the frame time; refreshes when the interval has passed.
func tick(delta: float) -> void:
	if not _active:
		return
	_elapsed += delta
	if _elapsed >= current_interval():
		refresh()


## Asks for the view now, unless a request is already in flight.
func refresh() -> void:
	if _in_flight:
		return
	_elapsed = 0.0
	_in_flight = true
	requests_made += 1
	var generation := _generation
	# Once a view is held, ask only whether it is still current; the first request has no since.
	var since := view.revision if view != null else -1
	var answer := await _service.fetch_view(_game_id, since, view)
	_in_flight = false
	if generation != _generation:
		return
	var result: ApiResult = answer["result"]
	if answer["unchanged"]:
		var server_time: int = answer["server_time"]
		clock.observe_time(server_time, int(_device_now.call()))
		accepted_request = requests_made
		refresh_accepted.emit()
		return
	var fetched: GameView = answer["view"]
	if fetched == null:
		refresh_failed.emit(result)
		return
	if view != null and fetched.revision < view.revision:
		return
	accepted_request = requests_made
	var changed := view == null or fetched.revision > view.revision
	view = fetched
	var device_ms := int(_device_now.call())
	clock.observe(fetched.server_time, device_ms, fetched.clock_speed, fetched.clock_paused)
	refresh_accepted.emit()
	if changed:
		view_changed.emit(fetched)
