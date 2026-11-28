extends GutTest
## Covers the boundaries of ApiResult and HttpApiClient as tables: which status gets which kind,
## which kinds may be retried, how an error body is read, how a transport answer is judged, and how
## a request is built. Nothing touches the network.


## Each status gets its kind, checked on both sides of every boundary.
func test_kind_for_status() -> void:
	var rows := {
		0: ApiResult.KIND_LOCAL,
		200: ApiResult.KIND_LOCAL,
		399: ApiResult.KIND_LOCAL,
		400: ApiResult.KIND_CLIENT_ERROR,
		401: ApiResult.KIND_UNAUTHORIZED,
		402: ApiResult.KIND_CLIENT_ERROR,
		403: ApiResult.KIND_CLIENT_ERROR,
		499: ApiResult.KIND_CLIENT_ERROR,
		500: ApiResult.KIND_SERVER_ERROR,
		599: ApiResult.KIND_SERVER_ERROR,
	}
	for status: int in rows:
		assert_eq(ApiResult.kind_for_status(status), rows[status], "status %d" % status)


## Only network, timeout and server failures may be repeated with the same key; every other kind
## means a repeat is pointless or wrong.
func test_is_retryable_by_kind() -> void:
	var rows := {
		ApiResult.KIND_NONE: false,
		ApiResult.KIND_NETWORK: true,
		ApiResult.KIND_TIMEOUT: true,
		ApiResult.KIND_UNAUTHORIZED: false,
		ApiResult.KIND_CLIENT_ERROR: false,
		ApiResult.KIND_SERVER_ERROR: true,
		ApiResult.KIND_BAD_JSON: false,
		ApiResult.KIND_LOCAL: false,
	}
	for kind: String in rows:
		var result := ApiResult.new()
		result.kind = kind
		assert_eq(result.is_retryable(), rows[kind], "kind '%s'" % kind)


## The ready-made failures carry their status, code and kind, and are never successes.
func test_named_failures() -> void:
	var rows: Array[Array] = [
		[ApiResult.network_failure(), 0, "network_error", ApiResult.KIND_NETWORK],
		[ApiResult.timeout_failure(), 0, "timeout", ApiResult.KIND_TIMEOUT],
		[ApiResult.bad_json_failure(204), 204, "bad_json", ApiResult.KIND_BAD_JSON],
		[ApiResult.failure(409, "c", "m"), 409, "c", ApiResult.KIND_CLIENT_ERROR],
		[ApiResult.failure(409, "c", "m", ApiResult.KIND_LOCAL), 409, "c", ApiResult.KIND_LOCAL],
	]
	for row: Array in rows:
		var result: ApiResult = row[0]
		var label := "%s %s" % [row[2], row[3]]
		assert_false(result.ok, label)
		assert_eq([result.status, result.error_code, result.kind], [row[1], row[2], row[3]], label)
		assert_false(result.error_message.is_empty(), label)


## Statuses 200 to 299 are successes that keep status and body; the statuses on either side are
## failures.
func test_from_response_success_range() -> void:
	var rows := { 199: false, 200: true, 201: true, 299: true, 300: false, 400: false }
	for status: int in rows:
		var result := ApiResult.from_response(status, { "n": status })
		assert_eq(result.ok, rows[status], "status %d" % status)
		assert_eq(result.status, status)
		if result.ok:
			assert_eq(result.body, { "n": status })
			assert_eq(result.kind, ApiResult.KIND_NONE)


## The server's code and message are used only when each is a string; otherwise that part falls
## back to one naming the status.
func test_from_response_error_shapes() -> void:
	var fallback_code := "http_418"
	var fallback_message := "The server answered with status 418."
	var rows: Array[Array] = [
		[{ }, fallback_code, fallback_message],
		[{ "error": null }, fallback_code, fallback_message],
		[{ "error": "broken" }, fallback_code, fallback_message],
		[{ "error": [] }, fallback_code, fallback_message],
		[{ "error": { } }, fallback_code, fallback_message],
		[{ "error": { "code": 5, "message": 6 } }, fallback_code, fallback_message],
		[{ "error": { "code": "teapot" } }, "teapot", fallback_message],
		[{ "error": { "message": "No coffee." } }, fallback_code, "No coffee."],
		[{ "error": { "code": "teapot", "message": "No coffee." } }, "teapot", "No coffee."],
		[{ "code": "teapot", "message": "No coffee." }, fallback_code, fallback_message],
	]
	for row: Array in rows:
		var body: Dictionary = row[0]
		var result := ApiResult.from_response(418, body)
		assert_eq([result.error_code, result.error_message], [row[1], row[2]], str(body))


func _answer(result: int, status: int, text: String) -> ApiResult:
	return HttpApiClient.interpret(
		{ "result": result, "status": status, "body": text.to_utf8_buffer() },
	)


## A transport result other than success never yields a success, whatever status and body came
## with it: a timeout is its own kind and the rest are network failures.
func test_interpret_transport_results() -> void:
	var rows := {
		HTTPRequest.RESULT_TIMEOUT: ApiResult.KIND_TIMEOUT,
		HTTPRequest.RESULT_CANT_CONNECT: ApiResult.KIND_NETWORK,
		HTTPRequest.RESULT_CANT_RESOLVE: ApiResult.KIND_NETWORK,
		HTTPRequest.RESULT_CONNECTION_ERROR: ApiResult.KIND_NETWORK,
		HTTPRequest.RESULT_TLS_HANDSHAKE_ERROR: ApiResult.KIND_NETWORK,
		HTTPRequest.RESULT_NO_RESPONSE: ApiResult.KIND_NETWORK,
		HTTPRequest.RESULT_CHUNKED_BODY_SIZE_MISMATCH: ApiResult.KIND_NETWORK,
	}
	for transport: int in rows:
		var result := _answer(transport, 200, "{}")
		assert_false(result.ok, "result %d" % transport)
		assert_eq(result.kind, rows[transport], "result %d" % transport)
	var nothing := HttpApiClient.interpret({ })
	assert_eq(nothing.kind, ApiResult.KIND_NETWORK, "an answer with no result at all")


## Every status from 300 to 399 is a refused redirect, even with a readable body; the statuses on
## either side are not.
func test_interpret_redirect_range() -> void:
	var rows := { 299: false, 300: true, 307: true, 399: true, 400: false }
	for status: int in rows:
		var result := _answer(HTTPRequest.RESULT_SUCCESS, status, "{}")
		assert_eq(result.error_code == "redirect_refused", rows[status], "status %d" % status)


## A 2xx answer needs a JSON object body; anything else there is a bad-JSON failure. Outside 2xx
## an unusable body keeps the kind of the status.
func test_interpret_unusable_bodies() -> void:
	for text: String in ["", "not json", "[]", "5", "\"x\"", "null", "{"]:
		for status: int in [200, 299]:
			var good_status := _answer(HTTPRequest.RESULT_SUCCESS, status, text)
			assert_false(good_status.ok, "%d '%s'" % [status, text])
			assert_eq(good_status.kind, ApiResult.KIND_BAD_JSON, "%d '%s'" % [status, text])
			assert_eq(good_status.status, status)
		var missing := _answer(HTTPRequest.RESULT_SUCCESS, 404, text)
		assert_eq(missing.kind, ApiResult.KIND_CLIENT_ERROR, "404 '%s'" % text)
		assert_eq(missing.error_code, "http_404")
		var broken := _answer(HTTPRequest.RESULT_SUCCESS, 500, text)
		assert_eq(broken.kind, ApiResult.KIND_SERVER_ERROR, "500 '%s'" % text)
		var early := _answer(HTTPRequest.RESULT_SUCCESS, 199, text)
		assert_eq(early.error_code, "http_199", "199 '%s'" % text)
	var no_body := HttpApiClient.interpret({ "result": HTTPRequest.RESULT_SUCCESS, "status": 200 })
	assert_eq(no_body.kind, ApiResult.KIND_BAD_JSON, "no body key")


## A malformed port or IPv6 literal is refused, with cleartext permitted or not; a well-formed one
## on this machine is allowed.
func test_is_allowed_url_port_and_bracket_boundaries() -> void:
	var good: Array[String] = ["http://127.0.0.1:1/x", "http://[::1]", "http://localhost/@a"]
	for url: String in good:
		assert_true(HttpApiClient.is_allowed_url(url), url)
	var bad: Array[String] = [
		"http://127.0.0.1:",
		"http://localhost:80a",
		"http://localhost:8:0",
		"http://[::1]:",
		"http://[::1]:abc",
		"http://[::1].evil.example",
		"http://127.0.0.1#.evil.example",
		"http://127.0.0.1\t.evil.example",
		"HTTP://127.0.0.1",
	]
	for url: String in bad:
		assert_false(HttpApiClient.is_allowed_url(url), url)
		assert_false(HttpApiClient.is_allowed_url(url, true), "cleartext " + url)
	assert_false(HttpApiClient.is_allowed_url("http://[::2]"), "only the loopback address")


## A trailing slash on the server address does not double the slash in a request URL, and a client
## given no version uses the project's.
func test_client_defaults() -> void:
	var client := FakeTransportClient.new("http://127.0.0.1:3000/")
	client.queue_answer(HTTPRequest.RESULT_SUCCESS, 200, "{}")
	await client.send("GET", "/games")
	assert_eq(client.requests[0]["url"], "http://127.0.0.1:3000/games")
	var plain := HttpApiClient.new(null, "http://127.0.0.1:3000")
	assert_eq(plain.client_version, HttpApiClient.default_version())


## Each method is sent as itself; every one but GET carries the JSON body.
func test_send_payload_by_method() -> void:
	for method: String in ["GET", "POST", "PUT", "PATCH", "DELETE"]:
		var client := FakeTransportClient.new()
		client.queue_answer(HTTPRequest.RESULT_SUCCESS, 200, "{}")
		await client.send(method, "/x", { "k": 1 })
		assert_eq(client.requests[0]["method"], HttpApiClient.method_for(method), method)
		var want := "" if method == "GET" else JSON.stringify({ "k": 1 })
		assert_eq(client.requests[0]["payload"], want, method)


## Headers always declare JSON both ways, and carry authorization only for a non-empty token.
func test_build_headers() -> void:
	var client := HttpApiClient.new(null, "http://127.0.0.1:3000", "1.2.3")
	var base: Array = [
		"Content-Type: application/json",
		"Accept: application/json",
		"X-Client-Version: 1.2.3",
	]
	assert_eq(Array(client.build_headers("")), base)
	assert_eq(Array(client.build_headers("t")), base + ["Authorization: Bearer t"])


## A request node gives up after the client's timeout instead of waiting for ever.
func test_request_nodes_have_a_timeout() -> void:
	var client := HttpApiClient.new(null, "http://127.0.0.1:3000")
	var request := client._new_request()
	autofree(request)
	assert_gt(request.timeout, 0.0)
	assert_eq(request.timeout, HttpApiClient.TIMEOUT_SECONDS)
