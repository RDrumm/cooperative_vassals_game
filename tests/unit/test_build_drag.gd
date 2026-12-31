extends GutTest
## Covers dragging a job in the "Build" panel to another place in the queue (#530, #556): with
## mouse and touch, the held row highlighted and moving to where it would land, what a release
## sends, and a view, a cancel or a refused move arriving in the middle.

const STORE_PATH := "user://test_build_drag.json"
const GOLDEN := "res://tests/contract/view_seat0.json"

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _golden() -> Dictionary:
	return JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))


## Four jobs: one started, then three waiting.
func _queue() -> GameView:
	var view := GameView.new()
	view.holds = { 0: "0,0" }
	var rows := [["a", "1,0", true], ["b", "2,0", false], ["c", "3,0", false], ["d", "4,0", false]]
	for row: Array in rows:
		var job := GameView.BuildJob.new()
		job.id = row[0]
		job.kind = "repair"
		job.space = row[1]
		job.started = row[2]
		view.builds.append(job)
	return view


func _panel(view: GameView) -> BuildPanel:
	var panel := BuildPanel.new()
	panel.size = Vector2(360, 600)
	add_child_autofree(panel)
	panel.show_view(view, 0)
	await wait_process_frames(2)
	return panel


func _ids(panel: BuildPanel) -> Array[String]:
	var ids: Array[String] = []
	for line in panel.job_lines():
		var space := line.get_slice("Repair road: ", 1).get_slice("\n", 0)
		ids.append(space)
	return ids


func _handle_middle(panel: BuildPanel, job_id: String) -> Vector2:
	return panel.job_button(job_id, "drag").get_global_rect().get_center()


## Sends a mouse button or motion through the viewport, as the engine does.
func _mouse(panel: BuildPanel, at: Vector2, pressed: bool, moving: bool = false) -> void:
	var event: InputEventMouse
	if moving:
		var motion := InputEventMouseMotion.new()
		motion.button_mask = MOUSE_BUTTON_MASK_LEFT
		event = motion
	else:
		var button := InputEventMouseButton.new()
		button.button_index = MOUSE_BUTTON_LEFT
		button.pressed = pressed
		event = button
	event.position = at
	event.global_position = at
	panel.get_viewport().push_input(event, true)


## A finger's press, move or release at `point` of the viewport, through the engine's input so that
## it makes mouse events.
func _touch(point: Vector2, pressed: bool, moving: bool = false) -> void:
	var at := get_viewport().get_final_transform() * point
	if moving:
		var drag := InputEventScreenDrag.new()
		drag.position = at
		Input.parse_input_event(drag)
	else:
		var touch := InputEventScreenTouch.new()
		touch.position = at
		touch.pressed = pressed
		Input.parse_input_event(touch)
	Input.flush_buffered_events()


## The height of the middle of a job's row.
func _middle(panel: BuildPanel, job_id: String) -> float:
	return panel.job_button(job_id, "open").get_global_rect().get_center().y


func _open(api: FakeApiClient) -> GameScreen:
	for poll in 3:
		api.queue(ApiResult.success(200, _golden()))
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
	await wait_process_frames(3)
	return screen


func _child(screen: GameScreen, type: Variant) -> Node:
	for node in screen.find_children("*", "", true, false):
		if is_instance_of(node, type):
			return node
	return null


## Letting a waiting job go above another waiting one asks to put it in front, below the last one to
## put it at the end; a started job is never passed, and no change asks nothing.
func test_dragging_asks_for_a_move() -> void:
	var panel := await _panel(_queue())
	watch_signals(panel)
	panel.drop("c", _middle(panel, "c"))
	assert_signal_not_emitted(panel, "move_requested", "back where it was")
	panel.drop("d", _middle(panel, "a") - 500.0)
	assert_signal_emitted_with_parameters(panel, "move_requested", ["d", "b"])
	await wait_process_frames(2)
	panel.drop("b", _middle(panel, "d") + 500.0)
	assert_signal_emitted_with_parameters(panel, "move_requested", ["b", ""])


## A view that arrives during a drag does not rebuild the list under the finger.
func test_a_drag_holds_the_list() -> void:
	var view := _queue()
	var panel := await _panel(view)
	var handle := panel.job_button("b", "drag")
	var press := InputEventMouseButton.new()
	press.button_index = MOUSE_BUTTON_LEFT
	press.pressed = true
	handle.gui_input.emit(press)
	var shorter := _queue()
	shorter.builds.pop_back()
	panel.show_view(shorter, 0)
	assert_eq(panel.job_button("b", "drag"), handle)
	var release := InputEventMouseButton.new()
	release.button_index = MOUSE_BUTTON_LEFT
	release.global_position = Vector2(0, _middle(panel, "b"))
	handle.gui_input.emit(release)
	await wait_process_frames(2)
	assert_eq(panel.job_lines().size(), 3, "the newer view is shown after the drop")


## A job that arrives during a drag has no row yet: the drop still asks for its move.
func test_a_job_arriving_mid_drag_does_not_break_the_drop() -> void:
	var panel := await _panel(_queue())
	watch_signals(panel)
	var handle := panel.job_button("b", "drag")
	var press := InputEventMouseButton.new()
	press.button_index = MOUSE_BUTTON_LEFT
	press.pressed = true
	handle.gui_input.emit(press)
	var longer := _queue()
	var added := GameView.BuildJob.new()
	added.id = "e"
	added.kind = "repair"
	added.space = "5,0"
	longer.builds.append(added)
	panel.show_view(longer, 0)
	panel.drop("b", 10000.0)
	assert_signal_emitted_with_parameters(panel, "move_requested", ["b", ""])
	await wait_process_frames(2)
	assert_eq(panel.job_lines().size(), 5)


## While a job is held its row is highlighted and moves to where it would land, the others making
## room and renumbering; a started job stays, and nothing is sent before the release.
func test_the_held_row_moves_live() -> void:
	var panel := await _panel(_queue())
	watch_signals(panel)
	var held := panel.job_button("d", "open")
	_mouse(panel, _handle_middle(panel, "d"), true)
	assert_eq(held.theme_type_variation, GameTheme.MAIN_BUTTON, "highlighted")
	_mouse(panel, Vector2(_handle_middle(panel, "d").x, 0), true, true)
	assert_eq(_ids(panel), ["1,0", "4,0", "2,0", "3,0"] as Array[String], "below the started one")
	assert_string_starts_with(held.text, "2. ")
	panel.update_times(1000)
	assert_eq(_ids(panel), ["1,0", "4,0", "2,0", "3,0"] as Array[String])
	await wait_process_frames(2)
	assert_lt(_middle(panel, "d"), _middle(panel, "b"), "on screen too")
	assert_gt(_middle(panel, "d"), _middle(panel, "a"))
	_mouse(panel, Vector2(_handle_middle(panel, "d").x, _middle(panel, "c") + 1), true, true)
	await wait_process_frames(2)
	assert_eq(_ids(panel), ["1,0", "2,0", "3,0", "4,0"] as Array[String], "and back")
	_mouse(panel, Vector2(_handle_middle(panel, "d").x, _middle(panel, "b") - 1), true, true)
	await wait_process_frames(2)
	assert_signal_not_emitted(panel, "move_requested")
	_mouse(panel, _handle_middle(panel, "d"), false)
	await wait_process_frames(2)
	assert_signal_emitted_with_parameters(panel, "move_requested", ["d", "b"])
	assert_eq(_ids(panel), ["1,0", "4,0", "2,0", "3,0"] as Array[String], "stays while sent")
	assert_eq(panel.job_button("d", "open").theme_type_variation, GameTheme.LIST_BUTTON)
	panel.reset_order()
	assert_eq(_ids(panel), ["1,0", "2,0", "3,0", "4,0"] as Array[String])


## A finger drags a row as the mouse does.
func test_a_finger_drags_a_row() -> void:
	var panel := await _panel(_queue())
	watch_signals(panel)
	var from := _handle_middle(panel, "b")
	_touch(from, true)
	_touch(Vector2(from.x, _middle(panel, "d") + 100), true, true)
	assert_eq(_ids(panel), ["1,0", "3,0", "4,0", "2,0"] as Array[String])
	_touch(Vector2(from.x, _middle(panel, "d") + 100), false)
	await wait_process_frames(2)
	assert_signal_emitted_with_parameters(panel, "move_requested", ["b", ""])


## A row dragged away and back to its place sends nothing.
func test_a_drag_back_to_its_place_sends_nothing() -> void:
	var panel := await _panel(_queue())
	watch_signals(panel)
	var home := _middle(panel, "c")
	panel.start_drag("c")
	panel.drag_to(10000.0)
	assert_eq(_ids(panel), ["1,0", "2,0", "4,0", "3,0"] as Array[String])
	await wait_process_frames(2)
	panel.drop("c", home - 1.0)
	assert_signal_not_emitted(panel, "move_requested")
	assert_eq(_ids(panel), ["1,0", "2,0", "3,0", "4,0"] as Array[String])


## A view in which the held job has started, arriving during a drag, sends no move on release.
func test_a_job_started_mid_drag_is_not_moved() -> void:
	var panel := await _panel(_queue())
	watch_signals(panel)
	panel.start_drag("b")
	panel.drag_to(10000.0)
	var newer := _queue()
	newer.builds[1].started = true
	panel.show_view(newer, 0)
	panel.drop("b", 10000.0)
	assert_signal_not_emitted(panel, "move_requested")
	assert_eq(_ids(panel), ["1,0", "2,0", "3,0", "4,0"] as Array[String])


## A cancelled press, or the list being hidden mid-drag, lets go without moving anything and lets
## the list follow the view again.
func test_a_cancelled_drag_lets_go() -> void:
	var panel := await _panel(_queue())
	watch_signals(panel)
	for hide: bool in [false, true]:
		var handle := panel.job_button("b", "drag")
		var press := InputEventMouseButton.new()
		press.button_index = MOUSE_BUTTON_LEFT
		press.pressed = true
		handle.gui_input.emit(press)
		panel.drag_to(10000.0)
		if hide:
			panel.visible = false
			panel.visible = true
		else:
			var cancel := InputEventMouseButton.new()
			cancel.button_index = MOUSE_BUTTON_LEFT
			cancel.canceled = true
			handle.gui_input.emit(cancel)
		await wait_process_frames(2)
		assert_eq(_ids(panel), ["1,0", "2,0", "3,0", "4,0"] as Array[String], "hide %s" % hide)
	assert_signal_not_emitted(panel, "move_requested")


## A view from before the move, arriving while it is sent, does not put the dropped row back; one in
## which either job has started or gone is shown as it is. After the send the view's order shows.
func test_a_view_during_the_send_keeps_the_row() -> void:
	var panel := await _panel(_queue())
	panel.drop("d", 0.0)
	panel.set_busy(true)
	panel.show_view(_queue(), 0)
	assert_eq(_ids(panel), ["1,0", "4,0", "2,0", "3,0"] as Array[String], "still dropped")
	for case: Array in [["d", true], ["d", false], ["b", true], ["b", false]]:
		var newer := _queue()
		for job: GameView.BuildJob in newer.builds.duplicate():
			if job.id != case[0]:
				continue
			if case[1]:
				job.started = true
			else:
				newer.builds.erase(job)
		var expected: Array[String] = []
		for job in newer.builds:
			expected.append(job.space)
		panel.show_view(newer, 0)
		assert_eq(_ids(panel), expected, str(case))
	panel.set_busy(false)
	panel.show_view(_queue(), 0)
	assert_eq(_ids(panel), ["1,0", "2,0", "3,0", "4,0"] as Array[String], "sent")


## A move the server refuses puts the queue back in the view's order.
func test_a_refused_move_puts_the_row_back() -> void:
	var api := FakeApiClient.new()
	var screen := await _open(api)
	var panel: BuildPanel = _child(screen, BuildPanel)
	panel.show_view(_queue(), 0)
	api.clear_queue()
	api.queue(ApiResult.network_failure())
	panel.drop("b", 100000.0)
	await wait_process_frames(2)
	assert_eq(_ids(panel), ["1,0", "2,0", "3,0", "4,0"] as Array[String])
