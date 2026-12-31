class_name TrainingCommands
extends RefCounted
## The two commands of the hold's training queue (#508), a part of `GameService`: it shares that
## one's idempotency keys and its way of sending with them.
##
## An add whose outcome is unknown keeps its key, so that pressing again cannot pay twice. The same
## kind may be queued many times, so the key is dropped as soon as a view shows a job of that kind
## that was not in the queue when the add was first sent.

## `GameService`'s keyed send, the keys it keeps by signature and its session.
var _send_keyed: Callable
var _pending_keys: Dictionary
var _session: Session
## The queue's job ids when an unanswered add was first sent, by signature.
var _queued_before: Dictionary[String, Array] = { }
var _sending: bool = false


func _init(send_keyed: Callable, pending_keys: Dictionary, session: Session) -> void:
	_send_keyed = send_keyed
	_pending_keys = pending_keys
	_session = session


## Adds a unit of `kind` to the queue, which holds `queue` as the player sees it. Only one
## training command runs at a time.
func add(game_id: String, kind: String, queue: Array[TrainingState.Job]) -> ApiResult:
	if _sending:
		return _busy()
	var signature := _signature(game_id, kind)
	if not _pending_keys.has(signature):
		_queued_before[signature] = queue.map(func(job: TrainingState.Job) -> String: return job.id)
	_sending = true
	var path := "/games/%s/training" % game_id
	var result: ApiResult = await _send_keyed.call(signature, path, { "kind": kind })
	_sending = false
	if not result.is_retryable():
		_queued_before.erase(signature)
	return result


## Takes a unit out of the queue. Unanswered adds are forgotten: kept, a key could be answered
## with the cancelled job and add nothing.
func cancel(game_id: String, job_id: String) -> ApiResult:
	if _sending:
		return _busy()
	forget(game_id)
	_sending = true
	var path := "/games/%s/training/%s/cancel" % [game_id, job_id]
	var result := await _session.request("POST", path, { })
	_sending = false
	return result


## Drops the unanswered adds that `view` settles.
func settle(game_id: String, view: GameView) -> void:
	for signature: String in _queued_before.keys():
		for job in view.training.queue:
			if signature != _signature(game_id, job.kind):
				continue
			if not _queued_before[signature].has(job.id):
				_drop(signature)
				break


## Forgets the game's unanswered adds, as the player leaves it.
func forget(game_id: String) -> void:
	for signature: String in _queued_before.keys():
		if signature.begins_with(_signature(game_id, "")):
			_drop(signature)


func _drop(signature: String) -> void:
	_pending_keys.erase(signature)
	_queued_before.erase(signature)


func _signature(game_id: String, kind: String) -> String:
	return "train|%s|%s" % [game_id, kind]


func _busy() -> ApiResult:
	return ApiResult.failure(0, "busy", "A change is already being sent.", ApiResult.KIND_LOCAL)
