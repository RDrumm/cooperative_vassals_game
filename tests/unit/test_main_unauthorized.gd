extends GutTest
## Covers the app wiring in `main.gd` (#192): a 401 from any signed-in call returns the player to
## the first-run screen with the rejection notice. Runs the real `Main` with the fake transport, a
## test-only server address and test identity and seen-message files in place of this device's own
## (#247); answers arrive at once, so nothing waits on a timer or a frame. It also covers how `Main`
## wires the saved seen message ids and which way the inbox opens (#370).

const MainScript := preload("res://scripts/main.gd")
const STORE_PATH := "user://test_main_unauthorized.json"
const SEEN_PATH := "user://test_main_unauthorized_seen.json"
const TEST_URL := "https://main-wiring.test"
const GOLDEN := "res://tests/contract/view_seat0.json"
const GAME_ID := "10000000-0000-4000-8000-000000000001"

var _transport: FakeTransportClient
var _old_env: String = ""
var _had_env: bool = false


## `Main` with the network and the identity file replaced.
class WiredMain:
	extends "res://scripts/main.gd"

	var transport: HttpApiClient

	func _new_client(_url: String) -> HttpApiClient:
		return transport

	func _new_store(url: String) -> SessionStore:
		return SessionStore.new(url, STORE_PATH)

	func _seen_path() -> String:
		return SEEN_PATH


func before_each() -> void:
	_had_env = OS.has_environment(ServerConfig.ENV_NAME)
	_old_env = OS.get_environment(ServerConfig.ENV_NAME)
	OS.set_environment(ServerConfig.ENV_NAME, TEST_URL)
	# A killed run can leave the test identity behind; `Main` must start with none.
	DirAccess.remove_absolute(STORE_PATH)
	DirAccess.remove_absolute(SEEN_PATH)
	_transport = FakeTransportClient.new()


func after_each() -> void:
	if _had_env:
		OS.set_environment(ServerConfig.ENV_NAME, _old_env)
	else:
		OS.unset_environment(ServerConfig.ENV_NAME)
	DirAccess.remove_absolute(STORE_PATH)
	DirAccess.remove_absolute(STORE_PATH + ".tmp")
	DirAccess.remove_absolute(SEEN_PATH)
	DirAccess.remove_absolute(SEEN_PATH + ".tmp")


## A started `Main` signed in with a test identity. Nothing has been requested yet.
func _signed_in_main() -> WiredMain:
	var main := WiredMain.new()
	main.transport = _transport
	add_child_autofree(main)
	SessionStore.new(TEST_URL, STORE_PATH).write("acc-1", "tok-1")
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
	assert_false(FileAccess.file_exists(STORE_PATH), "the saved identity is removed")


## `Main` takes its identity store from the overridable seam, so the signed-in identity here comes
## from the test file and this device's own file is never opened.
func test_main_uses_the_store_from_the_seam() -> void:
	var main := _signed_in_main()
	assert_eq(main._session._store.path, STORE_PATH)
	assert_true(main._session.is_registered())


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
	screen._on_space_tapped("3,-3")
	screen._on_space_tapped("2,-2")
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


## The game screen saves what it showed under the signed-in account and game, and a screen opened
## again still counts it as seen, so the unread count survives leaving the screen.
func test_game_screen_saves_seen_ids_for_the_account() -> void:
	var main := _signed_in_main()
	var screen := _open_loaded_game(main)
	screen.set_inbox_collapsed(false)
	var shown := Inbox.received(screen._poller.view)
	assert_gt(shown.size(), 0, "the golden view has a received message")
	assert_eq(InboxSeen.new(SEEN_PATH, "acc-1", GAME_ID).unseen_count(shown), 0)
	assert_eq(_open_game(main).inbox_seen.unseen_count(shown), 0)


## A game opened through `Main` saves removed gravestones in their own file, for this account and
## game, so that they stay removed.
func test_opened_game_saves_removed_stones() -> void:
	var screen := _open_game(_signed_in_main())
	var removed := screen.loss_removed
	assert_eq(removed.path, SEEN_PATH.get_basename() + "_loss_marks.json")
	assert_eq(removed.account_id, "acc-1")
	assert_eq(removed.game_id, GAME_ID)


## A loaded game list drops the saved ids of a game the account no longer has, and keeps the rest.
func test_game_list_prunes_games_that_are_gone() -> void:
	var message := GameView.Message.new()
	message.id = "m1"
	var list: Array[GameView.Message] = [message]
	InboxSeen.new(SEEN_PATH, "acc-1", GAME_ID).mark_seen(list)
	InboxSeen.new(SEEN_PATH, "acc-1", "gone").mark_seen(list)
	var losses := SEEN_PATH.get_basename() + "_losses.json"
	var lost: Array[String] = ["u1"]
	SeenIds.new(losses, "acc-1", "gone").add(lost)
	var marks := SEEN_PATH.get_basename() + "_loss_marks.json"
	SeenIds.new(marks, "acc-1", "gone").add(lost)
	var main := _signed_in_main()
	_queue(200, '{"games":[{"gameId":"%s","seat":0,"seatCount":3}],"removed":[]}' % GAME_ID)
	main._show_picker()
	assert_eq(InboxSeen.new(SEEN_PATH, "acc-1", GAME_ID).unseen_count(list), 0)
	assert_eq(InboxSeen.new(SEEN_PATH, "acc-1", "gone").unseen_count(list), 1)
	assert_false(SeenIds.new(losses, "acc-1", "gone").has("u1"), "seen losses are pruned too")
	assert_false(SeenIds.new(marks, "acc-1", "gone").has("u1"), "removed stones too")
	DirAccess.remove_absolute(losses)
	DirAccess.remove_absolute(marks)


## A successful answer without a game list says nothing about which games are gone.
func test_answer_without_a_game_list_prunes_nothing() -> void:
	var message := GameView.Message.new()
	message.id = "m1"
	var list: Array[GameView.Message] = [message]
	InboxSeen.new(SEEN_PATH, "acc-1", GAME_ID).mark_seen(list)
	var main := _signed_in_main()
	_queue(200, "{}")
	main._show_picker()
	assert_eq(InboxSeen.new(SEEN_PATH, "acc-1", GAME_ID).unseen_count(list), 0)


## A tapped notification opens the game with its inbox expanded; picking the game from the list
## opens it collapsed.
func test_only_a_tapped_notification_opens_the_inbox_expanded() -> void:
	var main := _signed_in_main()
	_queue(200, '{"games":[{"gameId":"%s","seat":0,"seatCount":3}],"removed":[]}' % GAME_ID)
	main._open_inbox(GAME_ID)
	assert_false((main._current as GameScreen).is_inbox_collapsed())
	assert_true(_open_game(main).is_inbox_collapsed())
