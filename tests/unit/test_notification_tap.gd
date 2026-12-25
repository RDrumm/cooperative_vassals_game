extends GutTest
## Covers what `main.gd` does with a tapped notification (#403): it opens the game with the inbox
## expanded from whichever screen the app was left on and at a cold start, asks for the game list
## again when the first try does not get through (as right after the app comes back), and gives up
## in favour of what the player does in the meantime. Runs the real `Main` with a fake transport, a
## fake Android intent, a test-only server address and its own identity and seen-message files.

const STORE_PATH := "user://test_notification_tap.json"
const SEEN_PATH := "user://test_notification_tap_seen.json"
const TEST_URL := "https://notification-tap.test"
const GAME_ID := "10000000-0000-4000-8000-000000000001"
const OTHER_ID := "10000000-0000-4000-8000-000000000002"
## Long enough that a test can act before the next try, short enough to wait for them all.
const DELAY := 0.05
## Seconds that cover every try of a tap with `DELAY` between them.
const SETTLE := 0.6

var _transport: AsyncTransport
var _runtime: FakeAndroid.Runtime
var _java: FakeAndroid.Java
var _backend: FakePushBackend
var _old_env: String = ""
var _had_env: bool = false


## The fake transport, answering a frame later as a real request does. The game list and the view
## are answered by path, so the order of other requests does not matter.
class AsyncTransport:
	extends FakeTransportClient

	## How many of the next game list requests do not reach the server.
	var lost: int = 0
	## A status other than 200 makes every game list answer that error.
	var list_status: int = 200

	func list_requests() -> int:
		var count := 0
		for request: Dictionary in requests:
			if str(request["url"]).ends_with("/games"):
				count += 1
		return count

	func _transport(
			http_method: int,
			url: String,
			_headers: PackedStringArray,
			_payload: String,
	) -> Dictionary:
		requests.append({ "method": http_method, "url": url })
		var is_list := url.ends_with("/games")
		var failed := false
		if is_list and lost > 0:
			lost -= 1
			failed = true
		var tree: SceneTree = Engine.get_main_loop()
		await tree.process_frame
		if failed or not is_list:
			return { "result": HTTPRequest.RESULT_CANT_CONNECT, "status": 0 }
		var games: Array[Dictionary] = []
		for game_id: String in [GAME_ID, OTHER_ID]:
			games.append({ "gameId": game_id, "seat": 0, "seatCount": 3 })
		var body := JSON.stringify({ "games": games, "removed": [] })
		return {
			"result": HTTPRequest.RESULT_SUCCESS,
			"status": list_status,
			"body": body.to_utf8_buffer(),
		}


## `Main` with the network, the files and the push plugin replaced.
class WiredMain:
	extends "res://scripts/main.gd"

	var transport: HttpApiClient
	var push: PushService

	func _new_client(_url: String) -> HttpApiClient:
		return transport

	func _new_store(url: String) -> SessionStore:
		return SessionStore.new(url, STORE_PATH)

	func _seen_path() -> String:
		return SEEN_PATH

	func _new_push() -> PushService:
		return push


func before_each() -> void:
	_had_env = OS.has_environment(ServerConfig.ENV_NAME)
	_old_env = OS.get_environment(ServerConfig.ENV_NAME)
	OS.set_environment(ServerConfig.ENV_NAME, TEST_URL)
	DirAccess.remove_absolute(SEEN_PATH)
	SessionStore.new(TEST_URL, STORE_PATH).write("acc-1", "tok-1")
	_transport = AsyncTransport.new()
	_runtime = FakeAndroid.Runtime.new()
	_java = FakeAndroid.Java.new()
	_backend = FakePushBackend.new()


func after_each() -> void:
	if _had_env:
		OS.set_environment(ServerConfig.ENV_NAME, _old_env)
	else:
		OS.unset_environment(ServerConfig.ENV_NAME)
	DirAccess.remove_absolute(STORE_PATH)
	DirAccess.remove_absolute(SEEN_PATH)
	_backend.free()


## A tapped notification for `game_id` is now on the activity's intent.
func _tap(game_id: String, message_id: String = "0:1") -> void:
	_runtime.intent.extras = {
		"google.message_id": message_id,
		"type": "message_received",
		"game_id": game_id,
	}


## A started, signed-in `Main`.
func _start_main() -> WiredMain:
	var main := WiredMain.new()
	main.transport = _transport
	main.push = PushService.new(_backend, PushService.AndroidBridge.new(_runtime, _java.wrap))
	main.tap_retry_delays = [DELAY, DELAY, DELAY]
	add_child_autofree(main)
	return main


## A started `Main` whose first list has arrived, showing the picker.
func _main_on_picker() -> WiredMain:
	var main := _start_main()
	await wait_seconds(SETTLE)
	return main


func _entry(game_id: String) -> GameEntry:
	var entry := GameEntry.new()
	entry.game_id = game_id
	entry.seat_count = 3
	return entry


## The app comes back from the background with a tapped notification waiting.
func _resume_with_tap(main: WiredMain, game_id: String, message_id: String = "0:1") -> void:
	_tap(game_id, message_id)
	main.notification(Node.NOTIFICATION_APPLICATION_RESUMED)


func _assert_game(main: WiredMain, game_id: String, expanded: bool) -> void:
	var screen := main._current as GameScreen
	assert_not_null(screen, "a game screen is shown")
	if screen == null:
		return
	assert_eq(screen.entry.game_id, game_id)
	assert_eq(screen.is_inbox_collapsed(), not expanded)


## The defect of #403: left inside a game, the list request made as the app comes back does not get
## through. The tapped game still opens with the inbox expanded, not the game list.
func test_tap_from_a_game_screen_survives_a_lost_list_request() -> void:
	var main := await _main_on_picker()
	main._show_game(_entry(OTHER_ID))
	var before := _transport.list_requests()
	_transport.lost = 1
	_resume_with_tap(main, GAME_ID)
	await wait_seconds(SETTLE)
	_assert_game(main, GAME_ID, true)
	assert_eq(_transport.list_requests() - before, 2, "one lost, one that arrived")


## The same from the game list, and from the screen of the tapped game itself.
func test_tap_opens_the_inbox_from_the_list_and_from_the_same_game() -> void:
	var main := await _main_on_picker()
	_resume_with_tap(main, GAME_ID)
	await wait_seconds(SETTLE)
	_assert_game(main, GAME_ID, true)
	main._show_game(_entry(GAME_ID))
	_resume_with_tap(main, GAME_ID, "0:2")
	await wait_seconds(SETTLE)
	_assert_game(main, GAME_ID, true)


## The app-closed tap keeps working: the list the app shows while starting does not cancel the tap,
## also when the tap's own request is lost.
func test_cold_start_tap_opens_the_inbox() -> void:
	for lost: int in [0, 1]:
		_tap(GAME_ID, "0:%d" % lost)
		_transport.lost = lost
		var main := _start_main()
		await wait_seconds(SETTLE)
		_assert_game(main, GAME_ID, true)


## A server that stays unreachable: after the last try the game list is shown, and no more requests
## are made for the tap.
func test_tap_gives_up_after_the_last_try() -> void:
	var main := await _main_on_picker()
	main._show_game(_entry(OTHER_ID))
	var before := _transport.list_requests()
	_transport.lost = 100
	_resume_with_tap(main, GAME_ID)
	await wait_seconds(SETTLE)
	assert_true(main._current is GamePickerScreen)
	# The first try, three more, and the picker's own load.
	assert_eq(_transport.list_requests() - before, 5)


## An answer a repeat cannot change is not asked for again.
func test_refused_list_is_not_retried() -> void:
	var main := await _main_on_picker()
	var before := _transport.list_requests()
	_transport.list_status = 400
	_resume_with_tap(main, GAME_ID)
	await wait_seconds(SETTLE)
	assert_true(main._current is GamePickerScreen)
	# The tap's one try and the picker's own load.
	assert_eq(_transport.list_requests() - before, 2)


## A player who picks a game while the tap waits to try again stays in that game.
func test_picking_a_game_cancels_a_waiting_tap() -> void:
	var main := await _main_on_picker()
	_transport.lost = 1
	_resume_with_tap(main, GAME_ID)
	await wait_process_frames(2)
	var picker := main._current as GamePickerScreen
	picker.game_selected.emit(_entry(OTHER_ID))
	await wait_seconds(SETTLE)
	_assert_game(main, OTHER_ID, false)


## A player who leaves their game for the list while the tap waits stays on the list.
func test_leaving_a_game_cancels_a_waiting_tap() -> void:
	var main := await _main_on_picker()
	main._show_game(_entry(OTHER_ID))
	_transport.lost = 1
	_resume_with_tap(main, GAME_ID)
	await wait_process_frames(2)
	(main._current as GameScreen).back_requested.emit()
	await wait_seconds(SETTLE)
	assert_true(main._current is GamePickerScreen)


## A second tapped notification replaces one still waiting: only the newer game opens.
func test_a_newer_tap_replaces_a_waiting_one() -> void:
	var main := await _main_on_picker()
	_transport.lost = 1
	_resume_with_tap(main, GAME_ID)
	await wait_process_frames(2)
	_resume_with_tap(main, OTHER_ID, "0:2")
	await wait_process_frames(3)
	_assert_game(main, OTHER_ID, true)
	await wait_seconds(SETTLE)
	_assert_game(main, OTHER_ID, true)


## A sign-in rejected while the tap waits leaves the player on first run.
func test_rejected_identity_cancels_a_waiting_tap() -> void:
	var main := await _main_on_picker()
	_transport.lost = 1
	_resume_with_tap(main, GAME_ID)
	await wait_process_frames(2)
	main._session.identity_cleared.emit(Session.REJECTED_MESSAGE)
	await wait_seconds(SETTLE)
	assert_true(main._current is FirstRunScreen)
