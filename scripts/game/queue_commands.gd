class_name QueueCommands
extends RefCounted
## The calls about what waits for a free bearer (#496), a part of `GameService`. Neither carries an
## idempotency key: repeating one changes nothing more. Only one runs at a time.

var _session: Session
## `GameService`'s way to drop the key of an unanswered send: `(game_id, item)`.
var _forget: Callable
var _sending: bool = false


func _init(session: Session, forget: Callable) -> void:
	_session = session
	_forget = forget


## Puts the waiting item in front of the waiting item `before`, or at the end when that is "".
func move(game_id: String, item_id: String, before: String) -> ApiResult:
	var target: Variant = null
	if not before.is_empty():
		target = before
	return await _send(game_id, item_id, "move", { "before": target })


## Takes the item off the list. An unanswered send of the same thing is forgotten: kept, its key
## would make the server answer a later one as a repeat and queue nothing.
func remove(game_id: String, item: SendQueueState.Item) -> ApiResult:
	if not _sending:
		_forget.call(game_id, item)
	return await _send(game_id, item.id, "remove", { })


func _send(game_id: String, item_id: String, action: String, body: Dictionary) -> ApiResult:
	if _sending:
		return ApiResult.failure(0, "busy", "A change is already being sent.", ApiResult.KIND_LOCAL)
	_sending = true
	var path := "/games/%s/queued/%s/%s" % [game_id, item_id.uri_encode(), action]
	var result := await _session.request("POST", path, body)
	_sending = false
	return result
