class_name BuildingCommands
extends RefCounted
## The calls about sites and resource buildings (#506), a part of `GameService`: it shares that
## one's idempotency keys and its way of sending with them. An add's key starts like a repair's, so
## removing a queued job forgets it too.

## `GameService`'s keyed send, the keys it keeps by signature and its session.
var _send_keyed: Callable
var _pending_keys: Dictionary
var _session: Session
var _sending: bool = false


func _init(send_keyed: Callable, pending_keys: Dictionary, session: Session) -> void:
	_send_keyed = send_keyed
	_pending_keys = pending_keys
	_session = session


## What a building of `kind` on `space` would take and make:
## `{"result": ApiResult, "preview": BuildPreview}`. It changes nothing. The preview is null when
## the server refuses the place (`result` says why) or the body was unusable.
func preview(game_id: String, space: String, kind: String) -> Dictionary:
	var path := "/games/%s/builds/preview?space=%s&building=%s" % [
		game_id,
		space.uri_encode(),
		kind.uri_encode(),
	]
	var result := await _session.request("GET", path)
	var found: BuildPreview = null
	if result.ok:
		found = BuildPreview.parse(result.body)
		if found == null:
			result = ApiResult.bad_json_failure(result.status)
	return { "result": result, "preview": found }


## Adds the building to the seat's build queue. Only one of these commands runs at a time.
func add(game_id: String, space: String, kind: String) -> ApiResult:
	if _sending:
		return _busy()
	_sending = true
	var result: ApiResult = await _send_keyed.call(
		_signature(game_id, space, kind),
		"/games/%s/builds" % game_id,
		{ "space": space, "building": kind },
	)
	_sending = false
	return result


## Removes the seat's own site or building, and with it its job. An unanswered add on the space is
## forgotten: kept, its key would make the server answer a later one as a repeat and add nothing.
func remove(game_id: String, space: String) -> ApiResult:
	if _sending:
		return _busy()
	_forget_space(game_id, space)
	_sending = true
	var path := "/games/%s/buildings/%s/remove" % [game_id, space.uri_encode()]
	var result := await _session.request("POST", path, { })
	_sending = false
	return result


## Drops the unanswered adds that `view` settles: those it shows as a job, a site or a building.
func settle(game_id: String, view: GameView) -> void:
	for job in view.builds:
		if job.kind == "build":
			_pending_keys.erase(_signature(game_id, job.space, job.building))
	for building in view.buildings.own:
		_pending_keys.erase(_signature(game_id, building.space, building.kind))


func _forget_space(game_id: String, space: String) -> void:
	var prefix := _signature(game_id, space, "")
	for signature: String in _pending_keys.keys():
		if signature.begins_with(prefix):
			_pending_keys.erase(signature)


func _signature(game_id: String, space: String, kind: String) -> String:
	return "build|%s|%s|%s" % [game_id, space, kind]


func _busy() -> ApiResult:
	return ApiResult.failure(0, "busy", "A change is already being sent.", ApiResult.KIND_LOCAL)
