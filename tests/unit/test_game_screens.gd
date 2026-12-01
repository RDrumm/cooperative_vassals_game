extends GutTest
## Smoke-tests the two game screens against the fake API client: the picker lists the account's
## games and reports the choice (with a "Sign out" button only when asked for, as debug builds do,
## #128), and the game screen polls, shows the inbox, and sends a message
## with an idempotency key while a refresh leaves a half-typed draft alone.

const STORE_PATH := "user://test_game_screens.json"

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


func _view(revision: int, messages: Array) -> ApiResult:
	return ApiResult.success(
		200,
		{
			"serverTime": 1000,
			"revision": revision,
			"seat": 0,
			"map": {
				"spaces": ["A_hold", "B_hold"],
				"terrain": { "A_hold": "open", "B_hold": "open" },
				"edges": [],
			},
			"units": {
				"own": [],
				"allies": [],
				"enemies": [],
				"bearers": [],
				"others": [],
			},
			"vision": [],
			"intel": [],
			"messages": messages,
		},
	)


## The picker asks for GET /games, lists one button per game and emits the chosen entry.
func test_picker_lists_and_selects() -> void:
	var api := FakeApiClient.new()
	var listed := { "games": [{ "gameId": "abcdef123456", "seat": 1, "seatCount": 3 }] }
	api.queue(ApiResult.success(200, listed))
	var picker := GamePickerScreen.new()
	picker.service = _service(api)
	add_child_autofree(picker)
	watch_signals(picker)
	await wait_process_frames(2)
	assert_eq(api.calls[0]["path"], "/games")
	var buttons := picker.find_children("*", "Button", true, false)
	var game_button: Button = null
	for node in buttons:
		var button: Button = node as Button
		if button != null and button.text.begins_with("Game "):
			game_button = button
	assert_not_null(game_button)
	game_button.pressed.emit()
	assert_signal_emitted(picker, "game_selected")


## The game screen fetches the view on open, lists the inbox, sends with a key, and a later refresh
## does not touch the text being typed.
func test_game_screen_polls_sends_and_keeps_draft() -> void:
	var api := FakeApiClient.new()
	var delivered := {
		"id": "m1", "fromSeat": 1, "toSeat": 0, "body": "greetings", "sentAt": 1, "deliveredAt": 2,
	}
	api.queue(_view(1, [delivered]))
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 2
	var screen := GameScreen.new()
	screen.service = _service(api)
	screen.entry = entry
	add_child_autofree(screen)
	await wait_process_frames(3)
	assert_eq(api.calls[0]["path"], "/games/g1/view")
	var labels := screen.find_children("*", "Label", true, false)
	var texts: Array[String] = []
	for node in labels:
		var label: Label = node as Label
		if label != null:
			texts.append(label.text)
	assert_true(texts.has("From Seat 1: greetings"), str(texts))

	var edit: LineEdit = null
	for node in screen.find_children("*", "LineEdit", true, false):
		var candidate: LineEdit = node as LineEdit
		if candidate != null and candidate.placeholder_text == "Message":
			edit = candidate
	assert_not_null(edit)
	edit.text = "draft in progress"
	edit.text_changed.emit("draft in progress")
	api.queue(_view(2, [delivered]))
	screen.refresh_now()
	await wait_process_frames(2)
	assert_eq(edit.text, "draft in progress", "a refresh must not overwrite the draft")

	# A failed poll that is not network loss shows its error in the status line (network loss goes
	# to the banner, test_connection_banner.gd); the next accepted poll (same revision) clears it.
	api.queue(ApiResult.bad_json_failure(200))
	screen.refresh_now()
	await wait_process_frames(2)
	var status: Label = null
	for node in screen.find_children("*", "Label", true, false):
		var candidate: Label = node as Label
		if candidate != null and candidate.text == "The server answer was unusable.":
			status = candidate
	assert_not_null(status, "poll failure is shown")
	api.queue(_view(2, [delivered]))
	screen.refresh_now()
	await wait_process_frames(2)
	assert_eq(status.text, "", "stale poll error cleared once polling recovers")

	api.queue(ApiResult.success(200, { "messageId": "m2", "sentAt": 5 }))
	api.queue(_view(3, [delivered]))
	await screen.send()
	var post: Dictionary = { }
	for call in api.calls:
		if call["method"] == "POST":
			post = call
	assert_eq(post["method"], "POST")
	assert_eq(post["path"], "/games/g1/messages")
	var body: Dictionary = post["body"]
	assert_eq(body["toSeat"], 1)
	assert_eq(body["body"], "draft in progress")
	assert_true(str(body["idempotencyKey"]).length() == 36)
	assert_eq(edit.text, "", "an accepted send clears the box")


func _sign_out_buttons(picker: GamePickerScreen) -> Array[Button]:
	var found: Array[Button] = []
	for node in picker.find_children("*", "Button", true, false):
		var button: Button = node as Button
		if button != null and button.text == GamePickerScreen.SIGN_OUT_TEXT:
			found.append(button)
	return found


## Guards the debug-only sign-out (#128): by default (a release build) the picker has no sign-out
## button; when shown it emits sign_out_requested once and disables itself against a double press.
func test_picker_sign_out_button_only_when_shown() -> void:
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(200, { "games": [] }))
	api.queue(ApiResult.success(200, { "games": [] }))
	var release := GamePickerScreen.new()
	release.service = _service(api)
	add_child_autofree(release)
	await wait_process_frames(2)
	assert_eq(_sign_out_buttons(release).size(), 0, "no sign-out by default")

	var debug := GamePickerScreen.new()
	debug.service = _service(api)
	debug.show_sign_out = true
	add_child_autofree(debug)
	watch_signals(debug)
	await wait_process_frames(2)
	var buttons := _sign_out_buttons(debug)
	assert_eq(buttons.size(), 1)
	buttons[0].pressed.emit()
	assert_signal_emit_count(debug, "sign_out_requested", 1)
	assert_true(buttons[0].disabled)
