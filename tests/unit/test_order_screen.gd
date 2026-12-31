extends GutTest
## Covers the order flow on the game screen with the fake API clients and the golden seat 0 view:
## taps on the map select a unit and a destination, the order row confirms or cancels, an accepted
## order is reported as sent, a failed one can be retried with the same key, and a poll updates or
## drops the selection. Map taps do nothing while the on-screen keyboard is open.

const STORE_PATH := "user://test_order_screen.json"
const GOLDEN := "res://tests/contract/view_seat0.json"
const SCOUT := "30000000-0000-4000-8000-000000000001"

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _view_result(revision: int, keep_units: bool = true) -> ApiResult:
	var body: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))
	body["revision"] = revision
	if not keep_units:
		var units: Dictionary = body["units"]
		units["own"] = []
	return ApiResult.success(200, body)


func _screen(api: ApiClient) -> GameScreen:
	var session := Session.new(api, _store)
	session.load_saved()
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = GameService.new(session)
	screen.entry = entry
	add_child_autofree(screen)
	return screen


## A screen that has received the golden view and has a map of a known size.
func _ready_screen(api: FakeApiClient) -> GameScreen:
	api.queue(_view_result(1))
	var screen := _screen(api)
	await wait_process_frames(3)
	_map(screen).size = Vector2(400, 400)
	return screen


func _map(screen: GameScreen) -> MapView:
	return screen.find_children("*", "Control", true, false).filter(
		func(node: Node) -> bool: return node is MapView
	)[0]


func _bar(screen: GameScreen) -> OrderBar:
	return screen.find_children("*", "VBoxContainer", true, false).filter(
		func(node: Node) -> bool: return node is OrderBar
	)[0]


## A left press on the middle of a space's hex, as a touch arrives.
func _tap(screen: GameScreen, space: String) -> void:
	var map := _map(screen)
	_press(map, MapLayout.center_of(space, map.camera))
	_press(map, MapLayout.center_of(space, map.camera), MOUSE_BUTTON_LEFT, false)


func _press(map: MapView, point: Vector2, button := MOUSE_BUTTON_LEFT, pressed := true) -> void:
	var event := InputEventMouseButton.new()
	event.button_index = button
	event.pressed = pressed
	event.position = point
	map._gui_input(event)


func _has_label(screen: Control, text: String) -> bool:
	for node in screen.find_children("*", "Label", true, false):
		var label: Label = node as Label
		if label != null and label.text == text:
			return true
	return false


func _posts(api: FakeApiClient) -> Array[Dictionary]:
	var posts: Array[Dictionary] = []
	for call in api.calls:
		if call["method"] == "POST":
			posts.append(call["body"])
	return posts


## Only a left press and release on a hex of the view is a tap: other buttons, a release with no
## press, motion, points off the map and a map with no view report nothing.
func test_map_reports_only_taps_on_spaces() -> void:
	var map := MapView.new()
	add_child_autofree(map)
	map.size = Vector2(400, 400)
	watch_signals(map)
	_press(map, Vector2(200, 200))
	_press(map, Vector2(200, 200), MOUSE_BUTTON_LEFT, false)
	assert_signal_not_emitted(map, "space_tapped", "no view yet")
	var view := GameView.new()
	view.spaces = ["0,0"]
	map.view = view
	var hub := MapLayout.center_of("0,0", map.camera)
	_press(map, hub, MOUSE_BUTTON_RIGHT)
	_press(map, hub, MOUSE_BUTTON_RIGHT, false)
	_press(map, hub, MOUSE_BUTTON_LEFT, false)
	_press(map, Vector2(-5, -5))
	_press(map, Vector2(-5, -5), MOUSE_BUTTON_LEFT, false)
	_press(map, MapLayout.center_of("0,1", map.camera))
	_press(map, MapLayout.center_of("0,1", map.camera), MOUSE_BUTTON_LEFT, false)
	map._gui_input(InputEventMouseMotion.new())
	assert_signal_not_emitted(map, "space_tapped")
	_press(map, hub)
	_press(map, hub, MOUSE_BUTTON_LEFT, false)
	assert_signal_emitted_with_parameters(map, "space_tapped", ["0,0", ""])


## The row is hidden until an own unit is tapped, offers Send only once a destination is tapped,
## and Cancel hides it again without posting anything.
func test_select_destination_and_cancel() -> void:
	var api := FakeApiClient.new()
	var screen := await _ready_screen(api)
	var bar := _bar(screen)
	assert_false(bar.visible)
	_tap(screen, "0,1")
	assert_false(bar.visible, "no own unit there")
	_tap(screen, "3,-3")
	assert_true(bar.visible)
	assert_eq(bar.prompt_text(), "Sct at Seat 1's hold: tap a destination")
	assert_false(bar.send_button().visible)
	assert_eq(bar.unit_buttons().size(), 0, "one unit there needs no choice")
	_tap(screen, "2,-2")
	assert_eq(bar.prompt_text(), "Send Sct to Seat 1's unclaimed town?")
	assert_true(bar.send_button().visible)
	assert_false(bar.send_button().disabled)
	assert_eq(_map(screen).order.destination, "2,-2", "the map outlines it")
	assert_eq(_posts(api).size(), 0, "nothing is sent before the confirm")
	bar.cancel_button().pressed.emit()
	assert_false(bar.visible)
	assert_eq(_posts(api).size(), 0)


## While the keyboard is open a map tap neither selects a unit nor picks a destination, and a
## selection or an open order row is kept (#235); with the keyboard closed again taps work.
func test_map_taps_do_nothing_while_the_keyboard_is_open() -> void:
	var api := FakeApiClient.new()
	var screen := await _ready_screen(api)
	var bar := _bar(screen)
	var keyboard := { "px": 700 }
	screen.read_keyboard_height = func() -> int: return keyboard["px"]
	_tap(screen, "3,-3")
	assert_false(bar.visible, "no selection while typing")
	keyboard["px"] = 0
	_tap(screen, "3,-3")
	keyboard["px"] = 700
	_tap(screen, "2,-2")
	assert_eq(bar.prompt_text(), "Sct at Seat 1's hold: tap a destination", "kept")
	keyboard["px"] = 0
	_tap(screen, "2,-2")
	keyboard["px"] = 700
	_tap(screen, "0,1")
	assert_true(bar.visible, "order row kept")
	assert_eq(bar.prompt_text(), "Send Sct to Seat 1's unclaimed town?")
	assert_eq(_map(screen).order.destination, "2,-2")


## Several own units in one hex get a button each; pressing one orders that unit.
func test_choose_between_units() -> void:
	var api := FakeApiClient.new()
	var result := _view_result(1)
	var units: Dictionary = result.body["units"]
	var own: Array = units["own"]
	own.append({ "id": "second", "kind": "soldier", "space": "3,-3", "travel": null })
	api.queue(result)
	var screen := _screen(api)
	await wait_process_frames(3)
	_map(screen).size = Vector2(400, 400)
	var bar := _bar(screen)
	_tap(screen, "3,-3")
	var buttons := bar.unit_buttons()
	assert_eq([buttons[0].text, buttons[1].text], ["Sct", "Sld"])
	assert_eq([buttons[0].button_pressed, buttons[1].button_pressed], [true, false])
	assert_gte(buttons[1].custom_minimum_size.y, TouchLayout.MIN_TOUCH_SIZE)
	buttons[1].pressed.emit()
	assert_eq(bar.prompt_text(), "Sld at Seat 1's hold: tap a destination")
	assert_true(bar.unit_buttons()[1].button_pressed)
	_tap(screen, "2,-2")
	assert_eq(bar.unit_buttons().size(), 0, "the confirm step has only Send and Cancel")
	api.queue(ApiResult.success(200, { "orderId": "o1", "sentAt": 5 }))
	api.queue(_view_result(2))
	await screen.send_order()
	assert_eq(_posts(api)[0]["unitId"], "second")


## Send posts the order, says only that it was sent, closes the row and refreshes the view.
func test_accepted_order_reports_sent() -> void:
	var api := FakeApiClient.new()
	var screen := await _ready_screen(api)
	_tap(screen, "3,-3")
	_tap(screen, "2,-2")
	api.queue(ApiResult.success(200, { "orderId": "o1", "sentAt": 5 }))
	api.queue(_view_result(2))
	_bar(screen).send_button().pressed.emit()
	await wait_process_frames(2)
	var posts := _posts(api)
	assert_eq(posts.size(), 1)
	assert_eq([posts[0]["unitId"], posts[0]["destination"]], [SCOUT, "2,-2"])
	assert_true(_has_label(screen, GameScreen.ORDER_SENT_TEXT))
	assert_false(_bar(screen).visible)
	var golden: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))
	var version := GameView.parse(golden).map_version
	assert_eq(api.calls.back()["path"], "/games/g1/view?since=1&map=%s" % version)
	_tap(screen, "3,-3")
	assert_false(_has_label(screen, GameScreen.ORDER_SENT_TEXT), "a new selection clears it")


## While the answer is on its way Send and Cancel are disabled and map taps change nothing.
func test_row_is_locked_while_sending() -> void:
	var api := DeferredApiClient.new()
	var screen := _screen(api)
	await wait_process_frames(2)
	api.answer(0, _view_result(1))
	await wait_process_frames(2)
	_map(screen).size = Vector2(400, 400)
	_tap(screen, "3,-3")
	_tap(screen, "2,-2")
	screen.send_order()
	var bar := _bar(screen)
	assert_true(bar.send_button().disabled)
	assert_true(bar.cancel_button().disabled)
	_tap(screen, "0,1")
	screen.send_order()
	assert_eq(bar.prompt_text(), "Send Sct to Seat 1's unclaimed town?")
	assert_eq(api.calls.size(), 2, "one view, one order")
	api.answer(1, ApiResult.success(200, { }))


## An order that cannot get through keeps the row and says so; Send again reuses the key.
func test_lost_order_keeps_the_row_for_a_retry() -> void:
	var api := FakeApiClient.new()
	var screen := await _ready_screen(api)
	_tap(screen, "3,-3")
	_tap(screen, "2,-2")
	api.queue(ApiResult.network_failure())
	await screen.send_order()
	var bar := _bar(screen)
	assert_true(bar.visible)
	assert_false(bar.send_button().disabled)
	var lost := GameScreen.ORDER_LOST_TEXT % "Could not reach the server."
	assert_true(_has_label(screen, lost))
	api.queue(ApiResult.success(200, { }))
	api.queue(_view_result(2))
	await screen.send_order()
	var posts := _posts(api)
	assert_eq(posts[1]["idempotencyKey"], posts[0]["idempotencyKey"])


## Giving up a lost order, by Cancel or by leaving the screen, drops its key: the same order made
## again is a new command, which the server cannot answer as a repeat of the one given up.
func test_abandoned_order_gets_a_new_key() -> void:
	var api := FakeApiClient.new()
	var screen := await _ready_screen(api)
	var service := screen.service
	for attempt in 3:
		_tap(screen, "3,-3")
		_tap(screen, "2,-2")
		api.queue(ApiResult.network_failure())
		await screen.send_order()
		if attempt < 2:
			_bar(screen).cancel_button().pressed.emit()
	screen.get_parent().remove_child(screen)
	api.queue(ApiResult.network_failure())
	await service.send_order("g1", SCOUT, "2,-2")
	screen.free()
	var keys: Array[String] = []
	for post in _posts(api):
		keys.append(str(post["idempotencyKey"]))
	assert_eq(keys.size(), 4)
	for first in keys.size():
		for second in range(first + 1, keys.size()):
			assert_ne(keys[first], keys[second], "sends %d and %d" % [first, second])


## A refused order shows the server's message and keeps the row.
func test_refused_order_shows_the_reason() -> void:
	var api := FakeApiClient.new()
	var screen := await _ready_screen(api)
	_tap(screen, "3,-3")
	_tap(screen, "2,-2")
	api.queue(ApiResult.failure(409, "no_bearer_available", "No bearer is free."))
	await screen.send_order()
	assert_true(_has_label(screen, "No bearer is free."))
	assert_true(_bar(screen).visible)


## A poll error that was on the status line does not make the next accepted poll wipe the order's
## outcome.
func test_order_outcome_survives_an_earlier_poll_error() -> void:
	var api := FakeApiClient.new()
	var screen := await _ready_screen(api)
	api.queue(ApiResult.bad_json_failure(200))
	screen.refresh_now()
	await wait_process_frames(2)
	_tap(screen, "3,-3")
	_tap(screen, "2,-2")
	api.queue(ApiResult.success(200, { }))
	api.queue(_view_result(2))
	await screen.send_order()
	await wait_process_frames(2)
	assert_true(_has_label(screen, GameScreen.ORDER_SENT_TEXT))


## A newer view without the selected unit closes the row.
func test_selection_ends_when_the_unit_is_gone() -> void:
	var api := FakeApiClient.new()
	var screen := await _ready_screen(api)
	_tap(screen, "3,-3")
	_tap(screen, "2,-2")
	api.queue(_view_result(2, false))
	screen.refresh_now()
	await wait_process_frames(2)
	assert_false(_bar(screen).visible)
	assert_eq(_map(screen).order.unit_id, "")


## Showing the order row, with a button for each of several units, picking a destination and hiding
## it again leave the map's size and view alone, with the inbox open and collapsed, so hexes do not
## move under the player's finger; the unit buttons sit side by side.
func test_order_row_does_not_resize_the_map(
		collapsed: bool = use_parameters([false, true]),
) -> void:
	var api := FakeApiClient.new()
	var result := _view_result(1)
	var units: Dictionary = result.body["units"]
	var own: Array = units["own"]
	own.append({ "id": "second", "kind": "soldier", "space": "3,-3", "travel": null })
	api.queue(result)
	var screen := _screen(api)
	screen.set_anchors_preset(Control.PRESET_TOP_LEFT)
	screen.size = Vector2(411, 860)
	screen.set_inbox_collapsed(collapsed)
	await wait_process_frames(3)
	var map := _map(screen)
	var before := map.get_global_rect()
	var view := [map.camera.center, map.camera.hex_size]
	_tap(screen, "3,-3")
	await wait_process_frames(2)
	assert_eq(map.get_global_rect(), before)
	assert_eq([map.camera.center, map.camera.hex_size], view)
	var buttons := _bar(screen).unit_buttons()
	assert_eq(buttons[0].global_position.y, buttons[1].global_position.y)
	_tap(screen, "2,-2")
	await wait_process_frames(2)
	assert_eq(map.get_global_rect(), before)
	assert_eq([map.camera.center, map.camera.hex_size], view)
	_bar(screen).cancel_button().pressed.emit()
	await wait_process_frames(2)
	assert_eq(map.get_global_rect(), before)
	assert_eq([map.camera.center, map.camera.hex_size], view)


## The map draws the golden view, with its units, fog, intel and bearers, and a selection, without
## an error.
func test_map_draws_the_golden_view() -> void:
	var api := FakeApiClient.new()
	var screen := await _ready_screen(api)
	_tap(screen, "3,-3")
	_tap(screen, "2,-2")
	_map(screen).queue_redraw()
	await wait_process_frames(3)
	assert_not_null(_map(screen).view)
	assert_eq(get_errors().size(), 0)


## A mouse click on the second unit's disc selects it, all the way from the map to the order row.
func test_click_on_a_disc_selects_that_unit() -> void:
	var api := FakeApiClient.new()
	var result := _view_result(1)
	var units: Dictionary = result.body["units"]
	var own: Array = units["own"]
	own.append({ "id": "second", "kind": "soldier", "space": "3,-3", "travel": null })
	api.queue(result)
	var screen := _screen(api)
	await wait_process_frames(3)
	var map := _map(screen)
	map.size = Vector2(400, 400)
	var discs := MapMarkers.for_view(map.view).filter(
		func(marker: MapMarkers.Marker) -> bool:
			return marker.unit != null and marker.unit.id == "second"
	)
	var disc: MapMarkers.Marker = discs[0]
	var at := MapView.disc_center(disc, map.camera)
	_press(map, at)
	_press(map, at, MOUSE_BUTTON_LEFT, false)
	assert_eq(_bar(screen).prompt_text(), "Sld at Seat 1's hold: tap a destination")


## The "My hold" button on the map puts the own hold back in the middle after panning away.
func test_recentre_button_returns_to_the_own_hold() -> void:
	var screen := await _ready_screen(FakeApiClient.new())
	var map := _map(screen)
	map.camera.open_on(map.camera.center, 3.0)
	map.recentre_on_hold()
	var home := map.camera.center
	map.camera.pan_by(Vector2(300, 300))
	assert_ne(map.camera.center, home, "panned away")
	var button: Button = screen.find_child("RecentreButton", true, false)
	button.pressed.emit()
	assert_eq(map.camera.center, home)
