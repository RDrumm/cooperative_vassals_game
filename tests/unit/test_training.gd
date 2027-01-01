extends GutTest
## Covers training at the hold on the client (#508): how the view's `training` is parsed and what
## cannot be afforded, what the hold's panel shows and reports (costs, time left, a full queue), the
## add and cancel commands with their idempotency keys, and in the game screen that the header's
## "Recruit" button opens the panel (#588), that its buttons send the commands and that the Train
## buttons stay where they are.

const STORE_PATH := "user://test_training.json"
const GOLDEN := "res://tests/contract/view_seat0.json"
const HOLD := "-3,0"
const TOWN := "-2,0"
const SOLDIER_JOB := "b0000000-0000-4000-8000-000000000001"
const SCOUT_JOB := "b0000000-0000-4000-8000-000000000002"

var _store: SessionStore
var _api: FakeApiClient


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")
	_api = FakeApiClient.new()


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _golden() -> Dictionary:
	return JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))


## The golden view with `goods` of the supply set, for example `{ "food": 10 }`.
func _golden_with(goods: Dictionary) -> Dictionary:
	var body := _golden()
	for entry: Dictionary in body["supply"]:
		if goods.has(entry["good"]):
			entry["amount"] = goods[entry["good"]]
	return body


## A golden view with `count` Scouts queued, none of them in training.
func _queued(count: int) -> Dictionary:
	var body := _golden_with({ "food": 100 })
	var queue: Array = []
	for index in count:
		queue.append({ "id": "job-%d" % index, "kind": "scout", "finishesAt": null })
	body["training"]["queue"] = queue
	return body


func _view() -> GameView:
	return GameView.parse(_golden())


func _service() -> GameService:
	var session := Session.new(_api, _store)
	session.load_saved()
	return GameService.new(session)


func _panel(body: Dictionary = _golden(), now_ms: int = 5000) -> HoldPanel:
	var panel := HoldPanel.new()
	add_child_autofree(panel)
	panel.open(GameView.parse(body), now_ms)
	return panel


## A game screen whose first polls have answered with `body`.
func _screen(body: Dictionary = _golden(), polls: int = 1) -> GameScreen:
	for poll in polls:
		_api.queue(ApiResult.success(200, body))
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = _service()
	screen.entry = entry
	add_child_autofree(screen)
	await wait_process_frames(3)
	# Whatever is left over must not answer a command.
	_api._queued.clear()
	return screen


## A game screen filling a viewport of `size`, with the recruit panel open.
func _recruiting(size: Vector2i, body: Dictionary) -> GameScreen:
	var viewport := SubViewport.new()
	viewport.size = size
	add_child_autofree(viewport)
	var screen := await _screen(body)
	screen.reparent(viewport, false)
	_recruit(screen)
	await wait_process_frames(4)
	return screen


## Presses "Recruit".
func _recruit(screen: GameScreen) -> void:
	screen._hold_desk.button.button_pressed = true


## The path and body of the last POST.
func _last_post() -> Array:
	for index in range(_api.calls.size() - 1, -1, -1):
		var call: Dictionary = _api.calls[index]
		if call["method"] == "POST":
			return [call["path"], call["body"]]
	return []


func _key() -> String:
	return _last_post()[1]["idempotencyKey"]


## A view without training, or with a part of it missing or of the wrong type, is refused.
func test_bad_training_is_refused() -> void:
	var body := _golden()
	body.erase("training")
	assert_null(GameView.parse(body))
	for key: String in ["limit", "units", "queue"]:
		body = _golden()
		(body["training"] as Dictionary).erase(key)
		assert_null(GameView.parse(body), key)
	for key: String in ["kind", "durationMs", "cost"]:
		body = _golden()
		(body["training"]["units"][0] as Dictionary).erase(key)
		assert_null(GameView.parse(body), key)
	for key: String in ["id", "kind", "finishesAt"]:
		body = _golden()
		(body["training"]["queue"][1] as Dictionary).erase(key)
		assert_null(GameView.parse(body), key)
	body = _golden()
	body["training"]["queue"][0]["finishesAt"] = "soon"
	assert_null(GameView.parse(body))


## What is short is the cost less what the supply holds, good by good; nothing when it is enough.
func test_the_shortfall() -> void:
	var view := _view()
	var soldier := view.training.offers[0]
	var short := TrainingState.shortfall(soldier, view.supply)
	assert_eq(HoldPanel.short_text(short), "Not enough: 10 more Food")
	view = GameView.parse(_golden_with({ "food": 10, "gold": 10, "wood": 5 }))
	assert_eq(TrainingState.shortfall(soldier, view.supply).size(), 0, "exactly enough")
	view = GameView.parse(_golden_with({ "food": 3, "gold": 4, "wood": 5 }))
	short = TrainingState.shortfall(soldier, view.supply)
	assert_eq(HoldPanel.short_text(short), "Not enough: 6 more Gold, 7 more Food")


## Each kind shows its cost and time; one that cannot be paid for is off and says what is short.
func test_the_panel_shows_cost_and_what_is_short() -> void:
	var panel := _panel(_golden_with({ "food": 5 }))
	assert_eq(panel.price_line("soldier"), "Gold 10, Food 10, Wood 5, takes 4 h")
	assert_eq(panel.price_line("scout"), "Gold 5, Food 5, takes 2 h")
	assert_true(panel.train_button("soldier").disabled)
	assert_eq(panel.short_line("soldier"), "Not enough: 5 more Food")
	assert_false(panel.train_button("scout").disabled)
	assert_eq(panel.short_line("scout"), "")


## The queue shows the time left of the unit in training, rounded up and never "0 min", and counts
## down between views; the others wait.
func test_the_panel_shows_the_queue_and_time_left() -> void:
	var panel := _panel()
	assert_eq(panel.heading_text(), "Your hold: 2 of 10 queued")
	assert_eq(
		panel.job_lines(),
		["1. Soldier: 4 h left", "2. Scout: waiting"] as Array[String],
	)
	panel.update_time(14405000 - 4800000)
	assert_eq(panel.job_lines()[0], "1. Soldier: 1 h 20 min left")
	panel.update_time(14405000 - 60001)
	assert_eq(panel.job_lines()[0], "1. Soldier: 2 min left")
	panel.update_time(99999999)
	assert_eq(panel.job_lines()[0], "1. Soldier: 1 min left")


## At the limit no kind can be queued, however much the supply holds, and the panel says why; one
## place free, they can. An empty queue says so, and counting down has nothing to change.
func test_a_full_and_an_empty_queue() -> void:
	var panel := _panel(_queued(10))
	assert_eq(panel.heading_text(), "Your hold: queue full (10 of 10)")
	assert_true(panel.train_button("scout").disabled)
	panel.show_view(GameView.parse(_queued(9)), 0)
	assert_eq(panel.heading_text(), "Your hold: 9 of 10 queued")
	assert_false(panel.train_button("scout").disabled)
	panel.show_view(GameView.parse(_queued(0)), 0)
	assert_eq(panel.heading_text(), "Your hold: 0 of 10 queued")
	panel.update_time(6000)
	assert_eq(panel.job_lines(), [HoldPanel.EMPTY_TEXT] as Array[String])


## A button and a cross report their kind and job; while sending all are off, and afterwards only
## what cannot be paid for stays off. A fresh view keeps the same button.
func test_the_panel_reports_and_goes_busy() -> void:
	var panel := _panel(_golden_with({ "food": 5 }))
	watch_signals(panel)
	var scout := panel.train_button("scout")
	scout.pressed.emit()
	assert_signal_emitted_with_parameters(panel, "train_pressed", ["scout"])
	panel.cancel_button(SCOUT_JOB).pressed.emit()
	assert_signal_emitted_with_parameters(panel, "cancel_pressed", [SCOUT_JOB])
	panel.set_busy(true)
	assert_true(scout.disabled)
	assert_true(panel.cancel_button(SOLDIER_JOB).disabled)
	panel.show_view(GameView.parse(_golden_with({ "food": 5 })), 0)
	assert_same(panel.train_button("scout"), scout)
	assert_true(scout.disabled, "still sending")
	assert_true(panel.cancel_button(SOLDIER_JOB).disabled)
	panel.set_busy(false)
	assert_false(scout.disabled)
	assert_false(panel.cancel_button(SOLDIER_JOB).disabled)
	assert_true(panel.train_button("soldier").disabled, "still too dear")


## Adding posts the kind with a key; an unanswered add keeps it for the retry, so it cannot pay
## twice, and an answered one does not.
func test_the_add_command() -> void:
	var service := _service()
	_api.queue(ApiResult.timeout_failure())
	await service.training.add("g1", "scout", _view(), 5000)
	assert_eq(_last_post()[0], "/games/g1/training")
	assert_eq(_last_post()[1]["kind"], "scout")
	var first := _key()
	_api.queue(ApiResult.success(200, { "jobId": "x" }))
	await service.training.add("g1", "scout", _view(), 5000)
	assert_eq(_key(), first)
	_api.queue(ApiResult.success(200, { "jobId": "y" }))
	await service.training.add("g1", "scout", _view(), 5000)
	assert_ne(_key(), first, "a second unit")


## An unanswered add is forgotten once a view shows a new job of its kind, so that pressing again
## queues another; the jobs that were there before, and another kind's, do not settle it.
func test_a_view_settles_a_lost_add() -> void:
	var service := _service()
	var before := _view()
	_api.queue(ApiResult.timeout_failure())
	await service.training.add("g1", "scout", before, 5000)
	var first := _key()
	service.training.settle("g1", _view())
	var body := _golden()
	(body["training"]["queue"] as Array).append({ "id": "new", "kind": "soldier", "finishesAt": null })
	service.training.settle("g1", GameView.parse(body))
	_api.queue(ApiResult.timeout_failure())
	await service.training.add("g1", "scout", before, 5000)
	assert_eq(_key(), first, "nothing new of its kind")
	(body["training"]["queue"] as Array).append({ "id": "newer", "kind": "scout", "finishesAt": null })
	service.training.settle("g1", GameView.parse(body))
	_api.queue(ApiResult.success(200, { }))
	await service.training.add("g1", "scout", before, 5000)
	assert_ne(_key(), first)


## A unit can finish before any view showed it: from the first send plus its training time on, a
## view without it forgets the lost add, so that pressing again queues a unit. Earlier it does not,
## and a retry does not move that time.
func test_a_unit_finished_unseen_settles_a_lost_add() -> void:
	var service := _service()
	_api.queue(ApiResult.timeout_failure())
	await service.training.add("g1", "scout", _view(), 5000)
	var first := _key()
	_api.queue(ApiResult.timeout_failure())
	await service.training.add("g1", "scout", _view(), 6000000)
	var later := _golden()
	later["serverTime"] = 5000 + 7200000 - 1
	service.training.settle("g1", GameView.parse(later))
	_api.queue(ApiResult.timeout_failure())
	await service.training.add("g1", "scout", _view(), 6000000)
	assert_eq(_key(), first, "it may still be in training")
	later["serverTime"] = 5000 + 7200000
	service.training.settle("g1", GameView.parse(later))
	_api.queue(ApiResult.success(200, { }))
	await service.training.add("g1", "scout", _view(), 6000000)
	assert_ne(_key(), first)


## Cancelling posts to the job without a key and forgets unanswered adds; leaving the game does
## too.
func test_cancel_and_forget_drop_a_lost_add() -> void:
	var service := _service()
	var forgetters: Array[Callable] = [
		func() -> void:
			_api.queue(ApiResult.success(200, { }))
			await service.training.cancel("g1", SOLDIER_JOB)
			assert_eq(_last_post(), ["/games/g1/training/%s/cancel" % SOLDIER_JOB, { }]),
		func() -> void: service.training.forget("g1"),
	]
	for index in forgetters.size():
		_api.queue(ApiResult.timeout_failure())
		await service.training.add("g1", "scout", _view(), 5000)
		var first := _key()
		await forgetters[index].call()
		_api.queue(ApiResult.success(200, { }))
		await service.training.add("g1", "scout", _view(), 5000)
		assert_ne(_key(), first, "way %d" % index)


## "Recruit" stands beside "Build" and opens the panel in place of the lists; pressing it again,
## Close, the inbox or being removed from the game ends it and releases the button, which a removed
## player cannot press.
func test_the_recruit_button_opens_the_panel() -> void:
	var screen := await _screen()
	var panel := screen._hold_desk.panel
	var button := screen._hold_desk.button
	assert_eq(button.text, "Recruit")
	assert_eq(button.get_parent(), screen._build_button.get_parent())
	assert_eq(button.get_index(), screen._build_button.get_index() + 1)
	assert_false(panel.visible)
	screen.set_inbox_collapsed(false)
	_recruit(screen)
	assert_true(panel.is_visible_in_tree())
	assert_true(screen.is_inbox_collapsed())
	assert_eq(panel.job_lines().size(), 2, "filled")
	button.button_pressed = false
	assert_false(panel.visible)
	assert_false(screen._lists_scroll.visible)
	_recruit(screen)
	panel.close_button().pressed.emit()
	assert_false(panel.visible)
	assert_false(button.button_pressed, "closed")
	assert_false(screen._lists_scroll.visible)
	_recruit(screen)
	screen.set_inbox_collapsed(false)
	assert_false(panel.visible)
	assert_false(button.button_pressed, "inbox")
	_recruit(screen)
	screen._show_removed()
	assert_false(panel.visible, "removed")
	assert_false(button.button_pressed)
	assert_true(button.disabled)


## A tap on the own hold no longer opens the panel, whether or not it selects a unit there; it still
## selects one, and while the panel is open a tap elsewhere or a destination leaves it open.
func test_a_tap_on_the_hold_opens_nothing() -> void:
	var body := _golden()
	body["units"]["own"][0]["space"] = HOLD
	var screen := await _screen(body)
	var panel := screen._hold_desk.panel
	screen._on_space_tapped(HOLD)
	assert_true(screen._orders.is_selecting(), "a unit stands on the hold")
	assert_false(panel.visible)
	screen._on_space_tapped(HOLD)
	assert_false(panel.visible, "as a destination")
	_recruit(screen)
	screen._on_order_cancelled()
	screen._on_space_tapped(HOLD)
	screen._on_space_tapped("0,0")
	assert_true(panel.visible)
	screen._on_order_cancelled()
	screen._on_space_tapped("3,-3")
	assert_true(panel.visible)


## The recruit panel, a town's and the other header views share the same part of the screen.
func test_the_panels_close_each_other() -> void:
	var screen := await _screen()
	var panel := screen._hold_desk.panel
	var button := screen._hold_desk.button
	screen._on_space_tapped(TOWN)
	_recruit(screen)
	assert_true(panel.visible)
	assert_false(screen._town_panel.visible)
	screen._on_order_cancelled()
	screen._on_space_tapped(TOWN)
	assert_false(panel.visible)
	assert_false(button.button_pressed)
	assert_true(screen._town_panel.visible)
	for other: Button in [
		screen._seats_button,
		screen._fights_button,
		screen._supply_button,
		screen._build_button,
	]:
		_recruit(screen)
		assert_false(other.button_pressed, other.text)
		other.button_pressed = true
		assert_false(panel.visible, other.text)
		assert_false(button.button_pressed, other.text)
		_recruit(screen)
		assert_false(other.button_pressed, other.text)
		assert_true(panel.visible, other.text)


## On a phone and in a PC window, neither Train button moves as units are added, as one or both
## become unaffordable, as the queue fills and its scrollbar comes, or as a status line comes. The
## panel keeps its part of the screen, and the header, with "Recruit" in it, stays within the width.
func test_the_train_buttons_stay_put() -> void:
	# The longest line a training command leaves over the map.
	var lost := HoldDesk.LOST_TEXT % ApiResult.timeout_failure().error_message
	for size: Vector2i in [Vector2i(412, 915), Vector2i(360, 640), Vector2i(1152, 648)]:
		var screen := await _recruiting(size, _golden_with({ "food": 100, "gold": 100 }))
		var panel := screen._hold_desk.panel
		var soldier := panel.train_button("soldier")
		var scout := panel.train_button("scout")
		var places := [soldier.get_global_rect(), scout.get_global_rect()]
		for step: Array in [[1, 100], [3, 100], [4, 7], [5, 0], [9, 100], [10, 100], [0, 100]]:
			var body := _queued(step[0])
			for entry: Dictionary in body["supply"]:
				if entry["good"] in ["food", "gold", "wood"]:
					entry["amount"] = step[1]
			screen._on_view_changed(GameView.parse(body))
			screen._status_label.text = lost if step[0] % 2 == 1 else ""
			await wait_process_frames(4)
			assert_eq(
				[soldier.get_global_rect(), scout.get_global_rect()],
				places,
				"%s with %s" % [size, step],
			)
		assert_almost_eq(screen._below.size.y, size.y * TownDesk.RECRUIT_SHARE, 1.0, str(size))
		for control: Control in screen._hold_desk.button.get_parent().get_children():
			assert_lte(control.get_global_rect().end.x, float(size.x), "%s %s" % [size, control])
		screen._supply_button.button_pressed = true
		await wait_process_frames(4)
		assert_almost_eq(screen._below.size.y / screen._map.size.y, 0.5, 0.02, str(size))
		assert_eq(screen._lists_scroll.vertical_scroll_mode, ScrollContainer.SCROLL_MODE_AUTO)


## Pressing a kind's button posts it, says so and asks for a fresh view; the cross cancels.
func test_the_buttons_send_the_commands() -> void:
	var screen := await _screen(_golden_with({ "food": 50 }))
	var panel := screen._hold_desk.panel
	_recruit(screen)
	_api.queue(ApiResult.success(200, { "jobId": "x" }))
	var fresh := _queued(3)
	fresh["revision"] = 8
	_api.queue(ApiResult.success(200, fresh))
	panel.train_button("soldier").pressed.emit()
	await wait_process_frames(3)
	assert_eq(_last_post()[0], "/games/g1/training")
	assert_eq(_last_post()[1]["kind"], "soldier")
	assert_eq(screen._status_label.text, "Soldier added to the training queue.")
	assert_eq(panel.job_lines().size(), 3, "the fresh view")
	_api.queue(ApiResult.success(200, { }))
	_api.queue(ApiResult.success(200, fresh))
	panel.cancel_button("job-1").pressed.emit()
	await wait_process_frames(3)
	assert_eq(_last_post()[0], "/games/g1/training/job-1/cancel")
	assert_eq(screen._status_label.text, HoldDesk.CANCELLED_TEXT)


## A refusal shows the server's words, a lost send says the change may not have been made, and the
## buttons come back.
func test_a_refused_or_lost_command_says_so() -> void:
	var screen := await _screen(_golden_with({ "food": 50 }))
	_recruit(screen)
	_api.queue(ApiResult.failure(409, "queue_full", "Queue full.", ApiResult.KIND_CLIENT_ERROR))
	_api.queue(ApiResult.success(200, _golden_with({ "food": 50 })))
	await screen._hold_desk.train("scout")
	assert_eq(screen._status_label.text, "Queue full.")
	assert_false(screen._hold_desk.panel.train_button("scout").disabled)
	var lost := ApiResult.timeout_failure()
	_api.queue(lost)
	await screen._hold_desk.cancel(SOLDIER_JOB)
	assert_eq(screen._status_label.text, HoldDesk.LOST_TEXT % lost.error_message)
	assert_false(screen._hold_desk.panel.cancel_button(SOLDIER_JOB).disabled)


## The screen counts the open panel down as the game clock runs.
func test_the_screen_counts_the_panel_down() -> void:
	var screen := await _screen()
	_recruit(screen)
	var later := screen._poller.clock.now_ms(ServerClock.device_now_ms()) + 3600000
	screen._poller.clock.observe(later, ServerClock.device_now_ms(), 1.0, true)
	screen._process(0.0)
	assert_eq(screen._hold_desk.panel.job_lines()[0], "1. Soldier: 3 h left")


## Leaving the game screen forgets its unanswered adds.
func test_leaving_the_game_forgets_adds() -> void:
	var screen := await _screen()
	_api.queue(ApiResult.timeout_failure())
	await screen._hold_desk.train("scout")
	var first := _key()
	var service := screen.service
	screen.free()
	_api.queue(ApiResult.success(200, { }))
	await service.training.add("g1", "scout", _view(), 5000)
	assert_ne(_key(), first)
