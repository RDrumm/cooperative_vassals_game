extends GutTest
## Covers the app wiring in `main.gd` (#192): a 401 from any signed-in call returns the player to
## the first-run screen with the rejection notice. Runs the real `Main` with the fake transport, a
## test-only server address and a test identity file; answers arrive at once, so nothing waits on a
## timer or a frame.

const MainScript := preload("res://scripts/main.gd")
const STORE_PATH := "user://test_main_unauthorized.json"
const TEST_URL := "https://main-wiring.test"
const GOLDEN := "res://tests/contract/view_seat0.json"
const GAME_ID := "10000000-0000-4000-8000-000000000001"

var _transport: FakeTransportClient
var _old_env: String = ""
var _had_env: bool = false
## A backup of the developer's own identity file, kept in memory and restored in `after_each`;
## a run killed before then can leave the file changed (#247).
var _real_identity: PackedByteArray
var _had_identity: bool = false


## `Main` with the network replaced.
class WiredMain:
	extends "res://scripts/main.gd"

	var transport: HttpApiClient

	func _new_client(_url: String) -> HttpApiClient:
		return transport


func before_each() -> void:
	_had_env = OS.has_environment(ServerConfig.ENV_NAME)
	_old_env = OS.get_environment(ServerConfig.ENV_NAME)
	OS.set_environment(ServerConfig.ENV_NAME, TEST_URL)
	_had_identity = FileAccess.file_exists(SessionStore.DEFAULT_PATH)
	if _had_identity:
		_real_identity = FileAccess.get_file_as_bytes(SessionStore.DEFAULT_PATH)
	_transport = FakeTransportClient.new()


func after_each() -> void:
	if _had_env:
		OS.set_environment(ServerConfig.ENV_NAME, _old_env)
	else:
		OS.unset_environment(ServerConfig.ENV_NAME)
	if _had_identity and FileAccess.get_file_as_bytes(SessionStore.DEFAULT_PATH) != _real_identity:
		var file := FileAccess.open(SessionStore.DEFAULT_PATH, FileAccess.WRITE)
		file.store_buffer(_real_identity)
		file.close()
	DirAccess.remove_absolute(STORE_PATH)
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


## A started `Main` signed in with a test identity. Nothing has been requested yet.
func _signed_in_main() -> WiredMain:
	var main := WiredMain.new()
	main.transport = _transport
	add_child_autofree(main)
	var store := SessionStore.new(TEST_URL, STORE_PATH)
	store.write("acc-1", "tok-1")
	main._session._store = store
	main._session.load_saved()
	return main


func _queue(status: int, body: String) -> void:
	_transport.queue_answer(HTTPRequest.RESULT_SUCCESS, status, body)


func _queue_unauthorized() -> void:
	_queue(401, '{"error":{"code":"unauthorized","message":"Unknown token."}}')


## A game screen for seat 0 whose polls run only when the test asks.
func _open_game(main: WiredMain) -> GameScreen:
	var entry := GameEntry.new()
	entry.game_id = GAME_ID
	entry.seat = 0
	entry.seat_count = 3
	main._show_game(entry)
	var screen: GameScreen = main._current as GameScreen
	screen.set_process(false)
	return screen


## A game screen that has received the golden view.
func _open_loaded_game(main: WiredMain) -> GameScreen:
	var screen := _open_game(main)
	_queue(200, FileAccess.get_file_as_string(GOLDEN))
	screen.refresh_now()
	return screen


## The last request was the one under test, and the player is back on the first-run screen with the
## rejection notice and no saved identity.
func _assert_signed_out(main: WiredMain, method: int, path: String) -> void:
	var request: Dictionary = _transport.requests.back()
	assert_eq(request["method"], method, "the rejected call's method")
	assert_eq(request["url"], _transport.base_url + path, "the rejected call's path")
	var first_run: FirstRunScreen = main._current as FirstRunScreen
	assert_not_null(first_run, "the first-run screen is shown")
	if first_run != null:
		assert_eq(first_run.status_text(), Session.REJECTED_MESSAGE)
	assert_false(main._session.is_registered())
	assert_true(main._session._store.read().is_empty(), "the saved identity is removed")


## A 401 while the game picker loads its list returns the player to first run.
func test_unauthorized_game_list_returns_to_first_run() -> void:
	var main := _signed_in_main()
	_queue_unauthorized()
	main._show_picker()
	_assert_signed_out(main, HTTPClient.METHOD_GET, "/games")


## A 401 on a game screen's poll returns the player to first run.
func test_unauthorized_view_poll_returns_to_first_run() -> void:
	var main := _signed_in_main()
	var screen := _open_game(main)
	_queue_unauthorized()
	screen.refresh_now()
	_assert_signed_out(main, HTTPClient.METHOD_GET, "/games/%s/view" % GAME_ID)


## A 401 on sending a message returns the player to first run.
func test_unauthorized_message_send_returns_to_first_run() -> void:
	var main := _signed_in_main()
	var screen := _open_loaded_game(main)
	screen._on_text_changed("hello")
	_queue_unauthorized()
	screen.send()
	_assert_signed_out(main, HTTPClient.METHOD_POST, "/games/%s/messages" % GAME_ID)


## A 401 on sending an order returns the player to first run.
func test_unauthorized_order_send_returns_to_first_run() -> void:
	var main := _signed_in_main()
	var screen := _open_loaded_game(main)
	screen._on_space_tapped("B_hold")
	screen._on_space_tapped("b1")
	_queue_unauthorized()
	screen.send_order()
	_assert_signed_out(main, HTTPClient.METHOD_POST, "/games/%s/orders" % GAME_ID)


## A 401 on registering the push token returns the player to first run.
func test_unauthorized_device_registration_returns_to_first_run() -> void:
	var main := _signed_in_main()
	_queue_unauthorized()
	main._push.token_received.emit("device-token")
	_assert_signed_out(main, HTTPClient.METHOD_POST, "/devices")


## A 401 on the game list that a tapped notification asks for leaves the player on first run: the
## tap does not go on to open the game picker over it (the bug #192 found).
func test_unauthorized_notification_tap_returns_to_first_run() -> void:
	var main := _signed_in_main()
	_queue_unauthorized()
	main._push.inbox_requested.emit(GAME_ID)
	_assert_signed_out(main, HTTPClient.METHOD_GET, "/games")
