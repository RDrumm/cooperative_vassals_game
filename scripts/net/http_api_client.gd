class_name HttpApiClient
extends ApiClient
## The only class that owns `HTTPRequest`. Each call gets its own request node, so calls can
## overlap. The bearer token is the permanent device secret, so it is only ever sent over https
## (plain http is allowed only to this machine, for development).

const TIMEOUT_SECONDS := 15.0
const LOOPBACK_HOSTS: Array[String] = ["127.0.0.1", "localhost", "[::1]"]

var base_url: String
var _host: Node


## `p_host` is a node in the scene tree that will parent the request nodes.
func _init(p_host: Node, p_base_url: String) -> void:
	_host = p_host
	base_url = p_base_url.trim_suffix("/")


## True for any https URL, and for http only when the host is this machine.
static func is_allowed_url(url: String) -> bool:
	if url.begins_with("https://"):
		return url.length() > "https://".length()
	if not url.begins_with("http://"):
		return false
	var authority := url.trim_prefix("http://").get_slice("/", 0)
	var host := authority
	if authority.begins_with("["):
		host = authority.get_slice("]", 0) + "]"
	else:
		host = authority.get_slice(":", 0)
	return LOOPBACK_HOSTS.has(host)


## Maps a method name to an `HTTPClient.METHOD_*` value, or -1 for one this client does not send.
static func method_for(method: String) -> int:
	match method:
		"GET":
			return HTTPClient.METHOD_GET
		"POST":
			return HTTPClient.METHOD_POST
		"PUT":
			return HTTPClient.METHOD_PUT
		"PATCH":
			return HTTPClient.METHOD_PATCH
		"DELETE":
			return HTTPClient.METHOD_DELETE
	return -1


func send(
		method: String,
		path: String,
		body: Dictionary = { },
		token: String = "",
) -> ApiResult:
	if not is_allowed_url(base_url):
		return ApiResult.failure(0, "insecure_url", "The server address must use https.")
	var http_method := method_for(method)
	if http_method == -1:
		return ApiResult.failure(0, "bad_method", "Unsupported request method: %s." % method)
	var request := HTTPRequest.new()
	request.timeout = TIMEOUT_SECONDS
	_host.add_child(request)
	var headers := PackedStringArray(["Content-Type: application/json", "Accept: application/json"])
	if token != "":
		headers.append("Authorization: Bearer %s" % token)
	var payload := ""
	if method != "GET" and method != "DELETE":
		payload = JSON.stringify(body)
	var error := request.request(base_url + path, headers, http_method as HTTPClient.Method, payload)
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
