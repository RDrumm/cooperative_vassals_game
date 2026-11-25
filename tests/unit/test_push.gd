extends GutTest
## Covers the client side of push (issue #57) without a phone: PushTap only accepts the server's
## "message received" data with a well-formed game id, PushService is inert without the plugin and
## forwards the plugin's signals and calls when it is there, and DeviceRegistration posts the token
## to POST /devices with the account's bearer token (and sends nothing for an empty token).
## Covers #125 with doubles for the Android objects: the token is asked for and accepted only after
## the permission is granted (#127), and the token is deleted on the device. The channel and tap
## data tests are in `test_push_android.gd`.
## Also covers #128: a sign-out removes the device token from the server before the identity is
## forgotten (best effort, never blocking), and any identity clear deletes the token on the device.

const GAME_ID := "c0006e02-d3d8-4fa0-ba65-f8e8910b2096"
const STORE_PATH := "user://test_push.json"

## A `Callable` does not keep its object alive, so the Java doubles are held here.
var _javas: Array[FakeAndroid.Java] = []


func _bridge(runtime: FakeAndroid.Runtime, java: FakeAndroid.Java) -> PushService.AndroidBridge:
	_javas.append(java)
	return PushService.AndroidBridge.new(runtime, java.wrap)


## The permission is granted and the plugin then hands over `device_token`.
func _grant(backend: FakePushBackend, device_token: String) -> void:
	backend.messaging_permission_granted.emit()
	backend.messaging_token_received.emit(device_token)


## Guards the tap filter: only type message_received with a UUID game_id opens a game; a missing
## type, another type, a missing or non-string id, or text that is not a UUID gives "".
func test_tap_data_is_filtered() -> void:
	assert_eq(PushTap.game_id_from({ "type": "message_received", "game_id": GAME_ID }), GAME_ID)
	assert_eq(PushTap.game_id_from({ "game_id": GAME_ID }), "")
	assert_eq(PushTap.game_id_from({ "type": "attack", "game_id": GAME_ID }), "")
	assert_eq(PushTap.game_id_from({ "type": "message_received" }), "")
	assert_eq(PushTap.game_id_from({ "type": "message_received", "game_id": 5 }), "")
	var bad := { "type": "message_received", "game_id": "../etc/passwd" }
	assert_eq(PushTap.game_id_from(bad), "")
	assert_eq(PushTap.game_id_from({}), "")


## Guards the no-plugin case (desktop, tests): unavailable, and every call is a no-op.
func test_service_is_inert_without_the_plugin() -> void:
	var service := PushService.new(null)
	assert_false(service.is_available())
	service.start()
	service.check_tap()
	service.delete_token()
	service.handle_tap_data({ "type": "message_received", "game_id": GAME_ID })
	pass_test("no crash without a plugin")


## Guards the order (#127): start initializes and asks for the permission only; the token is asked
## for when the permission is granted.
func test_token_is_requested_only_after_the_permission_is_granted() -> void:
	var backend := FakePushBackend.new()
	var service := PushService.new(backend)
	assert_true(service.is_available())
	service.start()
	assert_eq(backend.calls, ["initialize", "request_permission"] as Array[String])
	backend.messaging_permission_granted.emit()
	var expected: Array[String] = ["initialize", "request_permission", "get_token"]
	assert_eq(backend.calls, expected)
	backend.free()


## Guards a refusal (#127): no token is asked for, and one Firebase sends anyway is neither kept
## nor passed on, so nothing is registered.
func test_denied_permission_requests_and_accepts_no_token() -> void:
	var backend := FakePushBackend.new()
	var service := PushService.new(backend)
	watch_signals(service)
	service.start()
	backend.messaging_permission_denied.emit()
	backend.messaging_token_received.emit("device-token-0123456789")
	assert_false(backend.calls.has("get_token"))
	assert_eq(service.device_token(), "")
	assert_signal_not_emitted(service, "token_received")
	backend.free()


## Guards the early token (#127): a token that arrives before the permission answer is ignored.
func test_token_before_the_permission_answer_is_ignored() -> void:
	var backend := FakePushBackend.new()
	var service := PushService.new(backend)
	watch_signals(service)
	service.start()
	backend.messaging_token_received.emit("device-token-0123456789")
	assert_signal_not_emitted(service, "token_received")
	assert_eq(service.device_token(), "")
	backend.free()


## Guards the signal mapping: the plugin's permission and token signals become the wrapper's own.
func test_service_forwards_plugin_signals() -> void:
	var backend := FakePushBackend.new()
	var service := PushService.new(backend)
	watch_signals(service)
	backend.messaging_permission_denied.emit()
	backend.messaging_permission_granted.emit()
	backend.messaging_token_received.emit("tok-123")
	assert_signal_emitted_with_parameters(service, "token_received", ["tok-123"])
	assert_signal_emit_count(service, "permission_result", 2)
	assert_signal_emitted_with_parameters(service, "permission_result", [false], 0)
	backend.free()


## Guards the plugin's error signal: it is connected, only warns, stores or forwards no token, and
## the service keeps working afterwards.
func test_plugin_error_only_warns() -> void:
	var backend := FakePushBackend.new()
	var service := PushService.new(backend)
	watch_signals(service)
	service.start()
	backend.messaging_error.emit("firebase_not_initialized")
	assert_push_warning("Push: firebase_not_initialized")
	assert_eq(service.device_token(), "")
	assert_signal_not_emitted(service, "token_received")
	_grant(backend, "device-token-0123456789")
	assert_eq(service.device_token(), "device-token-0123456789")
	backend.free()


## Guards tap handling: a well-formed message tap raises inbox_requested with the game id, and
## other data raises nothing.
func test_tap_opens_the_inbox_only_for_message_taps() -> void:
	var service := PushService.new(null)
	var listener := FakeTapListener.new()
	service.inbox_requested.connect(listener.on_inbox)
	service.handle_tap_data({ "type": "message_received", "game_id": GAME_ID })
	service.handle_tap_data({ "type": "message_received", "game_id": "nope" })
	service.handle_tap_data({ "type": "other", "game_id": GAME_ID })
	assert_eq(listener.game_ids, [GAME_ID] as Array[String])


## Guards registration: the token goes to POST /devices with platform android and the account's
## bearer token.
func test_registration_posts_the_token() -> void:
	var store := SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	store.write("acc-1", "tok-1")
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(204, { }))
	var session := Session.new(api, store)
	session.load_saved()
	var result := await DeviceRegistration.register(session, "device-token-0123456789")
	assert_true(result.ok)
	assert_eq(api.calls.size(), 1)
	var call: Dictionary = api.calls[0]
	assert_eq(call["method"], "POST")
	assert_eq(call["path"], "/devices")
	assert_eq(call["token"], "tok-1")
	assert_eq(call["body"], { "token": "device-token-0123456789", "platform": "android" })
	store.clear()


## Guards the empty-token case: nothing is sent and the result is a local failure.
func test_registration_skips_an_empty_token() -> void:
	var store := SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	store.write("acc-1", "tok-1")
	var api := FakeApiClient.new()
	var session := Session.new(api, store)
	session.load_saved()
	var result := await DeviceRegistration.register(session, "")
	assert_false(result.ok)
	assert_eq(api.calls.size(), 0)
	store.clear()


## Guards registration only for a signed-in account (#128 regression): without a saved identity
## nothing is sent, so a signed-out device never registers its token.
func test_registration_needs_a_signed_in_account() -> void:
	var store := SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	store.clear()
	var api := FakeApiClient.new()
	var session := Session.new(api, store)
	session.load_saved()
	var result := await DeviceRegistration.register(session, "device-token-0123456789")
	assert_false(result.ok)
	assert_eq(result.error_code, "not_registered")
	assert_eq(api.calls.size(), 0)


func _signed_in(api: FakeApiClient) -> Session:
	var store := SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	store.write("acc-1", "tok-1")
	var session := Session.new(api, store)
	session.load_saved()
	return session


## Guards the sign-out order (#128): DELETE /devices with this device's token goes out with the
## account's still-valid bearer token, and only then is the identity forgotten and cleared.
func test_sign_out_deletes_the_device_token_first() -> void:
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(204, { }))
	var session := _signed_in(api)
	watch_signals(session)
	var result := await session.sign_out("device-token-0123456789")
	assert_true(result.ok)
	assert_eq(api.calls.size(), 1)
	var call: Dictionary = api.calls[0]
	assert_eq(call["method"], "DELETE")
	assert_eq(call["path"], "/devices")
	assert_eq(call["token"], "tok-1")
	assert_eq(call["body"], { "token": "device-token-0123456789" })
	assert_false(session.is_registered())
	assert_true(
		SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH).read().is_empty(),
		"saved identity is removed",
	)
	assert_signal_emitted_with_parameters(session, "identity_cleared", [Session.SIGNED_OUT_MESSAGE])


## Guards that sign-out never blocks (#128): a failed or timed-out DELETE is not retried and the
## identity is forgotten anyway.
func test_sign_out_forgets_the_identity_when_the_delete_fails() -> void:
	for failed: ApiResult in [ApiResult.timeout_failure(), ApiResult.failure(500, "internal", "x")]:
		var api := FakeApiClient.new()
		api.queue(failed)
		var session := _signed_in(api)
		var result := await session.sign_out("device-token-0123456789")
		assert_false(result.ok)
		assert_eq(api.calls.size(), 1, "one try, no retry")
		assert_false(session.is_registered())
		assert_true(SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH).read().is_empty())


## Guards the sign-out exemptions (#128): with no device token nothing is sent but the identity is
## still forgotten; with no account nothing is sent at all.
func test_sign_out_exemptions() -> void:
	var api := FakeApiClient.new()
	var session := _signed_in(api)
	var result := await session.sign_out("")
	assert_eq(result.error_code, "no_token")
	assert_eq(api.calls.size(), 0)
	assert_false(session.is_registered())
	var again := await session.sign_out("device-token-0123456789")
	assert_eq(again.error_code, "not_registered")
	assert_eq(api.calls.size(), 0)


## Guards the token memory (#128): the service keeps the last token the plugin gave, so a sign-out
## can name it; deleting forgets it, deletes it on the device, and ignores later tokens until the
## permission is granted again.
func test_service_remembers_the_device_token() -> void:
	var backend := FakePushBackend.new()
	var java := FakeAndroid.Java.new()
	var service := PushService.new(backend, _bridge(FakeAndroid.Runtime.new(), java))
	assert_eq(service.device_token(), "")
	_grant(backend, "device-token-0123456789")
	assert_eq(service.device_token(), "device-token-0123456789")
	service.delete_token()
	assert_eq(service.device_token(), "")
	assert_eq(java.deleted, 1)
	assert_true(java.wrapped.has("com.google.firebase.messaging.FirebaseMessaging"))
	backend.messaging_token_received.emit("device-token-new-0123456789")
	assert_eq(service.device_token(), "")
	backend.free()


## Guards the rejected-identity path (#128): after a 401 the old credentials cannot remove the
## token from the server, so it is deleted on the device.
func test_identity_rejected_deletes_the_token_on_the_device() -> void:
	var backend := FakePushBackend.new()
	var java := FakeAndroid.Java.new()
	var service := PushService.new(backend, _bridge(FakeAndroid.Runtime.new(), java))
	_grant(backend, "device-token-0123456789")
	var api := FakeApiClient.new()
	api.queue(ApiResult.from_response(401, { "error": { "code": "unauthorized", "message": "x" } }))
	var session := _signed_in(api)
	service.forget_token_on_clear(session)
	await session.request("GET", "/games")
	assert_false(session.is_registered())
	assert_eq(java.deleted, 1)
	assert_eq(service.device_token(), "")
	backend.free()


## Guards the sign-out path end to end (#128): the server DELETE names the remembered token, then
## the token is also deleted on the device.
func test_sign_out_deletes_the_token_on_server_and_device() -> void:
	var backend := FakePushBackend.new()
	var java := FakeAndroid.Java.new()
	var service := PushService.new(backend, _bridge(FakeAndroid.Runtime.new(), java))
	_grant(backend, "device-token-0123456789")
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(204, { }))
	var session := _signed_in(api)
	service.forget_token_on_clear(session)
	await session.sign_out(service.device_token())
	var call: Dictionary = api.calls[0]
	assert_eq(call["body"], { "token": "device-token-0123456789" })
	assert_eq(java.deleted, 1)
	assert_eq(service.device_token(), "")
	backend.free()


## Stands in for the server while a sign-out's DELETE is in flight: before answering, the old
## identity is gone and a new account has been registered on this device.
class ReregisteringApiClient:
	extends ApiClient
	var session: Session
	var calls: int = 0

	func send(
			_method: String,
			_path: String,
			_body: Dictionary = { },
			_token: String = "",
	) -> ApiResult:
		calls += 1
		session.token = "tok-new"
		session.account_id = "acc-new"
		SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH).write("acc-new", "tok-new")
		return ApiResult.success(204, { })


## Guards the stale-answer rule of sign-out (#128 review): when a new identity replaced the old one
## while the DELETE was in flight, the late answer must not forget the new identity or emit
## identity_cleared again.
func test_late_sign_out_answer_keeps_a_new_identity() -> void:
	var store := SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	store.write("acc-1", "tok-1")
	var api := ReregisteringApiClient.new()
	var session := Session.new(api, store)
	api.session = session
	session.load_saved()
	watch_signals(session)
	await session.sign_out("device-token-0123456789")
	assert_eq(api.calls, 1)
	assert_eq(session.token, "tok-new")
	assert_eq(session.account_id, "acc-new")
	assert_eq(store.read().get("token", ""), "tok-new", "the new saved identity is kept")
	assert_signal_not_emitted(session, "identity_cleared")
	store.clear()
