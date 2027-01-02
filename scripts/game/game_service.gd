class_name GameService
extends RefCounted
## The calls the game screens make, all through the signed-in `Session`. Commands carry a fresh
## idempotency key; a retry of a command that timed out (same game, recipient and text) reuses the
## key, so the server can never act twice.

## The commands of the seat's own towns.
var towns: TownCommands
## The commands of the hold's training queue.
var training: TrainingCommands
## The calls about sites and resource buildings.
var buildings: BuildingCommands
## The calls about claiming outer towns.
var claims: ClaimCommands
## The calls about what waits for a free bearer.
var queued: QueueCommands
var _session: Session
## Keys of commands whose outcome is unknown, by command signature.
var _pending_keys: Dictionary = { }
var _sending: bool = false
## The last order with an unknown outcome per game and unit: `{"destination": ..., "key": ...}`.
var _pending_orders: Dictionary = { }
var _sending_order: bool = false
var _voting: bool = false
var _building: bool = false
var _claiming: bool = false


func _init(p_session: Session) -> void:
	_session = p_session
	towns = TownCommands.new(_send_keyed, _pending_keys)
	training = TrainingCommands.new(_send_keyed, _pending_keys, _session)
	buildings = BuildingCommands.new(_send_keyed, _pending_keys, _session)
	claims = ClaimCommands.new(_send_keyed, _pending_keys, _session)
	queued = QueueCommands.new(_session, _forget_queued)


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


## Sends a message, with the space `place` on it unless that is "" (#577). Only one send runs at a
## time. A retry reuses its key only for the same recipient, text and place.
func send_message(game_id: String, to_seat: int, text: String, place: String = "") -> ApiResult:
	if _sending:
		return ApiResult.failure(0, "busy", "A message is already being sent.", ApiResult.KIND_LOCAL)
	var signature := _signature(game_id, to_seat, text, place)
	var key: String = _pending_keys.get(signature, "")
	if key.is_empty():
		key = IdempotencyKey.generate()
		_pending_keys[signature] = key
	var request := { "toSeat": to_seat, "body": text, "idempotencyKey": key }
	if not place.is_empty():
		request["place"] = place
	_sending = true
	var result := await _session.request("POST", "/games/%s/messages" % game_id, request)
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


## Whether an accepted order or message waits for a free bearer instead of having left (#496).
static func is_queued(result: ApiResult) -> bool:
	return result.ok and result.body.get("queued") == true


## Forgets the unanswered send that queued `item`, so sending the same again is a new command.
func _forget_queued(game_id: String, item: SendQueueState.Item) -> void:
	if item.kind == "message":
		_pending_keys.erase(_signature(game_id, item.to_seat, item.body, item.place))
		return
	var pending: Dictionary = _pending_orders.get("%s|%s" % [game_id, item.unit_id], { })
	if pending.get("destination") == item.destination:
		forget_order(game_id, item.unit_id)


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


## Adds the repair of a damaged space to the seat's build queue (#530). Only one build queue command
## runs at a time.
func add_repair(game_id: String, space: String) -> ApiResult:
	if _building:
		return _build_busy()
	_building = true
	var result := await _send_keyed(
		_build_signature(game_id, space),
		"/games/%s/builds" % game_id,
		{ "space": space },
	)
	_building = false
	return result


## Puts a waiting job in front of the waiting job `before`, or at the end when that is "".
func move_job(game_id: String, job_id: String, before: String) -> ApiResult:
	var target: Variant = null
	if not before.is_empty():
		target = before
	return await _send_job(game_id, job_id, "move", { "before": target })


## Takes a job off the queue. An unanswered add is forgotten: kept, its key would make the server
## answer a later one as a repeat and add nothing.
func remove_job(game_id: String, job_id: String) -> ApiResult:
	if not _building:
		for signature: String in _pending_keys.keys():
			if signature.begins_with(_build_signature(game_id, "")):
				_pending_keys.erase(signature)
	return await _send_job(game_id, job_id, "remove", { })


## Lets a job paused by the loss of its Builder be taken again.
func resume_job(game_id: String, job_id: String) -> ApiResult:
	return await _send_job(game_id, job_id, "resume", { })


## Drops the unanswered adds that `view` settles: those whose space is in the queue.
func settle_builds(game_id: String, view: GameView) -> void:
	for job in view.builds:
		_pending_keys.erase(_build_signature(game_id, job.space))


func _send_job(game_id: String, job_id: String, action: String, body: Dictionary) -> ApiResult:
	if _building:
		return _build_busy()
	_building = true
	var path := "/games/%s/builds/%s/%s" % [game_id, job_id, action]
	var result := await _session.request("POST", path, body)
	_building = false
	return result


func _build_busy() -> ApiResult:
	return ApiResult.failure(0, "busy", "A change is already being sent.", ApiResult.KIND_LOCAL)


func _build_signature(game_id: String, space: String) -> String:
	return "build|%s|%s" % [game_id, space]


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


func has_pending_key(game_id: String, to_seat: int, text: String, place: String = "") -> bool:
	return _pending_keys.has(_signature(game_id, to_seat, text, place))


func _signature(game_id: String, to_seat: int, text: String, place: String) -> String:
	return "%s|%d|%s|%s" % [game_id, to_seat, place, text]
