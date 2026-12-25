extends GutTest
## Covers what `PushService` does on Android itself (#125), with doubles for the Java objects: the
## vibrating `messages` channel, reading a tapped notification once (not a plain launch or a
## relaunch from the recent apps list), and the resume check in `main.gd`.

const GAME_ID := "c0006e02-d3d8-4fa0-ba65-f8e8910b2096"
const STORE_PATH := "user://test_push_android.json"
const MAIN_SCRIPT := preload("res://scripts/main.gd")

## A `Callable` does not keep its object alive, so the Java doubles are held here.
var _javas: Array[FakeAndroid.Java] = []


func after_all() -> void:
	SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH).clear()


func _bridge(
		runtime: FakeAndroid.Runtime,
		java: FakeAndroid.Java,
) -> PushService.AndroidBridge:
	_javas.append(java)
	return PushService.AndroidBridge.new(runtime, java.wrap)


## An intent's extras as FCM builds them for a tapped notification.
func _tap_extras(message_id: String) -> Dictionary:
	return { "google.message_id": message_id, "type": "message_received", "game_id": GAME_ID }


## Guards a regression found on the phone: Godot's Android plugin singleton answers `has_method`
## false for Java methods, so the wrapper must call the plugin without asking. GDScript cannot fake
## such an object, so this reads the wrapper's code.
func test_plugin_calls_do_not_ask_has_method() -> void:
	var source := FileAccess.get_file_as_string("res://scripts/push/push_service.gd")
	assert_string_contains(source, "_backend.call(method)")
	assert_false(source.contains(".has_method("))


## Guards the channel: id `messages` (the one the server names), high importance, vibration on, and
## handed to Android's notification manager.
func test_start_creates_the_vibrating_channel() -> void:
	var backend := FakePushBackend.new()
	var runtime := FakeAndroid.Runtime.new()
	var java := FakeAndroid.Java.new()
	var service := PushService.new(backend, _bridge(runtime, java))
	service.start()
	assert_eq(java.channel.args, ["messages", "Messages", 4])
	assert_true(java.channel.vibrates)
	assert_eq(runtime.services, ["notification"] as Array[String])
	assert_eq(runtime.created, [java.channel] as Array[Object])
	assert_eq(java.wrapped, ["android.app.NotificationChannel"] as Array[String])
	backend.free()


## Guards the cold start: a tap waiting on the intent opens the inbox at start, and only once
## however often the app resumes; the next tapped notification opens it again.
func test_waiting_tap_opens_the_inbox_once() -> void:
	var backend := FakePushBackend.new()
	var runtime := FakeAndroid.Runtime.new()
	runtime.intent.extras = _tap_extras("0:1")
	var service := PushService.new(backend, _bridge(runtime, FakeAndroid.Java.new()))
	var listener := FakeTapListener.new()
	service.inbox_requested.connect(listener.on_inbox)
	service.start()
	assert_eq(listener.game_ids, [GAME_ID] as Array[String], "start reads the waiting tap")
	service.check_tap()
	service.check_tap()
	assert_eq(listener.game_ids, [GAME_ID] as Array[String])
	runtime.intent.extras = _tap_extras("0:2")
	service.check_tap()
	assert_eq(listener.game_ids, [GAME_ID, GAME_ID] as Array[String])
	backend.free()


## Guards what is not a new tap: a plain launch (no FCM message id) and a relaunch from the recent
## apps list give no tap data, and only the two known keys are read from a real tap.
func test_plain_and_history_launches_are_not_taps() -> void:
	var runtime := FakeAndroid.Runtime.new()
	var bridge := _bridge(runtime, FakeAndroid.Java.new())
	runtime.intent.extras = { "type": "message_received", "game_id": GAME_ID }
	assert_eq(bridge.take_tap_data(), { })
	runtime.intent.extras = _tap_extras("0:3")
	runtime.intent.flags = PushService.AndroidBridge.FLAG_FROM_HISTORY
	assert_eq(bridge.take_tap_data(), { })
	runtime.intent.flags = 0
	assert_eq(bridge.take_tap_data(), { "type": "message_received", "game_id": GAME_ID })


## Guards the missing-runtime case: no activity means no channel and no tap data, without errors.
func test_bridge_without_an_activity_does_nothing() -> void:
	var java := FakeAndroid.Java.new()
	var bridge := PushService.AndroidBridge.new(null, java.wrap)
	assert_false(bridge.create_channel("messages", "Messages"))
	assert_eq(bridge.take_tap_data(), { })
	assert_eq(java.wrapped.size(), 0)


## Guards the resume path in main.gd: coming back to the app with an account reads the waiting tap,
## three frames later (not during the notification, where nodes cannot be added, nor in the first
## frames, where a request can time out at once, #403), and without an account it does not.
func test_resume_checks_for_a_tap_only_when_signed_in() -> void:
	var backend := FakePushBackend.new()
	var runtime := FakeAndroid.Runtime.new()
	runtime.intent.extras = _tap_extras("0:4")
	var service := PushService.new(backend, _bridge(runtime, FakeAndroid.Java.new()))
	var listener := FakeTapListener.new()
	service.inbox_requested.connect(listener.on_inbox)
	var main: Control = autofree(MAIN_SCRIPT.new())
	var store := SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	store.write("acc-1", "tok-1")
	var session := Session.new(FakeApiClient.new(), store)
	session.load_saved()
	main.set("_push", service)
	main.set("_session", session)
	var token := session.token
	session.token = ""
	main.notification(Node.NOTIFICATION_APPLICATION_RESUMED)
	await wait_process_frames(4)
	assert_eq(listener.game_ids.size(), 0)
	session.token = token
	main.notification(Node.NOTIFICATION_APPLICATION_RESUMED)
	assert_eq(listener.game_ids.size(), 0, "not during the notification itself")
	await get_tree().process_frame
	assert_eq(listener.game_ids.size(), 0, "not in the first frame after the resume")
	await get_tree().process_frame
	assert_eq(listener.game_ids.size(), 0, "not in the second")
	await get_tree().process_frame
	assert_eq(listener.game_ids, [GAME_ID] as Array[String])
	backend.free()
