class_name GameService
extends RefCounted
## The calls the game screens make, all through the signed-in `Session`. Commands carry a fresh
## idempotency key; a retry of a command that timed out (same game, recipient and text) reuses the
## key, so the server can never act twice.

var _session: Session
## Keys of commands whose outcome is unknown, by command signature.
var _pending_keys: Dictionary = { }
var _sending: bool = false
## The last order with an unknown outcome per game and unit: `{"destination": ..., "key": ...}`.
var _pending_orders: Dictionary = { }
var _sending_order: bool = false
var _voting: bool = false
var _towning: bool = false
var _claiming: bool = false


func _init(p_session: Session) -> void:
	_session = p_session


## The games this account has a seat in and the ids of the games it was removed from:
## `{"result": ApiResult, "games": Array[GameEntry], "removed": Array[String]}`.
func list_games() -> Dictionary:
	var result := await _session.request("GET", "/games")
	var entries: Array[GameEntry] = []
	var removed: Array[String] = []
	if result.ok:
		entries = GameEntry.parse_list(result.body)
		removed = GameEntry.parse_removed(result.body)
	return { "result": result, "games": entries, "removed": removed }


## Fetches the view:
## `{"result": ApiResult, "view": GameView, "unchanged": bool, "server_time": int}`.
## With `since` >= 0 the server may answer that the view is still at that revision; then
## `unchanged` is true, `view` is null and `server_time` is the server's clock. The view is null
## (and `unchanged` false) when the request failed or the body was unusable (then `result` is a
## bad-JSON failure). `known` is the view the caller holds: its map version goes in the request
## (`map=`) and the server then leaves out the spaces and terrain, which come from `known` (#341).
func fetch_view(game_id: String, since: int = -1, known: GameView = null) -> Dictionary:
	var path := "/games/%s/view" % game_id
	var query: Array[String] = []
	if since >= 0:
		query.append("since=%d" % since)
	if known != null and _is_map_version(known.map_version):
		query.append("map=%s" % known.map_version)
	if not query.is_empty():
		path += "?" + "&".join(query)
	var result := await _session.request("GET", path)
	if not result.ok:
		return _view_answer(result, null, false, 0)
	if since >= 0 and result.body.get("unchanged") == true:
		var revision: Variant = result.body.get("revision")
		var server_time: Variant = result.body.get("serverTime")
		if GameView.is_num(revision) and GameView.is_num(server_time) and int(revision) == since:
			return _view_answer(result, null, true, int(server_time))
		return _view_answer(ApiResult.bad_json_failure(result.status), null, false, 0)
	var view := GameView.parse(result.body, known)
	if view == null:
		return _view_answer(ApiResult.bad_json_failure(result.status), null, false, 0)
	return _view_answer(result, view, false, view.server_time)


## True when `text` has the server's map version format: lowercase hex, 1 to 64 characters. Anything
## else is not sent back, since the server would answer it with a 400.
static func _is_map_version(text: String) -> bool:
	if text.is_empty() or text.length() > 64:
		return false
	for index in text.length():
		if not "0123456789abcdef".contains(text[index]):
			return false
	return true


func _view_answer(
		result: ApiResult,
		view: GameView,
		unchanged: bool,
		server_time: int,
) -> Dictionary:
	return { "result": result, "view": view, "unchanged": unchanged, "server_time": server_time }


## Fetches this seat's past fights: `{"result": ApiResult, "log": FightLog}`. The log is null when
## the request failed or the body was unusable (then `result` is a bad-JSON failure).
func fetch_fights(game_id: String) -> Dictionary:
	var result := await _session.request("GET", "/games/%s/fights" % game_id)
	var fight_log: FightLog = null
	if result.ok:
		fight_log = FightLog.parse(result.body)
		if fight_log == null:
			result = ApiResult.bad_json_failure(result.status)
	return { "result": result, "log": fight_log }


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


## Orders a unit to a space (its own space means stop). Only one order send runs at a time. A retry
## of an order with an unknown outcome reuses its key; a different destination for the same unit
## gets a new key and forgets the old one, so going back to the first destination later is a new
## order and not a repeat the server would answer without acting. `forget_order` does the same when
## the player gives the order up.
func send_order(game_id: String, unit_id: String, destination: String) -> ApiResult:
	if _sending_order:
		return ApiResult.failure(0, "busy", "An order is already being sent.", ApiResult.KIND_LOCAL)
	var unit_key := "%s|%s" % [game_id, unit_id]
	var pending: Dictionary = _pending_orders.get(unit_key, { })
	if pending.get("destination") != destination:
		pending = { "destination": destination, "key": IdempotencyKey.generate() }
		_pending_orders[unit_key] = pending
	_sending_order = true
	var result := await _session.request(
		"POST",
		"/games/%s/orders" % game_id,
		{ "unitId": unit_id, "destination": destination, "idempotencyKey": pending["key"] },
	)
	_sending_order = false
	if not result.is_retryable():
		_pending_orders.erase(unit_key)
	return result


## Forgets the unit's unanswered order, so the next one gets a new key even for the same
## destination. Call it when the player gives the order up.
func forget_order(game_id: String, unit_id: String) -> void:
	_pending_orders.erase("%s|%s" % [game_id, unit_id])


## Starts a vote to kick `target_seat`. Only one vote command runs at a time.
func start_kick_vote(game_id: String, target_seat: int) -> ApiResult:
	return await _send_vote(
		_start_signature(game_id, target_seat),
		"/games/%s/kick-votes" % game_id,
		{ "targetSeat": target_seat },
	)


## Adds this seat's yes to an open vote.
func vote_yes(game_id: String, vote_id: String) -> ApiResult:
	return await _answer_vote(game_id, vote_id, "yes", "withdraw")


## Takes this seat's yes on an open vote back.
func withdraw_yes(game_id: String, vote_id: String) -> ApiResult:
	return await _answer_vote(game_id, vote_id, "withdraw", "yes")


## Sends `action` on a vote. An unanswered `opposite` is dropped first: kept, its key would make the
## server answer a later one as a repeat of the old one and change nothing.
func _answer_vote(game_id: String, vote_id: String, action: String, opposite: String) -> ApiResult:
	if not _voting:
		_pending_keys.erase("%s|%s|%s" % [opposite, game_id, vote_id])
	return await _send_vote(
		"%s|%s|%s" % [action, game_id, vote_id],
		"/games/%s/kick-votes/%s/%s" % [game_id, vote_id, action],
		{ },
	)


## Drops the unanswered vote starts that `view` settles: a seat with an open vote or a frozen seat.
## Kept, such a key would make the server answer a later start on that seat as a repeat of the old
## one and open no vote.
func settle_vote_starts(game_id: String, view: GameView) -> void:
	for vote in view.kick_votes:
		_pending_keys.erase(_start_signature(game_id, vote.target))
	for frozen in view.frozen_seats:
		_pending_keys.erase(_start_signature(game_id, frozen.seat))


## Forgets every unanswered vote start of the game. Call it when the player leaves the game: a vote
## can open and end while no view is read.
func forget_vote_starts(game_id: String) -> void:
	for signature: String in _pending_keys.keys():
		if signature.begins_with("start|%s|" % game_id):
			_pending_keys.erase(signature)


## Sets how often a town's line asks the hold for its good, in game hours; 0 is never.
func set_town_request(game_id: String, space: String, good: String, hours: int) -> ApiResult:
	return await _send_town(
		_town_signature(game_id, "request", space, good),
		str(hours),
		"/games/%s/towns/%s/request" % [game_id, space.uri_encode()],
		{ "good": good, "hours": hours },
	)


## Disables a town's line, or lets it work again.
func set_town_line_disabled(
		game_id: String,
		space: String,
		good: String,
		disabled: bool,
) -> ApiResult:
	return await _send_town(
		_town_signature(game_id, "disable", space, good),
		str(disabled),
		"/games/%s/towns/%s/disable" % [game_id, space.uri_encode()],
		{ "good": good, "disabled": disabled },
	)


## Drops the unanswered town commands that `view` settles: a line already as they would set it.
func settle_town_commands(game_id: String, view: GameView) -> void:
	for town in view.own_towns:
		for line in town.lines:
			var request := _town_signature(game_id, "request", town.space, line.good)
			_pending_keys.erase(request + str(line.request_hours))
			var disable := _town_signature(game_id, "disable", town.space, line.good)
			_pending_keys.erase(disable + str(line.disabled))


## Forgets the game's unanswered town commands, as the player leaves it.
func forget_town_commands(game_id: String) -> void:
	for signature: String in _pending_keys.keys():
		if signature.begins_with("town|%s|" % game_id):
			_pending_keys.erase(signature)


func _town_signature(game_id: String, kind: String, space: String, good: String) -> String:
	return "town|%s|%s|%s|%s|" % [game_id, kind, space, good]


## Only one town command runs at a time. An unanswered command for another value of the same
## control is dropped first: kept, its key would make the server answer a later one as a repeat
## and change nothing.
func _send_town(control: String, value: String, path: String, body: Dictionary) -> ApiResult:
	if _towning:
		return ApiResult.failure(0, "busy", "A change is already being sent.", ApiResult.KIND_LOCAL)
	for pending: String in _pending_keys.keys():
		if pending.begins_with(control) and pending != control + value:
			_pending_keys.erase(pending)
	_towning = true
	var result := await _send_keyed(control + value, path, body)
	_towning = false
	return result


## Takes over a frozen seat with an invite code as typed (the server reads any case, with or without
## the hyphen). A successful result's body holds `gameId` and `seat`.
func claim_seat(code: String) -> ApiResult:
	if _claiming:
		return ApiResult.failure(0, "busy", "A code is already being checked.", ApiResult.KIND_LOCAL)
	var signature := "claim|%s" % code.strip_edges().to_upper().replace("-", "")
	_claiming = true
	var result := await _send_keyed(signature, "/claims", { "code": code.strip_edges() })
	_claiming = false
	var seated := result.body.get("gameId") is String and GameView.is_num(result.body.get("seat"))
	if result.ok and not seated:
		return ApiResult.bad_json_failure(result.status)
	return result


func _send_vote(signature: String, path: String, body: Dictionary) -> ApiResult:
	if _voting:
		return ApiResult.failure(0, "busy", "A vote is already being sent.", ApiResult.KIND_LOCAL)
	_voting = true
	var result := await _send_keyed(signature, path, body)
	_voting = false
	return result


## Posts `body` with an idempotency key; a retry after an unknown outcome reuses the key.
func _send_keyed(signature: String, path: String, body: Dictionary) -> ApiResult:
	var key: String = _pending_keys.get(signature, "")
	if key.is_empty():
		key = IdempotencyKey.generate()
		_pending_keys[signature] = key
	var sent := body.duplicate()
	sent["idempotencyKey"] = key
	var result := await _session.request("POST", path, sent)
	if not result.is_retryable():
		_pending_keys.erase(signature)
	return result


func _start_signature(game_id: String, target_seat: int) -> String:
	return "start|%s|%d" % [game_id, target_seat]


func has_pending_key(game_id: String, to_seat: int, text: String) -> bool:
	return _pending_keys.has(_signature(game_id, to_seat, text))


func _signature(game_id: String, to_seat: int, text: String) -> String:
	return "%s|%d|%s" % [game_id, to_seat, text]
