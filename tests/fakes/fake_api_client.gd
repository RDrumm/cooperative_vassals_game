class_name FakeApiClient
extends ApiClient
## Test double: returns queued results in order and records every call.

var calls: Array[Dictionary] = []
var _queued: Array[ApiResult] = []


func queue(result: ApiResult) -> void:
	_queued.append(result)


## Drops the results not yet taken, for a test whose next call must get the next one queued.
func clear_queue() -> void:
	_queued.clear()


func send(
		method: String,
		path: String,
		body: Dictionary = { },
		token: String = "",
) -> ApiResult:
	calls.append({ "method": method, "path": path, "body": body, "token": token })
	if _queued.is_empty():
		return ApiResult.failure(0, "fake_empty", "No queued result.")
	return _queued.pop_front()
