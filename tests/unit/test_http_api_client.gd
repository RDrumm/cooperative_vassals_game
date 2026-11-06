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
