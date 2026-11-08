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


## Fetches the view:
## `{"result": ApiResult, "view": GameView, "unchanged": bool, "server_time": int}`.
## With `since` >= 0 the server may answer that the view is still at that revision; then
## `unchanged` is true, `view` is null and `server_time` is the server's clock. The view is null
## (and `unchanged` false) when the request failed or the body was unusable (then `result` is a
## bad-JSON failure).
func fetch_view(game_id: String, since: int = -1) -> Dictionary:
	var path := "/games/%s/view" % game_id
	if since >= 0:
		path += "?since=%d" % since
	var result := await _session.request("GET", path)
	if not result.ok:
		return _view_answer(result, null, false, 0)
	if since >= 0 and result.body.get("unchanged") == true:
		var revision: Variant = result.body.get("revision")
		var server_time: Variant = result.body.get("serverTime")
		if GameView.is_num(revision) and GameView.is_num(server_time) and int(revision) == since:
			return _view_answer(result, null, true, int(server_time))
		return _view_answer(ApiResult.bad_json_failure(result.status), null, false, 0)
	var view := GameView.parse(result.body)
	if view == null:
		return _view_answer(ApiResult.bad_json_failure(result.status), null, false, 0)
	return _view_answer(result, view, false, view.server_time)


func _view_answer(
		result: ApiResult,
		view: GameView,
		unchanged: bool,
		server_time: int,
) -> Dictionary:
	return { "result": result, "view": view, "unchanged": unchanged, "server_time": server_time }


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
