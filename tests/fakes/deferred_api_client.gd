class_name DeferredApiClient
extends ApiClient
## Test double whose answers are released by hand, so a test can make answers arrive late or out of
## order. Each call waits until the test calls `answer` with its index.


class Gate:
	extends RefCounted
	signal released
	var result: ApiResult = null


var calls: Array[Dictionary] = []
var _gates: Array[Gate] = []


func send(
		method: String,
		path: String,
		body: Dictionary = { },
		token: String = "",
) -> ApiResult:
	calls.append({ "method": method, "path": path, "body": body, "token": token })
	var gate := Gate.new()
	_gates.append(gate)
	await gate.released
	return gate.result


## Releases call number `index` (0 is the first call made) with `result`.
func answer(index: int, result: ApiResult) -> void:
	var gate := _gates[index]
	gate.result = result
	gate.released.emit()
