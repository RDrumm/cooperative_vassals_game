extends GutTest
## Covers picking a unit by clicking its picture on the map (#353, #391): a mouse click on an own
## unit's picture names that unit, while a touch, a miss, a "+N", another faction's unit, a progress
## marker and choosing a destination all act on the hex as before.

const SIZE := Vector2(360, 300)
const SPACES: Array[String] = ["-1,0", "0,0", "1,0"]


func _unit(id: String, space: String, seat: int = 0) -> GameView.Unit:
	var unit := GameView.Unit.new()
	unit.id = id
	unit.kind = "soldier"
	unit.space = space
	unit.seat = seat
	return unit


## A view of seat 0 with `count` own units "u1".."uN" in "0,0".
func _view(count: int) -> GameView:
	var view := GameView.new()
	view.spaces.assign(SPACES)
	view.vision.assign(SPACES)
	for index in count:
		view.own_units.append(_unit("u%d" % (index + 1), "0,0"))
	return view


func _map(view: GameView) -> MapView:
	var map: MapView = autofree(MapView.new())
	map.size = SIZE
	map.view = view
	watch_signals(map)
	return map


func _disc(map: MapView, index: int) -> Vector2:
	return MapView.disc_center(MapMarkers.for_view(map.view)[index], map.camera)


func _button(at: Vector2, pressed: bool, device: int) -> InputEventMouseButton:
	var event := InputEventMouseButton.new()
	event.button_index = MOUSE_BUTTON_LEFT
	event.pressed = pressed
	event.position = at
	event.device = device
	return event


## A press and release at `at`; returns what `space_tapped` carried.
func _click(map: MapView, at: Vector2, device: int = 0) -> Array:
	map._gui_input(_button(at, true, device))
	map._gui_input(_button(at, false, device))
	return get_signal_parameters(map, "space_tapped")


## With one row of discs and with two, at the opening zoom and zoomed far in and out, a click on
## each own disc, its middle or near its rim, names that unit.
func test_click_on_a_disc_names_that_unit() -> void:
	for count: int in [3, 5]:
		var map := _map(_view(count))
		for zoom: float in [1.0, 2.0, 0.01]:
			map.camera.zoom_about(map.camera.area.get_center(), zoom)
			var rim := Vector2(map.camera.hex_size * MapView.DISC_RADIUS * 0.9, 0)
			for index in count:
				var expected := ["0,0", "u%d" % (index + 1)]
				var where := "%d discs, zoom %s, disc %d" % [count, zoom, index]
				assert_eq(_click(map, _disc(map, index)), expected, where)
				assert_eq(_click(map, _disc(map, index) + rim), expected, where + " rim")


## A touch arrives as an emulated mouse event, which names no unit even on a disc, and a mouse
## click on the same disc afterwards names it again.
func test_touch_names_no_unit() -> void:
	var map := _map(_view(3))
	var params := _click(map, _disc(map, 2), InputEvent.DEVICE_ID_EMULATION)
	assert_eq(params, ["0,0", ""])
	assert_eq(_click(map, _disc(map, 2)), ["0,0", "u3"], "a mouse click after the touch")


## The engine marks the mouse event it makes from a touch with the device the map looks for, so a
## real touch on a disc names no unit.
func test_engine_touch_emulation_names_no_unit() -> void:
	assert_true(Input.is_emulating_mouse_from_touch(), "the default this guards against")
	var map := MapView.new()
	add_child_autofree(map)
	map.size = SIZE
	map.view = _view(3)
	await wait_process_frames(1)
	watch_signals(map)
	var at := map.get_global_transform_with_canvas() * _disc(map, 2)
	for pressed: bool in [true, false]:
		var touch := InputEventScreenTouch.new()
		touch.position = get_tree().root.get_final_transform() * at
		touch.pressed = pressed
		Input.parse_input_event(touch)
		Input.flush_buffered_events()
	await wait_process_frames(1)
	assert_signal_emit_count(map, "space_tapped", 1)
	assert_eq(get_signal_parameters(map, "space_tapped"), ["0,0", ""])


## A click on any part of a unit's picture names that unit, also in a crowded hex; where pictures
## overlap it is the one whose middle is nearest.
func test_click_anywhere_on_a_picture_names_that_unit() -> void:
	for count: int in [1, 2, 5]:
		var map := _map(_view(count))
		map.camera.hex_size = 60.0
		var pixel := MapGround.art_pixel(60.0)
		var picture := MapSprites.unit("soldier", 0)
		var clicked := 0
		for index in count:
			for y in range(-9, 9):
				for x in range(-9, 9):
					var offset := Vector2(x + 0.5, y + 0.5) * pixel
					var at := _disc(map, index) + offset
					var own := range(count).all(
						func(other: int) -> bool:
							return other == index or at.distance_to(_disc(map, other)) > offset.length()
					)
					var in_hex := MapLayout.space_at(at, map.camera) == "0,0"
					if own and in_hex and picture.covers(offset, pixel):
						clicked += 1
						if map.own_unit_at(at) != "u%d" % (index + 1):
							fail_test("%d units, unit %d, pixel %d,%d" % [count, index, x, y])
		assert_gt(clicked, 100 * count, "most of every picture was clicked")


## A click in the hex that misses every picture, far from them or on the empty corner of one, names
## no unit.
func test_miss_names_no_unit() -> void:
	var map := _map(_view(2))
	var at := MapLayout.center_of("0,0", map.camera) + Vector2(0, 0.6 * map.camera.hex_size)
	assert_eq(_click(map, at), ["0,0", ""])
	var corner := Vector2(-8.5, -8.5) * MapGround.art_pixel(map.camera.hex_size)
	assert_eq(_click(map, _disc(map, 0) + corner)[1], "", "beside the helmet")


## The "+N" disc names no unit, and the units it stands for have no disc to click.
func test_more_disc_names_no_unit() -> void:
	var map := _map(_view(MapMarkers.MAX_DISCS + 2))
	assert_eq(MapMarkers.for_view(map.view).size(), MapMarkers.MAX_DISCS)
	assert_eq(_click(map, _disc(map, MapMarkers.MAX_DISCS - 1)), ["0,0", ""])


## An ally's and an enemy's disc name no unit.
func test_other_factions_name_no_unit() -> void:
	var view := _view(1)
	view.ally_units.append(_unit("a1", "0,0", 1))
	var enemy := GameView.Enemy.new()
	enemy.space = "0,0"
	view.enemies.append(enemy)
	var map := _map(view)
	for index: int in [1, 2]:
		assert_eq(_click(map, _disc(map, index)), ["0,0", ""], "disc %d" % index)


## A moving unit is picked by its disc in the space it is in; its progress marker along the edge is
## not a target.
func test_moving_unit_is_picked_by_its_disc_only() -> void:
	var view := _view(1)
	view.own_units[0].travel = GameView.Travel.new()
	view.own_units[0].travel.from_space = "0,0"
	view.own_units[0].travel.to_space = "1,0"
	view.own_units[0].travel.destination = "1,0"
	var map := _map(view)
	assert_eq(_click(map, _disc(map, 0)), ["0,0", "u1"])
	var marker := MapMarkers.for_view(view)[0]
	var along := MapLayout.center_of("1,0", map.camera) + marker.offset * map.camera.hex_size
	assert_eq(_click(map, along), ["1,0", ""])


## With nothing selected the clicked unit is selected; without one, or with one that is not in the
## tapped hex, the first own unit there is.
func test_draft_selects_the_clicked_unit() -> void:
	var view := _view(3)
	view.own_units.append(_unit("far", "1,0"))
	for case: Array in [["u3", "u3"], ["", "u1"], ["far", "u1"]]:
		var draft := OrderDraft.new()
		draft.tap(view, "0,0", case[0])
		assert_eq(draft.unit_id, case[1], "clicked '%s'" % case[0])


## While choosing a destination a click on another unit's disc picks the hex and keeps the
## selection, so one unit can be sent to join another.
func test_draft_takes_the_hex_as_destination() -> void:
	var view := _view(2)
	view.own_units.append(_unit("far", "1,0"))
	var draft := OrderDraft.new()
	draft.choose("far")
	draft.tap(view, "0,0", "u2")
	assert_eq(draft.unit_id, "far")
	assert_eq(draft.destination, "0,0")
