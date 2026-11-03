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
