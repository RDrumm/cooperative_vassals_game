extends GutTest
## Covers the dashed route preview of an order not yet sent (#363): which hexes it goes along, when
## it appears, changes and goes away, that it is drawn beside a moving unit's solid line, and that
## the route is not worked out again every frame.

const SIZE := Vector2(360, 300)
const SPACES: Array[String] = ["-4,0", "-3,0", "-2,0", "-1,0", "0,0"]


## A MapView that notes the lines its drawing asks for, and still draws them.
class RecordingMap:
	extends MapView

	var solid_lines: Array[PackedVector2Array] = []
	var dashed_lines: Array[PackedVector2Array] = []
	## The colour of each line painted, outlines left out.
	var colors: Array[Color] = []

	func _paint_line(points: PackedVector2Array, color: Color, width: float) -> void:
		solid_lines.append(points)
		if color != GamePalette.LINE:
			colors.append(color)
		super(points, color, width)

	func _paint_dashed_line(
			points: PackedVector2Array,
			color: Color,
			width: float,
			dash: float,
	) -> void:
		dashed_lines.append(points)
		if color != GamePalette.LINE:
			colors.append(color)
		super(points, color, width, dash)


## A view with a soldier of seat 0 standing in "-3,0", with nothing in vision but its own hex.
func _view() -> GameView:
	var view := GameView.new()
	view.spaces.assign(SPACES)
	view.vision = ["-3,0"]
	var unit := GameView.Unit.new()
	unit.id = "u1"
	unit.kind = "soldier"
	unit.space = "-3,0"
	view.own_units.append(unit)
	return view


## The view of `_view` with the soldier moving from "-3,0" to "0,0".
func _moving_view() -> GameView:
	var view := _view()
	var unit := view.own_units[0]
	unit.travel = GameView.Travel.new()
	unit.travel.from_space = "-3,0"
	unit.travel.to_space = "-2,0"
	unit.travel.destination = "0,0"
	return view


## The view of `_view` with two more hexes beside the row, a way around "-1,0".
func _view_with_second_row() -> GameView:
	var view := _view()
	view.spaces.append_array(["-1,-1", "0,-1"])
	return view


## A map of `view` with the soldier selected and no destination yet.
func _map(view: GameView) -> MapView:
	var map: MapView = autofree(MapView.new())
	map.size = SIZE
	map.view = view
	map.order = OrderDraft.new()
	map.order.choose("u1")
	return map


func _preview(map: MapView) -> PackedVector2Array:
	return map.preview_route_points(map.camera, map.camera.hex_size)


## Asserts that the preview goes from the unit's disc in `start` through the centres of `spaces`.
func _assert_preview(map: MapView, spaces: Array[String], start: String = "-3,0") -> void:
	var points := _preview(map)
	assert_eq(points.size(), spaces.size() + 1)
	if points.size() != spaces.size() + 1:
		return
	var from_disc := points[0].distance_to(MapLayout.center_of(start, map.camera))
	assert_lt(from_disc, map.camera.hex_size)
	for index in spaces.size():
		assert_eq(points[index + 1], MapLayout.center_of(spaces[index], map.camera), spaces[index])


## With a unit and a destination chosen, the preview goes along every hex to the destination, also
## outside the vision; with no destination there is none.
func test_chosen_destination_shows_the_route() -> void:
	var map := _map(_view())
	assert_eq(_preview(map).size(), 0)
	map.order.tap(map.view, "0,0")
	_assert_preview(map, ["-2,0", "-1,0", "0,0"])


## Another destination changes the preview at once.
func test_another_destination_changes_the_preview() -> void:
	var map := _map(_view())
	map.order.tap(map.view, "0,0")
	_assert_preview(map, ["-2,0", "-1,0", "0,0"])
	map.order.tap(map.view, "-4,0")
	_assert_preview(map, ["-4,0"])


## A new view from the server plans the preview again: from the unit's new hex, around terrain that
## now blocks the way, and with no line when the destination is cut off.
func test_a_new_view_changes_the_preview() -> void:
	var map := _map(_view_with_second_row())
	map.order.tap(map.view, "0,0")
	_assert_preview(map, ["-2,0", "-1,0", "0,0"])
	var moved := _view_with_second_row()
	moved.own_units[0].space = "-2,0"
	map.view = moved
	_assert_preview(map, ["-1,0", "0,0"], "-2,0")
	var blocked := _view_with_second_row()
	blocked.terrain["-1,0"] = "lake"
	map.view = blocked
	_assert_preview(map, ["-2,0", "-1,-1", "0,-1", "0,0"])
	var cut_off := _view_with_second_row()
	cut_off.terrain["-1,0"] = "lake"
	cut_off.terrain["-1,-1"] = "lake"
	map.view = cut_off
	assert_eq(_preview(map).size(), 0)


## The preview goes away when the order is cancelled, sent or moved to another unit, and stays while
## the send is still under way.
func test_preview_goes_with_the_order() -> void:
	var map := _map(_view())
	map.order.tap(map.view, "0,0")
	map.order.sending = true
	assert_gt(_preview(map).size(), 0, "not yet sent")
	map.order.clear()
	assert_eq(_preview(map).size(), 0, "sent")
	map.order.choose("u1")
	map.order.tap(map.view, "0,0")
	map.order.cancel()
	assert_eq(_preview(map).size(), 0, "cancelled")
	map.order.choose("u1")
	map.order.tap(map.view, "0,0")
	map.order.choose("other")
	assert_eq(_preview(map).size(), 0, "no longer selected")


## A moving unit's preview is planned from the hex it is leaving, as the server plans a new
## order, so a destination behind it does not go forward first.
func test_moving_unit_is_planned_from_the_hex_it_is_leaving() -> void:
	var map := _map(_moving_view())
	map.order.tap(map.view, "-4,0")
	_assert_preview(map, ["-4,0"])


## No line for the unit's own hex, moving or not, or for a destination there is no way to.
func test_no_line_without_a_hop() -> void:
	var standing := _map(_view())
	standing.order.tap(standing.view, "-3,0")
	assert_eq(_preview(standing).size(), 0)
	var moving := _map(_moving_view())
	moving.order.tap(moving.view, "-3,0")
	assert_eq(_preview(moving).size(), 0)
	var view := _view()
	view.terrain["0,0"] = "mountains"
	var unreachable := _map(view)
	unreachable.order.tap(view, "0,0")
	assert_eq(_preview(unreachable).size(), 0)


## The route is kept between frames: it is worked out again only for another view, unit or
## destination. Changing the same view in place (which the game never does) shows that.
func test_route_is_not_worked_out_every_frame() -> void:
	var map := _map(_view())
	map.order.tap(map.view, "0,0")
	var first := _preview(map)
	map.view.terrain["-1,0"] = "lake"
	assert_eq(_preview(map), first)
	map.order.tap(map.view, "-4,0")
	assert_eq(_preview(map).size(), 2)
	map.order.tap(map.view, "0,0")
	assert_eq(_preview(map).size(), 0)


## A drawn frame paints a moving unit's solid line and, beside it, the dashed preview of the new
## destination; without one only the solid line.
func test_both_lines_are_drawn_for_a_moving_unit() -> void:
	var map := RecordingMap.new()
	map.size = SIZE
	map.clock = ServerClock.new()
	map.view = _moving_view()
	map.order = OrderDraft.new()
	map.order.choose("u1")
	add_child_autofree(map)
	await wait_process_frames(2)
	assert_gt(map.solid_lines.size(), 0)
	assert_eq(map.dashed_lines.size(), 0)
	map.order.tap(map.view, "-4,0")
	map.solid_lines.clear()
	await wait_process_frames(2)
	assert_has(map.solid_lines, map.selected_route_points(map.camera, map.camera.hex_size))
	assert_has(map.dashed_lines, _preview(map))


## The moving unit's line is painted in the player's colour and the dashed preview white, so the
## preview shows also where it lies over the line (#586).
func test_the_preview_stands_out_from_the_moving_line() -> void:
	var map := RecordingMap.new()
	map.size = SIZE
	add_child_autofree(map)
	var view := _moving_view()
	view.seat = 3
	view.own_units[0].seat = 3
	map.view = view
	map.clock = ServerClock.new()
	map.order = OrderDraft.new()
	map.order.choose("u1")
	map.order.tap(view, "-1,0")
	await wait_process_frames(2)
	map.colors.clear()
	map.queue_redraw()
	await wait_process_frames(1)
	var own := GamePalette.player_color(3)
	assert_eq(map.colors.slice(0, 2), [own, GamePalette.DESTINATION] as Array[Color])
