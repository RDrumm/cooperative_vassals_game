extends GutTest
## Covers what HttpApiClient reports for a redirect the real transport receives (#217): a local
## socket server answers with a 3xx and the request goes through the real `HTTPRequest` node, so a
## change in how the engine reports redirects fails here. A second listener stands in for the
## redirect's target and must never be connected to, so the bearer token cannot be forwarded.

const DEADLINE_MSEC := 5000

var _server: TCPServer
var _target: TCPServer
var _client: HttpApiClient


func before_each() -> void:
	_server = TCPServer.new()
	_target = TCPServer.new()
	assert_eq(_server.listen(0, "127.0.0.1"), OK)
	assert_eq(_target.listen(0, "127.0.0.1"), OK)
	var host := Node.new()
	add_child_autofree(host)
	_client = HttpApiClient.new(host, "http://127.0.0.1:%d" % _server.get_local_port())


func after_each() -> void:
	_server.stop()
	_target.stop()


## Every redirect status, followable or not, is `redirect_refused` with its status and is not
## retryable (so a command's idempotency key is dropped), and the target is never contacted.
## 300 and 304 reach the client as ordinary answers; the others as the engine's redirect limit.
func test_real_redirects_are_refused() -> void:
	for status: int in [300, 301, 302, 303, 304, 305, 307, 308]:
		var done: Array[ApiResult] = []
		var send := func() -> void:
			done.append(await _client.send("POST", "/x", { "k": 1 }, "secret-token"))
		send.call()
		var request := await _answer_one_request(status)
		await _wait_for(done)
		assert_string_contains(request, "Authorization: Bearer secret-token")
		if done.is_empty():
			fail_test("no result for %d" % status)
			return
		var result := done[0]
		assert_eq(result.error_code, "redirect_refused", "status %d" % status)
		assert_eq(result.status, status)
		assert_false(result.ok)
		assert_false(result.is_retryable(), "status %d" % status)
		assert_false(_target.is_connection_available(), "followed %d" % status)


## The engine's redirect result only counts as a redirect together with a 3xx status; with any
## other status it stays a network failure and never becomes a success.
func test_redirect_result_without_redirect_status_is_a_network_failure() -> void:
	for status: int in [0, 200, 400]:
		var result := HttpApiClient.interpret(
			{
				"result": HTTPRequest.RESULT_REDIRECT_LIMIT_REACHED,
				"status": status,
				"body": "{}".to_utf8_buffer(),
			},
		)
		assert_eq(result.error_code, "network_error", "status %d" % status)


## Accepts one connection, reads the request headers, answers with `status` and a `Location`
## pointing at the target listener, and returns what was read.
func _answer_one_request(status: int) -> String:
	var deadline := Time.get_ticks_msec() + DEADLINE_MSEC
	var peer: StreamPeerTCP = null
	var received := ""
	while Time.get_ticks_msec() < deadline:
		if peer == null and _server.is_connection_available():
			peer = _server.take_connection()
		if peer != null:
			peer.poll()
			var available := peer.get_available_bytes()
			if available > 0:
				received += peer.get_utf8_string(available)
			if received.contains("\r\n\r\n"):
				break
		await get_tree().process_frame
	if peer == null:
		return received
	var location := "http://127.0.0.1:%d/elsewhere" % _target.get_local_port()
	var answer := (
		"HTTP/1.1 %d Redirect\r\nLocation: %s\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
		% [status, location]
	)
	peer.put_data(answer.to_utf8_buffer())
	return received


## Waits until `done` holds a result or the deadline passes.
func _wait_for(done: Array[ApiResult]) -> void:
	var deadline := Time.get_ticks_msec() + DEADLINE_MSEC
	while done.is_empty() and Time.get_ticks_msec() < deadline:
		await get_tree().process_frame
