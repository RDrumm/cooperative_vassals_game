extends GutTest
## Covers the typed failures of ApiResult and HttpApiClient through the overridable transport:
## success, network, timeout, 401, 4xx with the server message and code, 5xx and bad JSON, plus the
## request headers (including X-Client-Version) and the server address choice.


func _ok_body() -> String:
	return JSON.stringify({ "hello": "world" })


func _error_body(code: String, message: String) -> String:
	return JSON.stringify({ "error": { "code": code, "message": message } })


## A 2xx answer with a JSON object is a success carrying the body.
func test_success() -> void:
	var client := FakeTransportClient.new()
	client.queue_answer(HTTPRequest.RESULT_SUCCESS, 200, _ok_body())
	var result := await client.send("GET", "/x")
	assert_true(result.ok)
	assert_eq(result.kind, ApiResult.KIND_NONE)
	assert_eq(result.body.get("hello"), "world")


## A failed connection is a network failure, and it is worth retrying with the same key.
func test_network_failure() -> void:
	var client := FakeTransportClient.new()
	client.queue_answer(HTTPRequest.RESULT_CANT_CONNECT, 0, "")
	var result := await client.send("GET", "/x")
	assert_false(result.ok)
	assert_eq(result.kind, ApiResult.KIND_NETWORK)
	assert_true(result.is_retryable())


## A transport timeout is its own kind, also retryable.
func test_timeout_failure() -> void:
	var client := FakeTransportClient.new()
	client.queue_answer(HTTPRequest.RESULT_TIMEOUT, 0, "")
	var result := await client.send("GET", "/x")
	assert_eq(result.kind, ApiResult.KIND_TIMEOUT)
	assert_eq(result.error_code, "timeout")
	assert_true(result.is_retryable())


## A 401 is its own kind and is not retryable.
func test_unauthorized() -> void:
	var client := FakeTransportClient.new()
	client.queue_answer(HTTPRequest.RESULT_SUCCESS, 401, _error_body("unauthorized", "Sign in."))
	var result := await client.send("GET", "/x", { }, "tok")
	assert_eq(result.kind, ApiResult.KIND_UNAUTHORIZED)
	assert_eq(result.status, 401)
	assert_false(result.is_retryable())


## A 4xx keeps the server's code and message and is not retryable.
func test_client_error_keeps_server_message() -> void:
	var client := FakeTransportClient.new()
	var body := _error_body("no_bearer_available", "Every bearer is away.")
	client.queue_answer(HTTPRequest.RESULT_SUCCESS, 409, body)
	var result := await client.send("POST", "/x", { "a": 1 })
	assert_eq(result.kind, ApiResult.KIND_CLIENT_ERROR)
	assert_eq(result.error_code, "no_bearer_available")
	assert_eq(result.error_message, "Every bearer is away.")
	assert_false(result.is_retryable())


## A 5xx is its own kind and retryable, even when the body is not the error shape (a proxy page).
func test_server_error() -> void:
	var client := FakeTransportClient.new()
	client.queue_answer(HTTPRequest.RESULT_SUCCESS, 502, "<html>Bad gateway</html>")
	var result := await client.send("GET", "/x")
	assert_eq(result.kind, ApiResult.KIND_SERVER_ERROR)
	assert_eq(result.status, 502)
	assert_true(result.is_retryable())


## A 2xx answer that is not a JSON object is a bad-JSON failure, not a success with an empty body.
func test_bad_json() -> void:
	var client := FakeTransportClient.new()
	client.queue_answer(HTTPRequest.RESULT_SUCCESS, 200, "not json")
	var result := await client.send("GET", "/x")
	assert_false(result.ok)
	assert_eq(result.kind, ApiResult.KIND_BAD_JSON)
	client.queue_answer(HTTPRequest.RESULT_SUCCESS, 200, "[1, 2]")
	var array_result := await client.send("GET", "/x")
	assert_eq(array_result.kind, ApiResult.KIND_BAD_JSON)


## Every request carries the client version, the bearer token only when given, and a JSON body only
## for methods that have one.
func test_headers_and_payload() -> void:
	var client := FakeTransportClient.new()
	client.queue_answer(HTTPRequest.RESULT_SUCCESS, 200, _ok_body())
	await client.send("POST", "/games", { "k": "v" }, "tok-1")
	var request: Dictionary = client.requests[0]
	var headers: PackedStringArray = request["headers"]
	assert_true(headers.has("X-Client-Version: 9.9.9"))
	assert_true(headers.has("Authorization: Bearer tok-1"))
	assert_eq(request["url"], "http://127.0.0.1:3000/games")
	assert_eq(request["payload"], JSON.stringify({ "k": "v" }))

	client.queue_answer(HTTPRequest.RESULT_SUCCESS, 200, _ok_body())
	await client.send("GET", "/games")
	var get_request: Dictionary = client.requests[1]
	var get_headers: PackedStringArray = get_request["headers"]
	assert_true(get_headers.has("X-Client-Version: 9.9.9"))
	assert_false(str(get_headers).contains("Authorization"))
	assert_eq(get_request["payload"], "")


## DELETE carries its JSON body (DELETE /devices needs the token in it); GET still carries none.
func test_delete_sends_its_body() -> void:
	var client := FakeTransportClient.new()
	client.queue_answer(HTTPRequest.RESULT_SUCCESS, 200, _ok_body())
	await client.send("DELETE", "/devices", { "token": "t" }, "tok-1")
	var request: Dictionary = client.requests[0]
	assert_eq(request["payload"], JSON.stringify({ "token": "t" }))


## Without an explicit version the client sends the project's version.
func test_default_version_comes_from_project_settings() -> void:
	var configured := str(ProjectSettings.get_setting("application/config/version"))
	assert_eq(HttpApiClient.default_version(), configured)
	assert_ne(HttpApiClient.default_version(), "0.0.0")


## The server address: the environment variable wins, then the baked-in build URL, then the project
## setting, then the
## default, which is `127.0.0.1` rather than `localhost`.
func test_server_config_choice() -> void:
	var env_url := ServerConfig.choose("https://env.test", "https://baked.test", "https://set.test")
	assert_eq(env_url, "https://env.test")
	assert_eq(ServerConfig.choose("", "https://baked.test", "https://set.test"), "https://baked.test")
	assert_eq(ServerConfig.choose("", "", "https://set.test"), "https://set.test")
	assert_eq(ServerConfig.choose("  ", " ", ""), ServerConfig.DEFAULT_URL)
	assert_eq(ServerConfig.DEFAULT_URL, "http://127.0.0.1:3000")
	assert_eq(ServerConfig.ENV_NAME, "CV_SERVER_URL")
