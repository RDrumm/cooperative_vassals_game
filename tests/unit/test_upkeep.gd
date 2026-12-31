extends GutTest
## Covers upkeep on the client (#509): how the view's `upkeep` and a loss's `disbanded` are parsed,
## the mark on the "Supply" button, the warning and next upkeep in that view, and the notice and
## gravestone of a disbanded unit, also when it was disbanded while the app was closed.

const STORE_PATH := "user://test_upkeep.json"
const SEEN_PATH := "user://test_upkeep_seen.json"
const GOLDEN := "res://tests/contract/view_seat0.json"
const HOUR_MS := 60 * 60 * 1000

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")
	DirAccess.remove_absolute(SEEN_PATH)


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")
	DirAccess.remove_absolute(SEEN_PATH)


func _golden() -> Dictionary:
	return JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))


func _goods(pairs: Dictionary) -> Array[Dictionary]:
	var list: Array[Dictionary] = []
	for good: String in pairs:
		list.append({ "good": good, "amount": pairs[good] })
	return list


## An `upkeep` block with its next upkeep two hours after the golden view's time.
func _upkeep(cost: Dictionary, short: Dictionary, arriving: Dictionary = { }) -> Dictionary:
	return {
		"nextAt": 5000 + 2 * HOUR_MS,
		"cost": _goods(cost),
		"short": _goods(short),
		"arriving": _goods(arriving),
	}


## The golden view with `losses` in place of its own, and `upkeep` when one is given.
func _body(losses: Array, upkeep: Dictionary = { }) -> Dictionary:
	var body := _golden()
	body["losses"] = losses
	if not upkeep.is_empty():
		body["upkeep"] = upkeep
	return body


func _disbanded(kind: String, space: String, missing: Array) -> Dictionary:
	return {
		"unitId": "d-" + kind,
		"kind": kind,
		"space": space,
		"lostAt": 4000,
		"disbanded": { "missing": missing },
	}


## A game screen as a freshly started app opens it, with the seen losses saved on the device.
func _screen(body: Dictionary) -> GameScreen:
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(200, body))
	var session := Session.new(api, _store)
	session.load_saved()
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = GameService.new(session)
	screen.entry = entry
	screen.loss_seen = SeenIds.new(SEEN_PATH, "acc-1", "g1")
	screen.size = Vector2(400, 700)
	add_child_autofree(screen)
	await wait_process_frames(3)
	return screen


func _summary_amounts(summary: UpkeepSummary) -> Array[Array]:
	var found: Array[Array] = []
	for piece in summary.get_children():
		if piece is HBoxContainer:
			var picture := piece.get_child(0) as TextureRect
			found.append([picture.tooltip_text, (piece.get_child(1) as Label).text])
	return found


## A view without `upkeep`, with a part of it missing or mistyped, or with a `disbanded` that names
## no good is refused as a whole; a game without an upkeep (`nextAt` null) is read.
func test_a_bad_upkeep_is_refused() -> void:
	var missing := _golden()
	missing.erase("upkeep")
	assert_null(GameView.parse(missing))
	for key: String in ["nextAt", "cost", "short", "arriving"]:
		var body := _golden()
		(body["upkeep"] as Dictionary).erase(key)
		assert_null(GameView.parse(body), key)
	for bad: Variant in [null, "x", { }, { "missing": [] }, { "missing": [1] }]:
		var lost := _disbanded("soldier", "0,0", ["food"])
		lost["disbanded"] = bad
		assert_null(GameView.parse(_body([lost])), str(bad))
	var none := _golden()
	none["upkeep"]["nextAt"] = null
	assert_eq(GameView.parse(none).upkeep.next_at, -1)


## The warning names what the supply lacks and, only when Wagons are due in time, what they bring.
## A covered upkeep has none, whatever is on the road.
func test_the_warning_says_what_is_short_and_what_is_due() -> void:
	var cost := { "gold": 3, "food": 4 }
	var cases: Array[Array] = [
		[_upkeep(cost, { }), ""],
		[_upkeep(cost, { }, { "food": 7 }), ""],
		[_upkeep(cost, { "food": 3 }), "Next upkeep: the supply lacks 3 Food."],
		[
			_upkeep(cost, { "gold": 1, "food": 3 }, { "food": 2 }),
			"Next upkeep: the supply lacks 1 Gold, 3 Food. Wagons due in time bring 2 Food.",
		],
	]
	for case: Array in cases:
		var upkeep := UpkeepState.parse(case[0])
		assert_eq(UpkeepDesk.warning_text(upkeep), case[1])


## While the supply is short the "Supply" button carries a mark and no warning shows by itself;
## "Supply" opens with the warning above the cost. A covering view takes both away, and a removed
## account sees neither.
func test_a_short_supply_marks_the_button_and_warns_inside() -> void:
	var short := _upkeep({ "food": 4 }, { "food": 4 })
	var screen := await _screen(_body([], short))
	var button := screen._supply_button
	var warning := screen._upkeep.warning
	assert_eq(button.text, "Supply (!)")
	assert_false(warning.is_visible_in_tree())
	button.button_pressed = true
	await wait_process_frames(2)
	assert_true(warning.is_visible_in_tree())
	assert_eq(screen._upkeep.warning_shown(), "Next upkeep: the supply lacks 4 Food.")
	assert_lt(warning.get_index(), screen._upkeep.summary.get_index())
	screen._on_view_changed(GameView.parse(_body([], short)))
	assert_eq(button.text, "Supply (!)", "one mark however many views")
	screen._on_view_changed(GameView.parse(_body([], _upkeep({ "food": 4 }, { }))))
	assert_eq(button.text, "Supply")
	assert_false(warning.visible)
	screen._on_view_changed(GameView.parse(_body([], short)))
	screen._show_removed()
	assert_eq(button.text, "Supply")
	assert_false(warning.visible)


## The mark follows whatever else the button says and leaves it there.
func test_the_mark_keeps_what_the_button_says() -> void:
	var screen := await _screen(_body([], _upkeep({ }, { })))
	screen._supply_button.text = "Supply (2 new)"
	screen._upkeep.show_view(GameView.parse(_body([], _upkeep({ "food": 4 }, { "food": 4 }))), 5000)
	assert_eq(screen._supply_button.text, "Supply (2 new) (!)")
	screen._upkeep.clear()
	assert_eq(screen._supply_button.text, "Supply (2 new)")


## "Supply" opens with the time to the next upkeep and its cost above the goods, both closing with
## it; the time counts down between views.
func test_supply_shows_the_next_upkeep_and_its_cost() -> void:
	var screen := await _screen(_body([], _upkeep({ "gold": 3, "food": 4 }, { })))
	var summary := screen._upkeep.summary
	assert_false(summary.is_visible_in_tree())
	screen._supply_button.button_pressed = true
	await wait_process_frames(2)
	assert_true(summary.is_visible_in_tree())
	assert_lt(summary.get_index(), screen._supply_panel.get_index())
	assert_eq(summary.text(), "Next upkeep in 2 h:")
	assert_eq(_summary_amounts(summary), [["Gold", "3"], ["Food", "4"]] as Array[Array])
	screen._poller.clock.observe(5000 + HOUR_MS, ServerClock.device_now_ms(), 1.0, true)
	await wait_process_frames(2)
	assert_eq(summary.text(), "Next upkeep in 1 h:")
	screen._supply_button.button_pressed = false
	assert_false(summary.visible)


## A seat with no units reads that there is nothing to pay, and a game without upkeep shows none.
func test_supply_without_a_cost_or_an_upkeep() -> void:
	var screen := await _screen(_body([], _upkeep({ }, { })))
	assert_eq(screen._upkeep.summary.text(), "Next upkeep in 2 h: nothing to pay")
	var body := _body([], _upkeep({ }, { }))
	body["upkeep"]["nextAt"] = null
	screen._on_view_changed(GameView.parse(body))
	assert_eq(screen._upkeep.summary.text(), "")


## The notice says which unit was disbanded, where, what ran short and when.
func test_the_notice_says_which_unit_why_and_when() -> void:
	var losses := [_disbanded("soldier", "0,1", ["food"])]
	var view := GameView.parse(_body(losses))
	assert_eq(
		LossNotice.notice_text(view, view.losses[0], 1),
		"Soldier disbanded at 0,1\nnot enough Food for upkeep\ngame time 0:00:04",
	)
	losses = [_disbanded("scout", "1,-1", ["gold", "food"])]
	view = GameView.parse(_body(losses))
	assert_eq(
		LossNotice.notice_text(view, view.losses[0], 1),
		"Scout disbanded at 1,-1\nnot enough Gold and Food for upkeep\ngame time 0:00:04",
	)


## A unit disbanded while the app was closed is reported when the game is opened, again until the
## cross is pressed, and not after.
func test_a_disbanding_is_told_after_the_app_was_closed() -> void:
	var body := _body([_disbanded("scout", "1,-1", ["food"])])
	for start in 2:
		var screen := await _screen(body)
		assert_true(screen._loss_notice.visible, "start %d" % start)
		assert_string_starts_with(screen._loss_notice.text(), "Scout disbanded at 1,-1\n")
		if start == 1:
			screen._loss_notice.dismiss_button().pressed.emit()
	var after := await _screen(body)
	assert_false(after._loss_notice.visible)


## A disbanded Soldier or Scout has the gravestone of a lost one, and a tap on it says that it was
## disbanded and what ran short.
func test_a_disbanded_unit_has_a_gravestone() -> void:
	for kind: String in ["soldier", "scout"]:
		var view := GameView.parse(_body([_disbanded(kind, "1,-1", ["food"])]))
		var stones := MapLossMarks.by_space(view, view.server_time, SeenIds.new())
		assert_eq(stones.keys(), ["1,-1"], kind)
		assert_eq(
			LossInfo.info_text(view, "1,-1", stones["1,-1"]),
			"Lost at 1,-1\n%s disbanded, not enough Food, game time 0:00:04" % kind.capitalize(),
		)
