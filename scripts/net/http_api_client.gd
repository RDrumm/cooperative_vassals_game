class_name HttpApiClient
extends ApiClient
## The only class that owns `HTTPRequest`. Each call gets its own request node, so calls can
## overlap. The bearer token is the permanent device secret, so it is only ever sent over https
## (plain http is allowed only to this machine, unless `allow_cleartext` is set, which `Main` does
## only for debug builds,
## so a phone debug build can reach the PC over the home network; Android itself still refuses
## cleartext in a release
## export, see `docs/android.md`). Tests subclass this and override
## `_transport`, so the request building and the answer handling still run for real.

const TIMEOUT_SECONDS := 15.0
const LOOPBACK_HOSTS: Array[String] = ["127.0.0.1", "localhost", "[::1]"]
const VERSION_HEADER := "X-Client-Version"

var base_url: String
## Lets plain http go to any host. Off by default; `Main` turns it on only when
## `OS.is_debug_build()`.
var allow_cleartext: bool = false
var client_version: String
var _host: Node


## `p_host` is a node in the scene tree that will parent the request nodes.
func _init(p_host: Node, p_base_url: String, p_client_version: String = "") -> void:
	_host = p_host
	base_url = p_base_url.trim_suffix("/")
	client_version = p_client_version if not p_client_version.is_empty() else default_version()


## The client a build uses. Plain http to a non-local host is allowed only in a debug build (a phone
## on the home
## network); a release build keeps the https-or-this-machine rule.
static func for_build(p_host: Node, p_base_url: String, debug_build: bool) -> HttpApiClient:
	var client := HttpApiClient.new(p_host, p_base_url)
	client.allow_cleartext = debug_build
	return client


## The version in the project settings (`application/config/version`).
static func default_version() -> String:
	return str(ProjectSettings.get_setting("application/config/version", "0.0.0"))


## True for any https URL, and for http only when the host is this machine, or when
## `allow_cleartext` is set.
static func is_allowed_url(url: String, permit_cleartext: bool = false) -> bool:
	if url.begins_with("https://"):
		return url.length() > "https://".length()
	if not url.begins_with("http://"):
		return false
	var authority := url.trim_prefix("http://").get_slice("/", 0)
	# Userinfo ("name@host"), backslashes and blanks make the real host ambiguous: refuse them.
	for bad: String in ["@", "\\", " ", "\t", "?", "#"]:
		if authority.contains(bad):
			return false
	var host := authority
	var port := ""
	if authority.begins_with("["):
		host = authority.get_slice("]", 0) + "]"
		port = authority.trim_prefix(host)
	else:
		host = authority.get_slice(":", 0)
		port = authority.trim_prefix(host)
	if not port.is_empty() and not (port.begins_with(":") and port.substr(1).is_valid_int()):
		return false
	if host.is_empty():
		return false
	return permit_cleartext or LOOPBACK_HOSTS.has(host)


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


## The request headers: JSON, the client version, and the bearer token when there is one.
func build_headers(token: String) -> PackedStringArray:
	var headers := PackedStringArray(
		[
			"Content-Type: application/json",
			"Accept: application/json",
			"%s: %s" % [VERSION_HEADER, client_version],
		],
	)
	if token != "":
		headers.append("Authorization: Bearer %s" % token)
	return headers


func send(
		method: String,
		path: String,
		body: Dictionary = { },
		token: String = "",
) -> ApiResult:
	if not is_allowed_url(base_url, allow_cleartext):
		return ApiResult.failure(0, "insecure_url", "The server address must use https.")
	var http_method := method_for(method)
	if http_method == -1:
		return ApiResult.failure(0, "bad_method", "Unsupported request method: %s." % method)
	var payload := ""
	if method != "GET":
		payload = JSON.stringify(body)
	var response := await _transport(http_method, base_url + path, build_headers(token), payload)
	return interpret(response)


## Turns a transport answer into an `ApiResult`. The answer is `{"result": HTTPRequest.Result,
## "status": int, "body": PackedByteArray}`.
static func interpret(response: Dictionary) -> ApiResult:
	var transport_result: int = response.get("result", HTTPRequest.RESULT_CANT_CONNECT)
	if transport_result == HTTPRequest.RESULT_TIMEOUT:
		return ApiResult.timeout_failure()
	var status: int = response.get("status", 0)
	# With `max_redirects = 0` the engine reports 301, 302, 303, 305, 307 and 308 with this result,
	# not with success. It is the server's refusal to answer here, not a network failure.
	var unfollowed_redirect := (
		transport_result == HTTPRequest.RESULT_REDIRECT_LIMIT_REACHED
		and status >= 300
		and status < 400
	)
	if transport_result != HTTPRequest.RESULT_SUCCESS and not unfollowed_redirect:
		return ApiResult.network_failure()
	var raw: PackedByteArray = response.get("body", PackedByteArray())
	if status >= 300 and status < 400:
		return ApiResult.failure(status, "redirect_refused", "The server tried to redirect the request.")
	var json := JSON.new()
	if json.parse(raw.get_string_from_utf8()) == OK and json.data is Dictionary:
		var parsed_body: Dictionary = json.data
		return ApiResult.from_response(status, parsed_body)
	if status >= 200 and status < 300:
		return ApiResult.bad_json_failure(status)
	return ApiResult.from_response(status, { })


## A request node that never follows redirects, so the bearer token cannot be forwarded elsewhere.
func _new_request() -> HTTPRequest:
	var request := HTTPRequest.new()
	request.timeout = TIMEOUT_SECONDS
	request.max_redirects = 0
	return request


## The one place a request touches the network. Override in tests.
func _transport(
		http_method: int,
		url: String,
		headers: PackedStringArray,
		payload: String,
) -> Dictionary:
	var request := _new_request()
	_host.add_child(request)
	# Temporary logging, never headers or bodies. Remove when: the cause of #403 is seen on a phone (#403).
	var diag_path := url.trim_prefix(base_url)
	var diag_started := Time.get_ticks_msec()
	var error := request.request(url, headers, http_method as HTTPClient.Method, payload)
	print("DIAG403 %d request %s start error=%d" % [diag_started, diag_path, error])
	if error != OK:
		request.queue_free()
		return { "result": HTTPRequest.RESULT_CANT_CONNECT, "status": 0, "body": PackedByteArray() }
	var completed: Array = await request.request_completed
	request.queue_free()
	var transport_result: int = completed[0]
	var status: int = completed[1]
	print(
		"DIAG403 %d request %s done after %d ms: transport=%d status=%d" % [
			Time.get_ticks_msec(),
			diag_path,
			Time.get_ticks_msec() - diag_started,
			transport_result,
			status,
		]
	)
	var raw: PackedByteArray = completed[3]
	return { "result": transport_result, "status": status, "body": raw }
