class_name FakeTransportClient
extends HttpApiClient
## Test double that runs the real request building and answer handling but replaces the one
## network method. Queue answers with `queue_answer`; every request is recorded in `requests`.

var requests: Array[Dictionary] = []
var _answers: Array[Dictionary] = []


func _init(p_base_url: String = "http://127.0.0.1:3000") -> void:
	super(null, p_base_url, "9.9.9")


func queue_answer(result: int, status: int, body_text: String) -> void:
	_answers.append({ "result": result, "status": status, "body": body_text.to_utf8_buffer() })


func _transport(
		http_method: int,
		url: String,
		headers: PackedStringArray,
		payload: String,
) -> Dictionary:
	requests.append({ "method": http_method, "url": url, "headers": headers, "payload": payload })
	if _answers.is_empty():
		return { "result": HTTPRequest.RESULT_CANT_CONNECT, "status": 0, "body": PackedByteArray() }
	return _answers.pop_front()
