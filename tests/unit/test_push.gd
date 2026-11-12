extends GutTest
## Covers the client side of push (issue #57) without a phone: PushTap only accepts the server's
## "message received" data with a well-formed game id, PushService is inert without the plugin and
## forwards the plugin's signals and calls when it is there, and DeviceRegistration posts the token
## to POST /devices with the account's bearer token (and sends nothing for an empty token).

const GAME_ID := "c0006e02-d3d8-4fa0-ba65-f8e8910b2096"
const STORE_PATH := "user://test_push.json"


## A stand-in for the plugin singleton: the same signals, and methods that record their calls.
class FakeBackend:
	extends Object
	signal messaging_permission_granted
	signal messaging_permission_denied
	signal messaging_token_received(token: String)
	var calls: Array[String] = []

	func initialize() -> void:
		calls.append("initialize")

	func request_permission() -> void:
		calls.append("request_permission")

	func get_token() -> void:
		calls.append("get_token")


class TapListener:
	extends RefCounted
	var game_ids: Array[String] = []

	func on_inbox(game_id: String) -> void:
		game_ids.append(game_id)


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
	service.request_permission()
	service.request_token()
	service.handle_tap_data({ "type": "message_received", "game_id": GAME_ID })
	pass_test("no crash without a plugin")


## Guards the wrapper's plugin calls: start, permission and token requests reach the plugin.
func test_service_calls_the_plugin() -> void:
	var backend := FakeBackend.new()
	var service := PushService.new(backend)
	assert_true(service.is_available())
	service.start()
	service.request_permission()
	service.request_token()
	var expected: Array[String] = ["initialize", "request_permission", "get_token"]
	assert_eq(backend.calls, expected)
	backend.free()


## Guards the signal mapping: the plugin's token and permission signals become the wrapper's own.
func test_service_forwards_plugin_signals() -> void:
	var backend := FakeBackend.new()
	var service := PushService.new(backend)
	watch_signals(service)
	backend.messaging_token_received.emit("tok-123")
	backend.messaging_permission_granted.emit()
	backend.messaging_permission_denied.emit()
	assert_signal_emitted_with_parameters(service, "token_received", ["tok-123"])
	assert_signal_emit_count(service, "permission_result", 2)
	assert_signal_emitted_with_parameters(service, "permission_result", [false], 1)
	backend.free()


## Guards tap handling: a well-formed message tap raises inbox_requested with the game id, and
## other data raises nothing.
func test_tap_opens_the_inbox_only_for_message_taps() -> void:
	var service := PushService.new(null)
	var listener := TapListener.new()
	service.inbox_requested.connect(listener.on_inbox)
	service.handle_tap_data({ "type": "message_received", "game_id": GAME_ID })
	service.handle_tap_data({ "type": "message_received", "game_id": "nope" })
	service.handle_tap_data({ "type": "other", "game_id": GAME_ID })
	assert_eq(listener.game_ids, [GAME_ID] as Array[String])


## Guards registration: the token goes to POST /devices with platform android and the account's
## bearer token.
func test_registration_posts_the_token() -> void:
	var store := SessionStore.new(STORE_PATH)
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
	var store := SessionStore.new(STORE_PATH)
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
	var store := SessionStore.new(STORE_PATH)
	store.clear()
	var api := FakeApiClient.new()
	var session := Session.new(api, store)
	session.load_saved()
	var result := await DeviceRegistration.register(session, "device-token-0123456789")
	assert_false(result.ok)
	assert_eq(result.error_code, "not_registered")
	assert_eq(api.calls.size(), 0)
