extends GutTest
## Covers the order row over the bottom of the map while the inbox is collapsed (#384): where it
## lies, that real taps, drags, the wheel and a pinch on it never reach the map while input beside
## it does, that the map's buttons stay on top, that the lowest hexes can be panned out from under
## it without the view jumping later, and that it moves under the lists while the inbox is open and
## hides while the keyboard is open. The screen sits in its own viewport, so events are delivered by
## the engine as a player's are.

const STORE_PATH := "user://test_order_overlay.json"
const GOLDEN := "res://tests/contract/view_seat0.json"
const SIZE := Vector2i(411, 860)

var _store: SessionStore
var _viewport: SubViewport
var _screen: GameScreen
var _map: MapView


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


## A screen of a phone's size that has the golden view, with the inbox collapsed.
## The golden view with the upkeep covered: its warning (#509) would take height these tests
## measure the map with.
func _golden() -> Dictionary:
	var body: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))
	body["upkeep"]["short"] = []
	return body


func _open(size := SIZE) -> void:
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(200, _golden()))
	var session := Session.new(api, _store)
	session.load_saved()
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	_screen = GameScreen.new()
	_screen.service = GameService.new(session)
	_screen.entry = entry
	_viewport = SubViewport.new()
	_viewport.size = size
	_viewport.add_child(_screen)
	add_child_autofree(_viewport)
	await wait_process_frames(3)
	_map = _screen.find_children("*", "MapView", true, false)[0]
	# The golden map is small enough to fit on screen; zoomed in, there is something to drag.
	_map.camera.zoom_about(_map.camera.area.get_center(), 1.6)
	watch_signals(_map)


func _bar() -> OrderBar:
	return _screen.find_children("*", "VBoxContainer", true, false).filter(
		func(node: Node) -> bool: return node is OrderBar
	)[0]


func _overlay() -> Control:
	return _screen.find_child("OrderOverlay", true, false) as Control


## Selects the own unit, so the row shows.
func _select() -> void:
	_map.space_tapped.emit("3,-3", "")
	await wait_process_frames(3)


func _button(at: Vector2, pressed: bool, button := MOUSE_BUTTON_LEFT) -> void:
	var event := InputEventMouseButton.new()
	event.button_index = button
	event.pressed = pressed
	event.position = at
	event.global_position = at
	_viewport.push_input(event, true)


func _click(at: Vector2) -> void:
	_button(at, true)
	_button(at, false)


func _drag(from: Vector2, by: Vector2) -> void:
	_button(from, true)
	var motion := InputEventMouseMotion.new()
	motion.position = from + by
	motion.global_position = from + by
	motion.relative = by
	motion.button_mask = MOUSE_BUTTON_MASK_LEFT
	_viewport.push_input(motion, true)
	_button(from + by, false)


## The empty strip at the right of the row's last line, where only the panel is.
func _blank_on_row() -> Vector2:
	var rect := _overlay().get_global_rect()
	return Vector2(rect.end.x - 20.0, rect.end.y - 30.0)


## The row lies inside the map, along its bottom edge and across its width, on a background that is
## nearly opaque.
func test_row_lies_over_the_bottom_of_the_map() -> void:
	await _open()
	assert_false(_overlay().visible, "no empty panel without a selection")
	await _select()
	assert_true(_overlay().is_visible_in_tree())
	var row := _overlay().get_global_rect()
	var map := _map.get_global_rect()
	assert_almost_eq(row.end.y, map.end.y, 0.5)
	assert_almost_eq(row.position.x, map.position.x, 0.5)
	assert_almost_eq(row.size.x, map.size.x, 0.5)
	assert_gte(row.position.y, map.position.y)
	assert_true(map.encloses(_bar().send_button().get_parent_control().get_global_rect()))
	var background := _overlay().get_theme_stylebox("panel") as StyleBoxTexture
	var picture := background.texture.get_image()
	assert_gte(picture.get_pixelv(picture.get_size() / 2).a, 0.9)


## A tap, a drag, the wheel and a touchpad pinch on the row leave the map alone, and no tap is
## reported.
func test_input_on_the_row_does_not_reach_the_map() -> void:
	await _open()
	await _select()
	var center := _map.camera.center
	var zoom := _map.camera.hex_size
	var prompt := _overlay().get_global_rect().position + Vector2(20, 16)
	for at: Vector2 in [_blank_on_row(), prompt]:
		_click(at)
		_drag(at, Vector2(-120, -40))
		_button(at, true, MOUSE_BUTTON_WHEEL_UP)
		_button(at, false, MOUSE_BUTTON_WHEEL_UP)
		var pinch := InputEventMagnifyGesture.new()
		pinch.position = at
		pinch.factor = 2.0
		_viewport.push_input(pinch, true)
		var touch := InputEventScreenTouch.new()
		touch.position = at
		touch.pressed = true
		_viewport.push_input(touch, true)
		assert_eq(_map._touches.size(), 0, "the finger is not the map's")
		touch = touch.duplicate()
		touch.pressed = false
		_viewport.push_input(touch, true)
	assert_signal_not_emitted(_map, "gui_input")
	assert_eq(_map.camera.center, center)
	assert_eq(_map.camera.hex_size, zoom)


## Just above the row a tap, a drag and the wheel still work on the map, and the row's own Cancel
## button takes a real click.
func test_input_beside_the_row_reaches_the_map() -> void:
	await _open()
	await _select()
	var above := Vector2(SIZE.x / 2.0, _overlay().get_global_rect().position.y - 20.0)
	_click(above)
	assert_signal_emit_count(_map, "gui_input", 2, "the press and the release")
	var center := _map.camera.center
	_drag(above, Vector2(-60, -20))
	assert_ne(_map.camera.center, center, "dragged")
	var zoom := _map.camera.hex_size
	_button(above, true, MOUSE_BUTTON_WHEEL_UP)
	_button(above, false, MOUSE_BUTTON_WHEEL_UP)
	assert_gt(_map.camera.hex_size, zoom)
	await wait_process_frames(2)
	_click(_bar().cancel_button().get_global_rect().get_center())
	await wait_process_frames(2)
	assert_false(_overlay().visible)


## The lowest hexes can be dragged up past the row. Hiding the row does not move the view, and
## from there it can be dragged back but not farther.
func test_lowest_hexes_pan_out_from_under_the_row() -> void:
	await _open()
	await _select()
	var camera := _map.camera
	var lower_edge := func() -> float: return camera.to_screen(camera.bounds.end).y
	var from := Vector2(SIZE.x / 2.0, _map.get_global_rect().get_center().y)
	for count in 40:
		_drag(from, Vector2(0, -200))
	var row_top := _overlay().get_global_rect().position.y - _map.global_position.y
	assert_lte(lower_edge.call(), row_top + MapView.MARGIN + 0.5)
	var center := camera.center
	_click(_bar().cancel_button().get_global_rect().get_center())
	await wait_process_frames(3)
	assert_false(_overlay().visible)
	assert_eq(camera.center, center, "no jump when the row goes away")
	var past: float = lower_edge.call()
	_drag(from, Vector2(0, -200))
	assert_almost_eq(lower_edge.call(), past, 0.5, "no farther without the row")
	for count in 40:
		_drag(from, Vector2(0, 200))
	for count in 40:
		_drag(from, Vector2(0, -200))
	assert_almost_eq(lower_edge.call(), camera.area.end.y, 0.5, "the usual limit again")


## Opening the inbox puts the row back under the lists, where it covers nothing and leaves the view
## alone; collapsing puts it over the map again.
func test_row_moves_with_the_inbox() -> void:
	await _open()
	await _select()
	_screen.set_inbox_collapsed(false)
	await wait_process_frames(3)
	assert_false(_overlay().visible)
	assert_true(_bar().is_visible_in_tree())
	assert_gte(_bar().global_position.y, _map.get_global_rect().end.y)
	assert_eq(_map.covered_bottom, 0.0)
	_screen.set_inbox_collapsed(true)
	await wait_process_frames(3)
	assert_true(_overlay().visible)
	assert_true(_overlay().is_ancestor_of(_bar()))
	assert_almost_eq(_map.covered_bottom, _overlay().size.y, 0.5)


## Opening Seats puts the row under the panel, as under the inbox; closing it puts the row back over
## the map, with no lists left open (#473).
func test_row_moves_with_the_seats_panel() -> void:
	await _open()
	await _select()
	var seats: Button = _screen.find_children("*", "Button", true, false).filter(
		func(node: Node) -> bool: return (node as Button).text.begins_with(GameScreen.SEATS_TEXT)
	)[0]
	seats.button_pressed = true
	await wait_process_frames(3)
	assert_false(_overlay().visible)
	assert_true(_bar().is_visible_in_tree())
	assert_gte(_bar().global_position.y, _map.get_global_rect().end.y)
	seats.button_pressed = false
	await wait_process_frames(3)
	assert_true(_overlay().is_ancestor_of(_bar()))
	assert_true(_overlay().visible)


## With the screen so short that the row reaches the top of the map, as with a keyboard open, the
## inbox badge and "My hold" are still on top and take their clicks.
func test_map_buttons_stay_on_top_of_the_row() -> void:
	await _open()
	await _select()
	_viewport.size = Vector2i(SIZE.x, 300)
	await wait_process_frames(3)
	var badge := _screen.find_child("InboxToggle", true, false) as Button
	var recentre := _screen.find_child("RecentreButton", true, false) as Button
	assert_true(_overlay().get_global_rect().intersects(badge.get_global_rect()), "short enough")
	watch_signals(recentre)
	watch_signals(badge)
	_click(recentre.get_global_rect().get_center())
	assert_signal_emitted(recentre, "pressed")
	_click(badge.get_global_rect().get_center())
	assert_signal_emitted(badge, "pressed")


## While the on-screen keyboard is open the row is hidden; it comes back with the same unit and
## destination, and the view, dragged out from under it, stays put as the map shrinks and grows.
func test_row_hides_while_the_keyboard_is_open() -> void:
	await _open()
	var keyboard := { "px": 0 }
	_screen.read_keyboard_height = func() -> int: return keyboard["px"]
	await _select()
	_map.space_tapped.emit("2,-2", "")
	await wait_process_frames(3)
	var from := _map.get_global_rect().get_center()
	for count in 40:
		_drag(from, Vector2(0, -200))
	var prompt := _bar().prompt_text()
	var center := _map.camera.center
	keyboard["px"] = 300
	await wait_process_frames(2)
	assert_false(_overlay().visible)
	_viewport.size = Vector2i(SIZE.x, SIZE.y - 300)
	await wait_process_frames(3)
	assert_eq(_map.camera.center, center, "keyboard open")
	# The keyboard closes in steps: the map grows while it is still reported open.
	_viewport.size = SIZE
	await wait_process_frames(3)
	assert_false(_overlay().visible)
	keyboard["px"] = 0
	await wait_process_frames(3)
	assert_eq(_map.camera.center, center, "keyboard closed")
	assert_true(_overlay().is_visible_in_tree())
	assert_eq(_bar().prompt_text(), prompt)
	assert_eq(_map.order.destination, "2,-2")
	assert_true(_bar().send_button().visible)


## A selection that ends while the keyboard is open does not bring the row back.
func test_row_stays_hidden_if_the_selection_ended() -> void:
	await _open()
	var keyboard := { "px": 0 }
	_screen.read_keyboard_height = func() -> int: return keyboard["px"]
	await _select()
	keyboard["px"] = 300
	await wait_process_frames(2)
	_bar().cancel_button().pressed.emit()
	keyboard["px"] = 0
	await wait_process_frames(3)
	assert_false(_overlay().visible)
	assert_eq(_map.covered_bottom, 0.0)


## With the inbox open the keyboard leaves the row under the lists as it was.
func test_keyboard_leaves_the_row_under_an_open_inbox() -> void:
	await _open()
	_screen.set_inbox_collapsed(false)
	await _select()
	_screen.read_keyboard_height = func() -> int: return 300
	await wait_process_frames(2)
	assert_true(_bar().is_visible_in_tree())


## On a small phone the keyboard leaves the map shorter than the hidden row. A view dragged out from
## under the row does not move when the keyboard opens and closes, and dragging while it is open
## cannot take the map out of sight.
func test_map_stays_in_sight_on_a_small_phone_with_the_keyboard_open() -> void:
	var small := Vector2i(360, 640)
	await _open(small)
	var keyboard := { "px": 0 }
	_screen.read_keyboard_height = func() -> int: return keyboard["px"]
	await _select()
	var row_height := _overlay().size.y
	var camera := _map.camera
	var from := _map.get_global_rect().get_center()
	for count in 40:
		_drag(from, Vector2(0, -200))
	var center := camera.center
	keyboard["px"] = 300
	_viewport.size = Vector2i(small.x, small.y - 300)
	await wait_process_frames(3)
	assert_lt(_map.size.y, row_height, "shorter than the row")
	assert_eq(camera.center, center, "keyboard open")
	keyboard["px"] = 0
	_viewport.size = small
	await wait_process_frames(3)
	assert_eq(camera.center, center, "keyboard closed")
	keyboard["px"] = 300
	_viewport.size = Vector2i(small.x, small.y - 300)
	await wait_process_frames(3)
	from = _map.get_global_rect().get_center()
	for count in 40:
		_drag(from, Vector2(0, -200))
	var lower_edge := camera.to_screen(camera.bounds.end).y
	assert_gte(lower_edge, camera.area.get_center().y - 0.5, "the map is still in sight")
