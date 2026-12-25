extends GutTest
## Covers a notification tapped with the app in the background (#403): after the app was away, the
## tapped game opens with the inbox expanded, from the game list and from a game screen. Runs the
## real `Main` with the real `HTTPRequest` node against a local socket server, because the defect is
## in how the engine times a request made in the first frame after a long stall. The stall stands in
## for the time away, with the request timeout shortened to match.

const STORE_PATH := "user://test_notification_tap.json"
const SEEN_PATH := "user://test_notification_tap_seen.json"
const GAME_ID := "10000000-0000-4000-8000-000000000001"
const OTHER_ID := "10000000-0000-4000-8000-000000000002"
const TIMEOUT := 1.0
## Longer than `TIMEOUT`, so a request that counts it has already timed out.
const STALL_MSEC := 1500
const DEADLINE_MSEC := 5000

var _server: TCPServer
var _peers: Array[StreamPeerTCP] = []
var _runtime: FakeAndroid.Runtime
var _java: FakeAndroid.Java
var _old_env: String = ""
var _had_env: bool = false


## The real client with a timeout a test can stall past.
class ShortTimeoutClient:
	extends HttpApiClient

	func _new_request() -> HTTPRequest:
		var request := super()
		request.timeout = TIMEOUT
		return request


## `Main` with that client and test files.
class WiredMain:
	extends "res://scripts/main.gd"

	func _new_client(url: String) -> HttpApiClient:
		return ShortTimeoutClient.new(self, url)

	func _new_store(url: String) -> SessionStore:
		return SessionStore.new(url, STORE_PATH)

	func _seen_path() -> String:
		return SEEN_PATH


func before_each() -> void:
	_had_env = OS.has_environment(ServerConfig.ENV_NAME)
	_old_env = OS.get_environment(ServerConfig.ENV_NAME)
	_server = TCPServer.new()
	assert_eq(_server.listen(0, "127.0.0.1"), OK)
	var url := "http://127.0.0.1:%d" % _server.get_local_port()
	OS.set_environment(ServerConfig.ENV_NAME, url)
	SessionStore.new(url, STORE_PATH).write("acc-1", "tok-1")
	_runtime = FakeAndroid.Runtime.new()
	_java = FakeAndroid.Java.new()
	get_tree().process_frame.connect(_serve)


func after_each() -> void:
	get_tree().process_frame.disconnect(_serve)
	_peers.clear()
	_server.stop()
	if _had_env:
		OS.set_environment(ServerConfig.ENV_NAME, _old_env)
	else:
		OS.unset_environment(ServerConfig.ENV_NAME)
	DirAccess.remove_absolute(STORE_PATH)
	DirAccess.remove_absolute(SEEN_PATH)


## Answers each request that has arrived: the game list, and "not found" for everything else.
func _serve() -> void:
	while _server.is_connection_available():
		_peers.append(_server.take_connection())
	for peer: StreamPeerTCP in _peers.duplicate():
		peer.poll()
		# The client hangs up on a request that timed out.
		if peer.get_status() != StreamPeerTCP.STATUS_CONNECTED:
			_peers.erase(peer)
			continue
		var available := peer.get_available_bytes()
		if available == 0:
			continue
		var request := peer.get_utf8_string(available)
		var status := "404 Not Found"
		var body := "{}"
		if request.begins_with("GET /games "):
			status = "200 OK"
			var games: Array[Dictionary] = []
			for game_id: String in [GAME_ID, OTHER_ID]:
				games.append({ "gameId": game_id, "seat": 0, "seatCount": 3 })
			body = JSON.stringify({ "games": games, "removed": [] })
		var head := "HTTP/1.1 %s\r\nContent-Length: %d\r\nConnection: close\r\n\r\n"
		peer.put_data((head % [status, body.length()] + body).to_utf8_buffer())
		peer.disconnect_from_host()
		_peers.erase(peer)


## A started, signed-in `Main` showing the game list, with a fake Android intent behind its push.
func _main_on_list() -> WiredMain:
	var main := WiredMain.new()
	add_child_autofree(main)
	main._push._android = PushService.AndroidBridge.new(_runtime, _java.wrap)
	await _wait_until(
		func() -> bool: return not main._current.find_children("*", "Label", true, false).is_empty()
	)
	await wait_seconds(0.2)
	return main


func _wait_until(done: Callable) -> void:
	var deadline := Time.get_ticks_msec() + DEADLINE_MSEC
	while not done.call() and Time.get_ticks_msec() < deadline:
		await get_tree().process_frame


## The app has been away, and comes back with a tapped notification for `GAME_ID` waiting.
func _resume_with_tap(main: WiredMain, message_id: String) -> void:
	_runtime.intent.extras = {
		"google.message_id": message_id,
		"type": "message_received",
		"game_id": GAME_ID,
	}
	OS.delay_msec(STALL_MSEC)
	main.notification(Node.NOTIFICATION_APPLICATION_RESUMED)


## Waits for the tap to be dealt with and checks the tapped game is open with its inbox expanded.
func _assert_tapped_game_opens(main: WiredMain) -> void:
	await wait_seconds(0.5)
	var screen := main._current as GameScreen
	assert_not_null(screen, "a game screen is shown, not the list")
	if screen == null:
		return
	assert_eq(screen.entry.game_id, GAME_ID)
	assert_false(screen.is_inbox_collapsed())


## The defect of #403: the app was left inside a game and was away for longer than the request
## timeout. The tap opens its game, not the game list.
func test_tap_after_time_away_from_a_game_screen() -> void:
	var main := await _main_on_list()
	var entry := GameEntry.new()
	entry.game_id = OTHER_ID
	entry.seat_count = 3
	main._show_game(entry)
	_resume_with_tap(main, "0:1")
	await _assert_tapped_game_opens(main)


## A second pause within the frames a resume waits: the older wait must not read the newer tap in
## the long frame that follows the second time away.
func test_tap_after_a_second_pause_during_the_wait() -> void:
	var main := await _main_on_list()
	main.notification(Node.NOTIFICATION_APPLICATION_RESUMED)
	await get_tree().process_frame
	await get_tree().process_frame
	_resume_with_tap(main, "0:1")
	await _assert_tapped_game_opens(main)


## The same from the game list, and then again from the tapped game's own screen.
func test_tap_after_time_away_from_the_list_and_the_same_game() -> void:
	var main := await _main_on_list()
	_resume_with_tap(main, "0:1")
	await _assert_tapped_game_opens(main)
	_resume_with_tap(main, "0:2")
	await _assert_tapped_game_opens(main)
