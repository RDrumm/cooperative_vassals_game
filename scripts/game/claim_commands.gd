class_name ClaimCommands
extends RefCounted
## The calls about claiming an outer town with a supply Wagon (#505), a part of `GameService`: it
## shares that one's idempotency keys and its way of sending with them.
##
## A send whose outcome is unknown keeps its key, so that pressing again cannot pay twice. The key
## is dropped once a view shows what became of it: a Wagon on its way to the town, the town claimed,
## or a lost Wagon that was not known at the first send.

## `GameService`'s keyed send, the keys it keeps by signature and its session.
var _send_keyed: Callable
var _pending_keys: Dictionary
var _session: Session
## The unanswered sends, by signature: the ids of the Wagons already lost at the first send.
var _unanswered: Dictionary[String, Array] = { }
var _sending: bool = false


func _init(send_keyed: Callable, pending_keys: Dictionary, session: Session) -> void:
	_send_keyed = send_keyed
	_pending_keys = pending_keys
	_session = session


## What claiming the town on `space` would take:
## `{"result": ApiResult, "preview": ClaimPreview}`. It changes nothing. The preview is null when
## the server refuses the town (`result` says why) or the body was unusable.
func preview(game_id: String, space: String) -> Dictionary:
	var result := await _session.request("GET", _path(game_id, space))
	var found: ClaimPreview = null
	if result.ok:
		found = ClaimPreview.parse(result.body)
		if found == null:
			result = ApiResult.bad_json_failure(result.status)
	return { "result": result, "preview": found }


## Sends the supply Wagon that claims the town on `space`; `view` is what the player sees. Only one
## of these commands runs at a time.
func send(game_id: String, space: String, view: GameView) -> ApiResult:
	if _sending:
		return ApiResult.failure(0, "busy", "A Wagon is already being sent.", ApiResult.KIND_LOCAL)
	var signature := _signature(game_id, space)
	if not _pending_keys.has(signature):
		_unanswered[signature] = _lost_wagons(view)
	_sending = true
	var result: ApiResult = await _send_keyed.call(signature, _path(game_id, space), { })
	_sending = false
	if not result.is_retryable():
		_unanswered.erase(signature)
	return result


## Drops the unanswered sends that `view` settles.
func settle(game_id: String, view: GameView) -> void:
	for signature: String in _unanswered.keys():
		if not signature.begins_with(_signature(game_id, "")):
			continue
		var space := signature.trim_prefix(_signature(game_id, ""))
		var known: Array = _unanswered[signature]
		var lost := _lost_wagons(view).any(func(id: String) -> bool: return not known.has(id))
		var claimed: bool = view.towns.get(space, GameView.UNCLAIMED) != GameView.UNCLAIMED
		if claimed or lost or view.has_own_wagon_to(space):
			_drop(signature)


## Forgets the game's unanswered sends, as the player leaves it.
func forget(game_id: String) -> void:
	for signature: String in _unanswered.keys():
		if signature.begins_with(_signature(game_id, "")):
			_drop(signature)


func _drop(signature: String) -> void:
	_pending_keys.erase(signature)
	_unanswered.erase(signature)


static func _lost_wagons(view: GameView) -> Array:
	var ids: Array = []
	for loss in view.losses:
		if loss.kind == "wagon":
			ids.append(loss.unit_id)
	return ids


func _path(game_id: String, space: String) -> String:
	return "/games/%s/towns/%s/claim" % [game_id, space.uri_encode()]


func _signature(game_id: String, space: String) -> String:
	return "town_claim|%s|%s" % [game_id, space]
