class_name HttpApiClient
extends ApiClient
## The only class that owns `HTTPRequest`. Each call gets its own request node, so calls can
## overlap.

const TIMEOUT_SECONDS := 15.0

var base_url: String
var _host: Node


## `p_host` is a node in the scene tree that will parent the request nodes.
func _init(p_host: Node, p_base_url: String) -> void:
	_host = p_host
	base_url = p_base_url.trim_suffix("/")


func send(
		method: String,
		path: String,
		body: Dictionary = { },
		token: String = "",
) -> ApiResult:
	var request := HTTPRequest.new()
	request.timeout = TIMEOUT_SECONDS
	_host.add_child(request)
	var headers := PackedStringArray(["Content-Type: application/json", "Accept: application/json"])
	if token != "":
		headers.append("Authorization: Bearer %s" % token)
	var http_method := HTTPClient.METHOD_GET
	var payload := ""
	if method == "POST":
		http_method = HTTPClient.METHOD_POST
		payload = JSON.stringify(body)
	var error := request.request(base_url + path, headers, http_method, payload)
	if error != OK:
		request.queue_free()
		return ApiResult.failure(0, "network_error", "Could not reach the server.")
	var completed: Array = await request.request_completed
	request.queue_free()
	var transport_result: int = completed[0]
	var status: int = completed[1]
	var raw: PackedByteArray = completed[3]
	if transport_result != HTTPRequest.RESULT_SUCCESS:
		return ApiResult.failure(0, "network_error", "Could not reach the server.")
	var parsed: Variant = JSON.parse_string(raw.get_string_from_utf8())
	var parsed_body: Dictionary = { }
	if parsed is Dictionary:
		parsed_body = parsed
	return ApiResult.from_response(status, parsed_body)
