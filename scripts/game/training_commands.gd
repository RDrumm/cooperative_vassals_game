class_name TrainingCommands
extends RefCounted
## The two commands of the hold's training queue (#508), a part of `GameService`: it shares that
## one's idempotency keys and its way of sending with them.
##
## An add whose outcome is unknown keeps its key, so that pressing again cannot pay twice. The same
## kind may be queued many times, so the key is dropped as soon as a view shows that the first job
## is in the queue (one of that kind that was not there at the first send) or may have finished
## unseen (the view is at least the kind's training time later than the first send).


## What is known of an add from its first send.
class Sent:
	extends RefCounted
	## The queue's job ids then.
	var queued: Array[String] = []
	## The earliest game time the added unit could be done.
	var done_at: int = 0

## `GameService`'s keyed send, the keys it keeps by signature and its session.
var _send_keyed: Callable
var _pending_keys: Dictionary
var _session: Session
## The unanswered adds, by signature.
var _unanswered: Dictionary[String, Sent] = { }
var _sending: bool = false


func _init(send_keyed: Callable, pending_keys: Dictionary, session: Session) -> void:
	_send_keyed = send_keyed
	_pending_keys = pending_keys
	_session = session


## Adds a unit of `kind` to the queue; `view` is what the player sees and `now_ms` the game time.
## Only one training command runs at a time.
func add(game_id: String, kind: String, view: GameView, now_ms: int) -> ApiResult:
	if _sending:
		return _busy()
	var signature := _signature(game_id, kind)
	if not _pending_keys.has(signature):
		_unanswered[signature] = _sent(kind, view.training, now_ms)
	_sending = true
	var path := "/games/%s/training" % game_id
	var result: ApiResult = await _send_keyed.call(signature, path, { "kind": kind })
	_sending = false
	if not result.is_retryable():
		_unanswered.erase(signature)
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
	for signature: String in _unanswered.keys():
		if not signature.begins_with(_signature(game_id, "")):
			continue
		var sent := _unanswered[signature]
		var queued := view.training.queue.any(
			func(job: TrainingState.Job) -> bool:
				return signature == _signature(game_id, job.kind) and not sent.queued.has(job.id)
		)
		if queued or view.server_time >= sent.done_at:
			_drop(signature)


## Forgets the game's unanswered adds, as the player leaves it.
func forget(game_id: String) -> void:
	for signature: String in _unanswered.keys():
		if signature.begins_with(_signature(game_id, "")):
			_drop(signature)


func _drop(signature: String) -> void:
	_pending_keys.erase(signature)
	_unanswered.erase(signature)


func _sent(kind: String, training: TrainingState, now_ms: int) -> Sent:
	var sent := Sent.new()
	for job in training.queue:
		sent.queued.append(job.id)
	sent.done_at = now_ms
	for offer in training.offers:
		if offer.kind == kind:
			sent.done_at += offer.duration_ms
	return sent


func _signature(game_id: String, kind: String) -> String:
	return "train|%s|%s" % [game_id, kind]


func _busy() -> ApiResult:
	return ApiResult.failure(0, "busy", "A change is already being sent.", ApiResult.KIND_LOCAL)
