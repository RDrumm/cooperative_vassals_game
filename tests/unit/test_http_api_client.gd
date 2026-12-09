extends GutTest
## Covers HttpApiClient rules that need no network: which server URLs may carry the token, which
## request methods are supported, and that a refused request never reaches the network.


## The token is the permanent device secret: https is always allowed, plain http only to this
## machine, and anything else (other hosts over http, other schemes, empty) is refused.
func test_is_allowed_url() -> void:
	assert_true(HttpApiClient.is_allowed_url("https://game.example.com"))
	assert_true(HttpApiClient.is_allowed_url("https://game.example.com:8443/api"))
	assert_true(HttpApiClient.is_allowed_url("http://127.0.0.1:3000"))
	assert_true(HttpApiClient.is_allowed_url("http://127.0.0.1"))
	assert_true(HttpApiClient.is_allowed_url("http://localhost:3000/x"))
	assert_true(HttpApiClient.is_allowed_url("http://[::1]:3000"))
	assert_false(HttpApiClient.is_allowed_url("http://game.example.com"))
	assert_false(HttpApiClient.is_allowed_url("http://127.0.0.1.evil.com"))
	assert_false(HttpApiClient.is_allowed_url("http://localhost.evil.com"))
	assert_false(HttpApiClient.is_allowed_url("http://127.0.0.1@evil.com"))
	assert_false(HttpApiClient.is_allowed_url("ftp://127.0.0.1"))
	assert_false(HttpApiClient.is_allowed_url("https://"))
	assert_false(HttpApiClient.is_allowed_url("127.0.0.1:3000"))
	assert_false(HttpApiClient.is_allowed_url(""))
	# Userinfo makes the real host differ from the one a naive parse sees.
	assert_false(HttpApiClient.is_allowed_url("http://127.0.0.1:80@evil.example/"))
	assert_false(HttpApiClient.is_allowed_url("http://localhost@evil.example"))
	assert_false(HttpApiClient.is_allowed_url("http://user:pw@127.0.0.1:3000"))
	assert_false(HttpApiClient.is_allowed_url("http://127.0.0.1\\@evil.example"))
	assert_false(HttpApiClient.is_allowed_url("http://127.0.0.1:abc"))
	assert_false(HttpApiClient.is_allowed_url("http://127.0.0.1 .evil.example"))
	assert_false(HttpApiClient.is_allowed_url("http://127.0.0.1?@evil.example"))
	assert_false(HttpApiClient.is_allowed_url("http://[::1]x"))


## 0.0.0.0 looks local but is not on the loopback list, so the token is never sent to it over plain
## http without cleartext permission. `test_is_allowed_url` covers the hosts that are on the list.
func test_http_to_unspecified_address_is_refused() -> void:
	assert_false(HttpApiClient.is_allowed_url("http://0.0.0.0:3000"), "0.0.0.0 is not loopback")


## Plain http to another host (a phone debug build on the home network) is allowed only when
## cleartext is permitted, and
## the permission never loosens the checks against a URL that hides its real host, an empty host or
## another scheme.
func test_is_allowed_url_with_cleartext_permitted() -> void:
	assert_false(HttpApiClient.is_allowed_url("http://192.168.1.50:3000"))
	assert_true(HttpApiClient.is_allowed_url("http://192.168.1.50:3000", true))
	assert_true(HttpApiClient.is_allowed_url("http://pc.local:3000/x", true))
	assert_true(HttpApiClient.is_allowed_url("https://game.example.com", true))
	assert_false(HttpApiClient.is_allowed_url("http://user@192.168.1.50:3000", true))
	assert_false(HttpApiClient.is_allowed_url("http://192.168.1.50:abc", true))
	assert_false(HttpApiClient.is_allowed_url("http://", true))
	assert_false(HttpApiClient.is_allowed_url("http://:3000", true))
	assert_false(HttpApiClient.is_allowed_url("ftp://192.168.1.50", true))
	assert_false(HttpApiClient.is_allowed_url("192.168.1.50:3000", true))


## A client refuses a LAN http address by default (so a release build never sends the token in
## clear) and sends to it
## only after `allow_cleartext` is set.
func test_send_to_lan_http_needs_allow_cleartext() -> void:
	var client := FakeTransportClient.new("http://192.168.1.50:3000")
	var refused := await client.send("GET", "/health")
	assert_eq(refused.error_code, "insecure_url")
	assert_eq(client.requests.size(), 0, "nothing was sent")
	client.allow_cleartext = true
	client.queue_answer(HTTPRequest.RESULT_SUCCESS, 200, "{}")
	var sent := await client.send("GET", "/health")
	assert_true(sent.ok)
	assert_eq(client.requests.size(), 1)


## Every supported method maps to its own HTTP method, and an unknown one is reported rather than
## silently sent as a GET.
func test_method_for() -> void:
	assert_eq(HttpApiClient.method_for("GET"), HTTPClient.METHOD_GET)
	assert_eq(HttpApiClient.method_for("POST"), HTTPClient.METHOD_POST)
	assert_eq(HttpApiClient.method_for("PUT"), HTTPClient.METHOD_PUT)
	assert_eq(HttpApiClient.method_for("PATCH"), HTTPClient.METHOD_PATCH)
	assert_eq(HttpApiClient.method_for("DELETE"), HTTPClient.METHOD_DELETE)
	assert_eq(HttpApiClient.method_for("get"), -1)
	assert_eq(HttpApiClient.method_for("TRACE"), -1)
	assert_eq(HttpApiClient.method_for(""), -1)


## A request to an insecure server address, or with an unsupported method, fails locally with a
## clear code and creates no request node.
func test_send_refuses_bad_requests_locally() -> void:
	var host := Node.new()
	add_child_autofree(host)
	var insecure := HttpApiClient.new(host, "http://game.example.com")
	var refused := await insecure.send("GET", "/x", { }, "secret")
	assert_false(refused.ok)
	assert_eq(refused.error_code, "insecure_url")

	var local := HttpApiClient.new(host, "http://127.0.0.1:3000")
	var bad_method := await local.send("TRACE", "/x")
	assert_eq(bad_method.error_code, "bad_method")
	assert_eq(host.get_child_count(), 0, "nothing was sent")


## Request nodes never follow redirects, so the bearer token cannot be forwarded to another host.
func test_request_nodes_do_not_follow_redirects() -> void:
	var client := HttpApiClient.new(null, "http://127.0.0.1:3000")
	var request := client._new_request()
	autofree(request)
	assert_eq(request.max_redirects, 0)


## A 3xx answer is a clear failure, not a success and not an empty body.
func test_redirect_answer_is_a_failure() -> void:
	var result := HttpApiClient.interpret(
		{ "result": HTTPRequest.RESULT_SUCCESS, "status": 302, "body": PackedByteArray() },
	)
	assert_false(result.ok)
	assert_eq(result.error_code, "redirect_refused")
	assert_eq(result.status, 302)


## The client for a build allows plain http to other hosts only in a debug build, so a release build
## never gets it.
## (Mutating `for_build` to always allow cleartext makes this fail.)
func test_for_build_allows_cleartext_only_in_debug() -> void:
	assert_true(HttpApiClient.for_build(null, "http://192.168.1.50:3000", true).allow_cleartext)
	assert_false(HttpApiClient.for_build(null, "http://192.168.1.50:3000", false).allow_cleartext)
	assert_false(HttpApiClient.new(null, "http://192.168.1.50:3000").allow_cleartext, "off by default")


## `Main` builds its client through `for_build` with the engine's real debug flag, so the rule above
## is the one in force
## (a hard-coded `true` in Main would not go through it).
func test_main_uses_for_build_with_the_debug_flag() -> void:
	var source := FileAccess.get_file_as_string("res://scripts/main.gd")
	assert_true(source.contains("HttpApiClient.for_build(self, url, OS.is_debug_build())"))
	assert_false(source.contains("allow_cleartext = true"))
