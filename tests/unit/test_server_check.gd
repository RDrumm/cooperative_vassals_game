extends GutTest
## Covers the `--check-server` logic: reading the flag, judging a `/health` answer, and the report
## that names the build
## label, the server URL and the result, for both `http://` and `https://` URLs.


func _health(status: String) -> ApiResult:
	var body := { "status": status, "version": "abc123", "database": { "reachable": true } }
	return ApiResult.success(200, body)


## The flag is recognised among other arguments, and only exactly.
func test_requested() -> void:
	assert_true(ServerCheck.requested(PackedStringArray(["--check-server"])))
	assert_true(ServerCheck.requested(PackedStringArray(["--headless", "--check-server", "x"])))
	assert_false(ServerCheck.requested(PackedStringArray(["--headless"])))
	assert_false(ServerCheck.requested(PackedStringArray(["--check-servers", "check-server"])))
	assert_false(ServerCheck.requested(PackedStringArray()))


## A healthy answer is OK and names the server version; a degraded one, a bad status and every
## failure are not OK.
func test_describe() -> void:
	var good := ServerCheck.describe(_health("ok"))
	assert_true(good["ok"])
	assert_string_contains(str(good["detail"]), "abc123")
	assert_false(ServerCheck.describe(_health("degraded"))["ok"])
	assert_false(ServerCheck.describe(ApiResult.success(200, { }))["ok"])
	var down := ServerCheck.describe(ApiResult.network_failure())
	assert_false(down["ok"])
	assert_string_contains(str(down["detail"]), "network_error")
	var unavailable := ServerCheck.describe(ApiResult.from_response(503, { "status": "degraded" }))
	assert_false(unavailable["ok"])
	assert_string_contains(str(unavailable["detail"]), "HTTP 503")


## The report always carries the build label, the URL and the verdict, whatever the URL scheme.
func test_report_names_label_url_and_result() -> void:
	for url: String in ["http://192.168.1.50:3000", "https://game.example.com"]:
		var report := ServerCheck.format_report("0.1.0 debug", url, true, "fine")
		assert_string_contains(report, "build: 0.1.0 debug")
		assert_string_contains(report, "server: %s" % url)
		assert_string_contains(report, "result: OK - fine")
	var failed := ServerCheck.format_report("l", "u", false, "broken")
	assert_string_contains(failed, "result: FAILED - broken")


## `run` calls GET /health through the client and returns the report; a healthy server gives exit
## code 0, any failure 1.
func test_run_calls_health_and_reports() -> void:
	var client := FakeApiClient.new()
	client.queue(_health("ok"))
	var outcome := await ServerCheck.new(client, "http://192.168.1.50:3000", "0.1.0 debug").run()
	assert_eq(client.calls.size(), 1)
	assert_eq(client.calls[0]["method"], "GET")
	assert_eq(client.calls[0]["path"], "/health")
	assert_eq(client.calls[0]["token"], "", "the health check sends no bearer token")
	assert_true(outcome["ok"])
	assert_eq(ServerCheck.exit_code(true), 0)
	assert_string_contains(str(outcome["report"]), "http://192.168.1.50:3000")

	client.queue(ApiResult.timeout_failure())
	var failed := await ServerCheck.new(client, "https://game.example.com", "label").run()
	assert_false(failed["ok"])
	assert_eq(ServerCheck.exit_code(false), 1)
	assert_string_contains(str(failed["report"]), "FAILED")


## Through the real HTTP client with a faked network, an `http://` LAN URL and an `https://` URL are
## both checked, and
## the request goes to the URL's own `/health`: the check has no per-scheme or per-address code of
## its own.
func test_run_through_http_client_for_http_and_https() -> void:
	for url: String in ["http://192.168.1.50:3000", "https://game.example.com"]:
		var client := FakeTransportClient.new(url)
		client.allow_cleartext = true
		var body := JSON.stringify({ "status": "ok", "version": "v1" })
		client.queue_answer(HTTPRequest.RESULT_SUCCESS, 200, body)
		var outcome := await ServerCheck.new(client, url, "label").run()
		assert_true(outcome["ok"], url)
		assert_eq(client.requests[0]["url"], url + "/health")
