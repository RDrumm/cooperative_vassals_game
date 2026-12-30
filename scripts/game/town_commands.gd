class_name TownCommands
extends RefCounted
## The two commands of a seat's own towns (#504), a part of `GameService`: it shares that one's
## idempotency keys and its way of sending with them.

## `GameService`'s keyed send, and the keys it keeps by signature.
var _send_keyed: Callable
var _pending_keys: Dictionary
var _sending: bool = false


func _init(send_keyed: Callable, pending_keys: Dictionary) -> void:
	_send_keyed = send_keyed
	_pending_keys = pending_keys


## Sets how often a town's line asks the hold for its good, in game hours; 0 is never.
func set_request(game_id: String, space: String, good: String, hours: int) -> ApiResult:
	return await _send(
		_signature(game_id, "request", space, good),
		str(hours),
		"/games/%s/towns/%s/request" % [game_id, space.uri_encode()],
		{ "good": good, "hours": hours },
	)


## Disables a town's line, or lets it work again.
func set_line_disabled(
		game_id: String,
		space: String,
		good: String,
		disabled: bool,
) -> ApiResult:
	return await _send(
		_signature(game_id, "disable", space, good),
		str(disabled),
		"/games/%s/towns/%s/disable" % [game_id, space.uri_encode()],
		{ "good": good, "disabled": disabled },
	)


## Drops the unanswered town commands that `view` settles: a line already as they would set it.
func settle(game_id: String, view: GameView) -> void:
	for town in view.own_towns:
		for line in town.lines:
			var request := _signature(game_id, "request", town.space, line.good)
			_pending_keys.erase(request + str(line.request_hours))
			var disable := _signature(game_id, "disable", town.space, line.good)
			_pending_keys.erase(disable + str(line.disabled))


## Forgets the game's unanswered town commands, as the player leaves it.
func forget(game_id: String) -> void:
	for signature: String in _pending_keys.keys():
		if signature.begins_with("town|%s|" % game_id):
			_pending_keys.erase(signature)


func _signature(game_id: String, kind: String, space: String, good: String) -> String:
	return "town|%s|%s|%s|%s|" % [game_id, kind, space, good]


## Only one town command runs at a time. An unanswered command for another value of the same
## control is dropped first: kept, its key would make the server answer a later one as a repeat
## and change nothing.
func _send(control: String, value: String, path: String, body: Dictionary) -> ApiResult:
	if _sending:
		return ApiResult.failure(0, "busy", "A change is already being sent.", ApiResult.KIND_LOCAL)
	for pending: String in _pending_keys.keys():
		if pending.begins_with(control) and pending != control + value:
			_pending_keys.erase(pending)
	_sending = true
	var result: ApiResult = await _send_keyed.call(control + value, path, body)
	_sending = false
	return result
