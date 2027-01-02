extends GutTest
## Covers the network-loss banner (#42) against the fake API client: which failures count as lost
## connection, the game screen showing it while polls fail and hiding it once the server answers,
## a failed send saying it was not sent, the poller carrying on after a failure, and the picker
## reloading by itself until the server answers, keeping its last list and dropping stale answers.

const STORE_PATH := "user://test_connection_banner.json"

const MANUAL_RETRY_INTERVAL := 3600.0

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")

## Makes the picker's automatic reload fire only when `_tick_retry` says so: the interval is far
## longer than any test runs and the picker's own per-frame countdown is off, so no real timer or
## frame count decides when a reload happens. Call right after adding the picker to the tree
## (Godot turns processing back on at READY) and before the first await.
func _manual_retry(picker: GamePickerScreen) -> void:
	picker.retry_interval = MANUAL_RETRY_INTERVAL
	picker.set_process(false)
	assert_false(picker.is_processing(), "the picker's own countdown is off")


## Runs the picker's retry countdown for one full interval, which starts the pending reload.
func _tick_retry(picker: GamePickerScreen) -> void:
	picker._process(picker.retry_interval)


func _service(api: ApiClient) -> GameService:
	var session := Session.new(api, _store)
	session.load_saved()
	return GameService.new(session)


func _view(revision: int) -> ApiResult:
	return ApiResult.success(
		200,
		{
			"serverTime": 1000,
			"clockSpeed": 1.0,
			"clockPaused": false,
			"revision": revision,
			"seat": 0,
			"map": {
				"spaces": ["-3,0", "3,-3"],
				"terrain": { "-3,0": "open", "3,-3": "open" },
				"deposits": { },
				"edges": [],
				"damaged": [],
				"damagedPlaces": [],
				"buildAreas": [],
				"places": { "market": "", "capital": [], "holds": [], "towns": [], "roadExits": [] },
			},
			"units": {
				"own": [],
				"allies": [],
				"enemies": [],
				"bearers": [],
				"others": [],
				"builders": [],
				"otherBuilders": [],
			},
			"losses": [],
			"supply": [],
			"towns": [],
			"requestChoices": [],
			"training": { "limit": 10, "units": [], "queue": [] },
			"upkeep": { "nextAt": null, "cost": [], "short": [], "arriving": [] },
			"wagons": { "own": [], "others": [] },
			"builds": [],
			"fights": [],
			"buildings": { "own": [], "others": [] },
			"vision": [],
			"intel": [],
			"sendQueue": { "limit": 10, "items": [] },
			"frozenSeats": [], "kickVotes": [], "isHost": false, "inviteCode": null,
			"messages": [],
		},
	)


## The result the real client builds for a redirect it did not follow.
func _redirect() -> ApiResult:
	var response := { "result": HTTPRequest.RESULT_REDIRECT_LIMIT_REACHED, "status": 302 }
	return HttpApiClient.interpret(response)


func _banner(screen: Control) -> ConnectionBanner:
	var found := screen.find_children("*", "ConnectionBanner", true, false)
	assert_eq(found.size(), 1, "one banner per screen")
	return found[0] as ConnectionBanner


func _game_screen(api: FakeApiClient) -> GameScreen:
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 2
	var screen := GameScreen.new()
	screen.service = _service(api)
	screen.entry = entry
	add_child_autofree(screen)
	return screen


func _has_label(screen: Control, text: String) -> bool:
	for node in screen.find_children("*", "Label", true, false):
		var label: Label = node as Label
		if label != null and label.text == text:
			return true
	return false


## Network, timeout and 5xx failures show the banner with the error text. Any other server answer
## (a success, bad JSON, a 4xx, a 401, a refused redirect) proves the server was reached and hides
## it, so the banner never says "Retrying" while nothing retries (review finding 1); a local refusal
## leaves it alone.
func test_banner_kinds() -> void:
	var banner := ConnectionBanner.new()
	add_child_autofree(banner)
	assert_false(banner.visible, "hidden at first")
	assert_true(banner.observe(ApiResult.network_failure()))
	assert_true(banner.visible)
	assert_string_contains(banner.text(), "Could not reach the server.")
	assert_string_contains(banner.text(), ConnectionBanner.SUFFIX)
	assert_false(banner.observe(ApiResult.success(200, { })))
	assert_false(banner.visible, "a success hides it")
	assert_true(banner.observe(ApiResult.timeout_failure()))
	assert_true(banner.visible)
	banner.recovered()
	assert_false(banner.visible)
	assert_true(banner.observe(ApiResult.failure(503, "unavailable", "Down.")))
	assert_false(banner.observe(ApiResult.bad_json_failure(200)))
	assert_false(banner.visible, "bad JSON came from the server, so it hides it")
	banner.observe(ApiResult.network_failure())
	assert_false(banner.observe(ApiResult.failure(404, "game_not_found", "No such game.")))
	assert_false(banner.visible, "a 4xx hides it")
	banner.observe(ApiResult.network_failure())
	assert_false(banner.observe(ApiResult.failure(401, "unauthorized", "Sign in again.")))
	assert_false(banner.visible, "a 401 hides it")
	banner.observe(ApiResult.network_failure())
	assert_false(banner.observe(_redirect()))
	assert_false(banner.visible, "a redirect hides it")
	banner.observe(ApiResult.network_failure())
	var busy := ApiResult.failure(0, "busy", "Busy.", ApiResult.KIND_LOCAL)
	assert_false(banner.observe(busy))
	assert_true(banner.visible, "a local refusal sent nothing, so it proves nothing")


## A failed poll keeps the poller polling at its normal interval, so the next tick asks again and
## recovery needs no restart.
func test_poller_keeps_polling_after_failure() -> void:
	var api := FakeApiClient.new()
	api.queue(ApiResult.network_failure())
	api.queue(_view(1))
	var poller := ViewPoller.new(_service(api), "g1", ServerClock.new(), func() -> int: return 0, 5.0)
	watch_signals(poller)
	poller.start()
	poller.tick(0.1)
	await wait_process_frames(1)
	assert_signal_emitted(poller, "refresh_failed")
	poller.tick(5.0)
	await wait_process_frames(1)
	assert_eq(api.calls.size(), 2, "polled again after the failure")
	assert_eq(poller.view.revision, 1)


## The game screen shows the banner (not the status line) while polls cannot reach the server and
## hides it by itself once a poll is accepted; the view already held stays on screen meanwhile.
func test_game_screen_banner_shows_and_clears() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1))
	var screen := _game_screen(api)
	await wait_process_frames(3)
	var banner := _banner(screen)
	assert_false(banner.visible)

	api.queue(ApiResult.network_failure())
	screen.refresh_now()
	await wait_process_frames(2)
	assert_true(banner.visible, "shown while the server cannot be reached")
	assert_false(
		_has_label(screen, "Could not reach the server."),
		"the status line does not repeat it",
	)
	api.queue(ApiResult.timeout_failure())
	screen.refresh_now()
	await wait_process_frames(2)
	assert_true(banner.visible, "still shown while polls keep failing")

	api.queue(_view(1))
	screen.refresh_now()
	await wait_process_frames(2)
	assert_false(banner.visible, "hidden once a poll gets through")


## A send that cannot reach the server is never resent by itself, so it says "Message not sent" in
## the status line and does not show the "Retrying" banner (review finding 2); the draft is kept. A
## poll failure that is not network loss goes to the status line and leaves the banner hidden.
func test_game_screen_send_failure_and_other_errors() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1))
	var screen := _game_screen(api)
	await wait_process_frames(3)
	var banner := _banner(screen)
	var edit: LineEdit = null
	for node in screen.find_children("*", "LineEdit", true, false):
		edit = node as LineEdit
	edit.text = "hello"
	edit.text_changed.emit("hello")
	api.queue(ApiResult.network_failure())
	await screen.send()
	assert_false(banner.visible, "a failed send does not claim to retry")
	var not_sent := GameScreen.SEND_LOST_TEXT % "Could not reach the server."
	assert_true(_has_label(screen, not_sent), "the send says it was not sent")
	assert_eq(edit.text, "hello", "the draft is kept")

	api.queue(ApiResult.failure(404, "game_not_found", "No such game."))
	screen.refresh_now()
	await wait_process_frames(2)
	assert_false(banner.visible, "a 404 is not network loss")
	assert_true(_has_label(screen, "No such game."))


## The picker shows the banner when the game list cannot be loaded, reloads by itself after
## `retry_interval`, and hides the banner and lists the games once the server answers.
func test_picker_retries_until_server_answers() -> void:
	var api := FakeApiClient.new()
	api.queue(ApiResult.network_failure())
	api.queue(ApiResult.timeout_failure())
	var listed := { "games": [{ "gameId": "abcdef123456", "seat": 1, "seatCount": 3 }] }
	api.queue(ApiResult.success(200, listed))
	var picker := GamePickerScreen.new()
	picker.service = _service(api)
	add_child_autofree(picker)
	_manual_retry(picker)
	await wait_process_frames(2)
	var banner := _banner(picker)
	assert_eq(api.calls.size(), 1)
	assert_true(banner.visible, "shown while the list cannot be loaded")
	_tick_retry(picker)
	await wait_process_frames(2)
	assert_eq(api.calls.size(), 2, "reloaded by itself after the first failure")
	assert_true(banner.visible, "still shown while the reload fails")
	_tick_retry(picker)
	await wait_process_frames(2)
	assert_eq(api.calls.size(), 3, "reloaded by itself until it got through")
	assert_false(banner.visible, "hidden once the list loads")
	var game_buttons := 0
	for node in picker.find_children("*", "Button", true, false):
		var button: Button = node as Button
		if button != null and button.text.contains("Seat"):
			game_buttons += 1
	assert_eq(game_buttons, 1)
	_tick_retry(picker)
	await wait_process_frames(2)
	assert_eq(api.calls.size(), 3, "no more automatic reloads after a success")


## After a redirect answer the picker's Reload button asks again and lists the games, which is how
## the player gets going again since nothing reloads by itself (#284).
func test_picker_reload_after_redirect() -> void:
	var api := FakeApiClient.new()
	api.queue(ApiResult.network_failure())
	api.queue(_redirect())
	api.queue(_games(1))
	var picker := GamePickerScreen.new()
	picker.service = _service(api)
	add_child_autofree(picker)
	_manual_retry(picker)
	await wait_process_frames(2)
	_tick_retry(picker)
	await wait_process_frames(2)
	assert_true(_has_label(picker, "The server tried to redirect the request."))
	assert_false(_banner(picker).visible, "the redirect hides the banner")
	_tick_retry(picker)
	await wait_process_frames(2)
	assert_eq(api.calls.size(), 2, "nothing reloads by itself after a redirect")
	var reload: Button = null
	for node in picker.find_children("*", "Button", true, false):
		var button: Button = node as Button
		if button != null and button.text == "Reload":
			reload = button
	assert_not_null(reload, "the picker has a Reload button")
	if reload == null:
		return
	reload.pressed.emit()
	await wait_process_frames(2)
	assert_eq(api.calls.size(), 3, "Reload asked again")
	assert_eq(_game_button_count(picker), 1)
	assert_false(_banner(picker).visible)


## A failure that is not network loss (here a 400) shows its error and does not start
## automatic reloads.
func test_picker_does_not_retry_other_failures() -> void:
	var api := FakeApiClient.new()
	api.queue(ApiResult.failure(400, "bad_request", "Bad request."))
	var picker := GamePickerScreen.new()
	picker.service = _service(api)
	add_child_autofree(picker)
	_manual_retry(picker)
	await wait_process_frames(2)
	assert_false(_banner(picker).visible)
	assert_true(_has_label(picker, "Bad request."))
	_tick_retry(picker)
	await wait_process_frames(2)
	assert_eq(api.calls.size(), 1, "no automatic reload")


## After polls lose the connection, a poll answered with a 4xx, bad JSON or a redirect proves the
## server is reachable: the banner hides and the error goes to the status line (review finding 1).
func test_game_screen_http_error_after_loss_hides_banner() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1))
	var screen := _game_screen(api)
	await wait_process_frames(3)
	var banner := _banner(screen)
	var answers: Array[ApiResult] = [
		ApiResult.failure(404, "game_not_found", "No such game."),
		ApiResult.bad_json_failure(200),
		_redirect(),
	]
	for answer in answers:
		api.queue(ApiResult.network_failure())
		screen.refresh_now()
		await wait_process_frames(2)
		assert_true(banner.visible, "shown after the network failure")
		api.queue(answer)
		screen.refresh_now()
		await wait_process_frames(2)
		assert_false(banner.visible, "hidden by a %s answer" % answer.kind)
		assert_true(_has_label(screen, answer.error_message), "error in the status line")


## After the picker loses the connection, a reload answered with a 4xx, bad JSON or a redirect hides
## the banner, shows the error and stops the automatic reloads (review finding 1).
func test_picker_http_error_after_loss_hides_banner() -> void:
	var answers: Array[ApiResult] = [
		ApiResult.failure(400, "bad_request", "Bad request."),
		ApiResult.bad_json_failure(200),
		_redirect(),
	]
	for answer in answers:
		var api := FakeApiClient.new()
		api.queue(ApiResult.network_failure())
		api.queue(answer)
		var picker := GamePickerScreen.new()
		picker.service = _service(api)
		add_child_autofree(picker)
		_manual_retry(picker)
		await wait_process_frames(2)
		var banner := _banner(picker)
		assert_true(banner.visible, "shown after the network failure")
		_tick_retry(picker)
		await wait_process_frames(2)
		assert_eq(api.calls.size(), 2, "reloaded once")
		assert_false(banner.visible, "hidden by a %s answer" % answer.kind)
		assert_true(_has_label(picker, answer.error_message), "error in the status line")
		_tick_retry(picker)
		await wait_process_frames(2)
		assert_eq(api.calls.size(), 2, "no more automatic reloads")


func _games(count: int) -> ApiResult:
	var games: Array = []
	for index in count:
		games.append({ "gameId": "game%08d" % index, "seat": 0, "seatCount": 2 })
	return ApiResult.success(200, { "games": games })


func _game_button_count(picker: GamePickerScreen) -> int:
	var count := 0
	for node in picker.find_children("*", "Button", true, false):
		var button: Button = node as Button
		if button == null or button.is_queued_for_deletion():
			continue
		if button.text.contains("Seat"):
			count += 1
	return count


## While offline the picker keeps the last list it loaded, and an automatic reload does not flash
## "Loading..." (review finding 5); the next successful load replaces the list and hides the banner.
func test_picker_keeps_list_while_offline() -> void:
	var api := DeferredApiClient.new()
	var picker := GamePickerScreen.new()
	picker.service = _service(api)
	add_child_autofree(picker)
	_manual_retry(picker)
	await wait_process_frames(1)
	api.answer(0, _games(1))
	await wait_process_frames(1)
	assert_eq(_game_button_count(picker), 1)

	picker.load_games()
	await wait_process_frames(1)
	api.answer(1, ApiResult.network_failure())
	await wait_process_frames(1)
	var banner := _banner(picker)
	assert_true(banner.visible)
	assert_eq(_game_button_count(picker), 1, "the last list stays while offline")
	_tick_retry(picker)
	await wait_process_frames(1)
	assert_eq(api.calls.size(), 3, "an automatic reload is in flight")
	assert_false(_has_label(picker, "Loading..."), "automatic reloads do not flash Loading...")
	assert_eq(_game_button_count(picker), 1, "the list stays during the automatic reload")

	api.answer(2, _games(2))
	await wait_process_frames(2)
	assert_false(banner.visible)
	assert_eq(_game_button_count(picker), 2, "a successful load replaces the list")


## When a Reload overlaps an earlier load, only the newest load's answer counts: a stale network
## failure arriving after a fresh list neither wipes it, shows the banner nor starts automatic
## reloads (review finding 3).
func test_picker_drops_stale_answer() -> void:
	var api := DeferredApiClient.new()
	var picker := GamePickerScreen.new()
	picker.service = _service(api)
	add_child_autofree(picker)
	_manual_retry(picker)
	await wait_process_frames(1)
	picker.load_games()
	await wait_process_frames(1)
	assert_eq(api.calls.size(), 2, "the first load and the Reload are both in flight")
	api.answer(1, _games(2))
	await wait_process_frames(1)
	api.answer(0, ApiResult.network_failure())
	await wait_process_frames(2)
	assert_false(_banner(picker).visible, "the stale failure is dropped")
	assert_eq(_game_button_count(picker), 2, "the fresh list stays")
	_tick_retry(picker)
	await wait_process_frames(2)
	assert_eq(api.calls.size(), 2, "no automatic reload from a stale failure")
