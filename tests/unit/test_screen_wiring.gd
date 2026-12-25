extends GutTest
## Covers the screen wiring paths of #192 with the fake clients: leaving the game screen stops its
## polling, a failed message send shows why, a failed message or order send is never resent by
## itself, and the game picker says why its list could not be loaded. The screens' per-frame
## processing is off and the tests run it by hand, so no real timer or frame count decides anything.

const STORE_PATH := "user://test_screen_wiring.json"
const GOLDEN := "res://tests/contract/view_seat0.json"
## Far longer than any test runs, so the picker never reloads by itself here.
const MANUAL_RETRY_INTERVAL := 3600.0

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _service(api: ApiClient) -> GameService:
	var session := Session.new(api, _store)
	session.load_saved()
	return GameService.new(session)


func _view_result() -> ApiResult:
	var body: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))
	return ApiResult.success(200, body)


## A game screen that polls only when the test calls `_poll_interval` or `refresh_now`.
func _game_screen(api: ApiClient) -> GameScreen:
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = _service(api)
	screen.entry = entry
	add_child_autofree(screen)
	screen.set_process(false)
	return screen


## A game screen that has received the golden view.
func _loaded_game_screen(api: FakeApiClient) -> GameScreen:
	api.queue(_view_result())
	var screen := _game_screen(api)
	screen.refresh_now()
	return screen


## Runs the screen's frame code once with a whole poll interval of time passed.
func _poll_interval(screen: GameScreen) -> void:
	screen._process(screen._poller.current_interval())


func _type_message(screen: GameScreen, text: String) -> void:
	screen._text_edit.text = text
	screen._text_edit.text_changed.emit(text)


func _count_posts(api: FakeApiClient) -> int:
	var count := 0
	for call in api.calls:
		if call["method"] == "POST":
			count += 1
	return count


## The failures after which the server may or may not have acted.
func _lost_results() -> Array[ApiResult]:
	return [
		ApiResult.network_failure(),
		ApiResult.timeout_failure(),
		ApiResult.failure(503, "unavailable", "Down for a moment."),
	]


func _picker(api: ApiClient) -> GamePickerScreen:
	var picker := GamePickerScreen.new()
	picker.service = _service(api)
	picker.retry_interval = MANUAL_RETRY_INTERVAL
	add_child_autofree(picker)
	picker.set_process(false)
	return picker


func _label_texts(screen: Control) -> Array[String]:
	var texts: Array[String] = []
	for node in screen.find_children("*", "Label", true, false):
		var label: Label = node as Label
		if label != null and label.is_visible_in_tree():
			texts.append(label.text)
	return texts


func _buttons(screen: Control, prefix: String) -> Array[Button]:
	var found: Array[Button] = []
	for node in screen.find_children("*", "Button", true, false):
		var button: Button = node as Button
		if button != null and button.text.begins_with(prefix) and not button.is_queued_for_deletion():
			found.append(button)
	return found


## An open game screen asks for the view once per interval; after it is taken off the tree its
## poller asks for nothing, however much time passes.
func test_leaving_the_game_screen_stops_polling() -> void:
	var api := FakeApiClient.new()
	api.queue(_view_result())
	api.queue(_view_result())
	var screen := _game_screen(api)
	_poll_interval(screen)
	_poll_interval(screen)
	assert_eq(api.calls.size(), 2, "polls while open")
	remove_child(screen)
	for round_number in 3:
		_poll_interval(screen)
	assert_eq(api.calls.size(), 2, "no poll after leaving")


## A view that was requested before the player left and arrives afterwards is not applied to the
## screen that was left.
func test_answer_arriving_after_leaving_is_dropped() -> void:
	var api := DeferredApiClient.new()
	var screen := _game_screen(api)
	_poll_interval(screen)
	assert_eq(api.calls.size(), 1, "a poll is in flight")
	remove_child(screen)
	api.answer(0, _view_result())
	assert_null(screen._poller.view, "the poller drops the late view")
	assert_null(screen._map.view, "the map never receives it")


## A message the server refuses (a 4xx or an unusable answer) shows the reason in the status line,
## keeps the typed text and leaves Send usable.
func test_refused_message_send_shows_the_reason() -> void:
	var refusals: Array[ApiResult] = [
		ApiResult.failure(429, "rate_limited", "Slow down."),
		ApiResult.bad_json_failure(200),
	]
	for refusal in refusals:
		var api := FakeApiClient.new()
		var screen := _loaded_game_screen(api)
		_type_message(screen, "hello")
		api.queue(refusal)
		screen._send_button.pressed.emit()
		assert_eq(_count_posts(api), 1)
		assert_eq(screen._status_label.text, refusal.error_message, refusal.kind)
		assert_eq(screen._text_edit.text, "hello", "the draft is kept")
		assert_false(screen._send_button.disabled, "the player can press Send again")


## A message that gets no usable word from the server (network loss, timeout, 5xx) says it was not
## sent and why, keeps the typed text and leaves Send usable.
func test_lost_message_send_says_it_was_not_sent() -> void:
	for lost in _lost_results():
		var api := FakeApiClient.new()
		var screen := _loaded_game_screen(api)
		_type_message(screen, "hello")
		api.queue(lost)
		screen._send_button.pressed.emit()
		assert_eq(screen._status_label.text, GameScreen.SEND_LOST_TEXT % lost.error_message, lost.kind)
		assert_eq(screen._text_edit.text, "hello", "the draft is kept")
		assert_false(screen._send_button.disabled, "the player can press Send again")


## After a message send fails, later polls that get through (the connection is back) do not send it
## again; only the player does.
func test_failed_message_send_is_not_resent() -> void:
	for lost in _lost_results():
		var api := FakeApiClient.new()
		var screen := _loaded_game_screen(api)
		_type_message(screen, "hello")
		api.queue(lost)
		screen._send_button.pressed.emit()
		for round_number in 3:
			api.queue(_view_result())
			_poll_interval(screen)
		assert_eq(api.calls.size(), 5, "one view, one send, three polls: %s" % lost.kind)
		assert_eq(_count_posts(api), 1, "sent once: %s" % lost.kind)


## After an order send fails, later polls that get through do not send the order again; only the
## player does.
func test_failed_order_send_is_not_resent() -> void:
	for lost in _lost_results():
		var api := FakeApiClient.new()
		var screen := _loaded_game_screen(api)
		screen._on_space_tapped("3,-3")
		screen._on_space_tapped("2,-2")
		api.queue(lost)
		screen._order_bar.send_button().pressed.emit()
		for round_number in 3:
			api.queue(_view_result())
			_poll_interval(screen)
		assert_eq(api.calls.size(), 5, "one view, one order, three polls: %s" % lost.kind)
		assert_eq(_count_posts(api), 1, "sent once: %s" % lost.kind)


## The HTTP client itself puts a failed POST on the network once: it has no retry of its own.
func test_http_client_does_not_resend_a_failed_post() -> void:
	var answers: Array[Array] = [
		[HTTPRequest.RESULT_CANT_CONNECT, 0],
		[HTTPRequest.RESULT_TIMEOUT, 0],
		[HTTPRequest.RESULT_SUCCESS, 503],
	]
	for answer in answers:
		var client := FakeTransportClient.new()
		var result_code: int = answer[0]
		var status: int = answer[1]
		client.queue_answer(result_code, status, "")
		var result := await client.send("POST", "/games/g1/messages", { }, "tok-1")
		assert_false(result.ok)
		assert_eq(client.requests.size(), 1, "one request for %s" % result.kind)


## A first load the server answers with a refusal or an unusable body shows the reason instead of
## "Loading..." and does not claim the account has no games.
func test_picker_shows_why_loading_failed() -> void:
	var failures: Array[ApiResult] = [
		ApiResult.failure(403, "forbidden", "Not allowed."),
		ApiResult.bad_json_failure(200),
	]
	for failure in failures:
		var api := FakeApiClient.new()
		api.queue(failure)
		var picker := _picker(api)
		var texts := _label_texts(picker)
		assert_true(texts.has(failure.error_message), "%s: %s" % [failure.kind, texts])
		assert_false(texts.has("Loading..."), "no longer loading")
		assert_false(texts.has("You have no games yet."), "a failure is not an empty list")
		assert_eq(_game_row_count(picker), 0)


## A first load that cannot reach the server shows the reason in the banner and stops saying
## "Loading...".
func test_picker_shows_why_the_server_was_not_reached() -> void:
	for lost in _lost_results():
		var api := FakeApiClient.new()
		api.queue(lost)
		var picker := _picker(api)
		assert_true(picker._banner.visible, "banner shown: %s" % lost.kind)
		assert_string_contains(picker._banner.text(), lost.error_message)
		var texts := _label_texts(picker)
		assert_false(texts.has("Loading..."), "no longer loading")
		assert_false(texts.has("You have no games yet."), "a failure is not an empty list")


## When a Reload fails after a good load, the picker shows the reason and keeps the games it had.
func test_picker_failed_reload_keeps_the_list_and_shows_why() -> void:
	var api := FakeApiClient.new()
	var listed := { "games": [{ "gameId": "abcdef123456", "seat": 1, "seatCount": 3 }] }
	api.queue(ApiResult.success(200, listed))
	var picker := _picker(api)
	api.queue(ApiResult.failure(403, "forbidden", "Not allowed."))
	var reload := _buttons(picker, "Reload")
	assert_eq(reload.size(), 1, "one Reload button")
	if reload.is_empty():
		return
	reload[0].pressed.emit()
	assert_eq(api.calls.size(), 2)
	assert_true(_label_texts(picker).has("Not allowed."))
	assert_eq(_buttons(picker, "Owlbanner Holt").size(), 1, "the list stays")


func _game_row_count(picker: GamePickerScreen) -> int:
	var count := 0
	for button in _buttons(picker, ""):
		if button.text.contains("you\u00a0are\u00a0Seat"):
			count += 1
	return count
