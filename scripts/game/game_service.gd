class_name GameService
extends RefCounted
## The calls the game screens make, all through the signed-in `Session`. Commands carry a fresh
## idempotency key; a retry of a command that timed out (same game, recipient and text) reuses the
## key, so the server can never act twice.

var _session: Session
## Keys of commands whose outcome is unknown, by command signature.
var _pending_keys: Dictionary = { }
var _sending: bool = false


func _init(p_session: Session) -> void:
	_session = p_session


## The games this account has a seat in: `{"result": ApiResult, "games": Array[GameEntry]}`.
func list_games() -> Dictionary:
	var result := await _session.request("GET", "/games")
	var entries: Array[GameEntry] = []
	if result.ok:
		entries = GameEntry.parse_list(result.body)
	return { "result": result, "games": entries }


## Fetches the view: `{"result": ApiResult, "view": GameView}`. The view is null when the request
## failed or the body was unusable (then `result` is a bad-JSON failure).
func fetch_view(game_id: String) -> Dictionary:
	var result := await _session.request("GET", "/games/%s/view" % game_id)
	if not result.ok:
		return { "result": result, "view": null }
	var view := GameView.parse(result.body)
	if view == null:
		return { "result": ApiResult.bad_json_failure(result.status), "view": null }
	return { "result": result, "view": view }


## Sends a message. Only one send runs at a time.
func send_message(game_id: String, to_seat: int, text: String) -> ApiResult:
	if _sending:
		return ApiResult.failure(0, "busy", "A message is already being sent.", ApiResult.KIND_LOCAL)
	var signature := _signature(game_id, to_seat, text)
	var key: String = _pending_keys.get(signature, "")
	if key.is_empty():
		key = IdempotencyKey.generate()
		_pending_keys[signature] = key
	_sending = true
	var result := await _session.request(
		"POST",
		"/games/%s/messages" % game_id,
		{ "toSeat": to_seat, "body": text, "idempotencyKey": key },
	)
	_sending = false
	if not result.is_retryable():
		_pending_keys.erase(signature)
	return result


func has_pending_key(game_id: String, to_seat: int, text: String) -> bool:
	return _pending_keys.has(_signature(game_id, to_seat, text))


func _signature(game_id: String, to_seat: int, text: String) -> String:
	return "%s|%d|%s" % [game_id, to_seat, text]
