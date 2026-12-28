extends GutTest
## Covers what MapView draws for things on the move (#233): the selected unit's route line to its
## destination, that the line and own travelling bearers are really drawn, and travelling bearers'
## labels and dot size.

const SIZE := Vector2(360, 300)
const SPACES: Array[String] = ["-3,0", "-2,0", "-1,0", "0,0"]


## A MapView that notes what its drawing asks for, and still draws it.
class RecordingMap:
	extends MapView

	var line_points: Array[PackedVector2Array] = []
	var bearer_seats: Array[int] = []

	func _paint_line(points: PackedVector2Array, color: Color, width: float) -> void:
		line_points.append(points)
		super(points, color, width)

	func _draw_bearer(
			travel: GameView.Travel,
			server_ms: int,
			on: MapCamera,
			radius: float,
			seat: int,
	) -> void:
		bearer_seats.append(seat)
		super(travel, server_ms, on, radius, seat)


## A map with a soldier of seat 0 moving from "-3,0" to "0,0", with the given spaces in vision.
func _moving_map(vision: Array[String]) -> MapView:
	var view := GameView.new()
	view.spaces.assign(SPACES)
	view.vision = vision
	var unit := GameView.Unit.new()
	unit.id = "u1"
	unit.kind = "soldier"
	unit.space = "-3,0"
	unit.travel = GameView.Travel.new()
	unit.travel.from_space = "-3,0"
	unit.travel.to_space = "-2,0"
	unit.travel.destination = "0,0"
	view.own_units.append(unit)
	var map: MapView = autofree(MapView.new())
	map.size = SIZE
	map.view = view
	map.order = OrderDraft.new()
	return map


func _route(map: MapView) -> PackedVector2Array:
	return map.selected_route_points(map.camera, map.camera.hex_size)


## The selected moving unit's line goes through every hex it will cross, from its disc to the
## destination.
func test_selected_unit_shows_its_route() -> void:
	var map := _moving_map(["-3,0", "-2,0", "-1,0", "0,0"])
	map.order.choose("u1")
	var points := _route(map)
	assert_eq(points.size(), 4)
	for index: int in [1, 2, 3]:
		var space: String = ["-2,0", "-1,0", "0,0"][index - 1]
		assert_eq(points[index], MapLayout.center_of(space, map.camera), space)
	assert_lt(points[0].distance_to(MapLayout.center_of("-3,0", map.camera)), map.camera.hex_size)


## The line goes on through hexes outside the vision to the destination (designer, 2026-12-19: a
## unit sees so little that a cut line said nothing).
func test_route_continues_outside_the_vision() -> void:
	var map := _moving_map(["-3,0"])
	map.order.choose("u1")
	var points := _route(map)
	assert_eq(points.size(), 4)
	assert_eq(points[3], MapLayout.center_of("0,0", map.camera))


## The route kept between frames is worked out again for a refreshed view and for another selected
## unit, so an old route never stays on the map.
func test_route_follows_a_new_view_and_a_new_selection() -> void:
	var map := _moving_map([])
	map.order.choose("u1")
	assert_eq(_route(map)[-1], MapLayout.center_of("0,0", map.camera))
	var next := _moving_map([]).view
	next.own_units[0].travel.destination = "-1,0"
	var second := GameView.Unit.new()
	second.id = "u2"
	second.kind = "scout"
	second.space = "0,0"
	second.travel = GameView.Travel.new()
	second.travel.from_space = "0,0"
	second.travel.to_space = "-1,0"
	second.travel.destination = "-2,0"
	next.own_units.append(second)
	map.view = next
	assert_eq(_route(map)[-1], MapLayout.center_of("-1,0", map.camera), "the new destination")
	map.order.choose("u2")
	assert_eq(_route(map)[-1], MapLayout.center_of("-2,0", map.camera), "the other unit")


## A drawn frame paints the selected unit's route line and the player's own travelling bearer.
func test_route_line_and_own_bearer_are_drawn() -> void:
	var source := _moving_map(["-3,0"])
	var bearer := GameView.OwnBearer.new()
	bearer.travel = GameView.Travel.new()
	bearer.travel.from_space = "-2,0"
	bearer.travel.to_space = "-1,0"
	bearer.travel.destination = "0,0"
	source.view.own_bearers.append(bearer)
	var map := RecordingMap.new()
	map.size = SIZE
	map.clock = ServerClock.new()
	map.view = source.view
	map.order = OrderDraft.new()
	map.order.choose("u1")
	add_child_autofree(map)
	await wait_process_frames(2)
	assert_has(map.line_points, _route(map))
	assert_has(map.bearer_seats, map.view.seat, "in the own player's colour")


## No line without a selection, and none for a selected unit that stands still.
func test_unselected_units_show_no_route() -> void:
	var map := _moving_map(["-3,0", "-2,0"])
	assert_eq(_route(map).size(), 0)
	map.order.choose("u1")
	assert_gt(_route(map).size(), 0)
	map.order.cancel()
	assert_eq(_route(map).size(), 0)
	var refreshed := _moving_map(["-3,0"])
	refreshed.view.own_units[0].travel = null
	refreshed.order.choose("u1")
	assert_eq(_route(refreshed).size(), 0)


## A travelling bearer, one's own included, is labelled with where it is going.
func test_bearer_label_names_the_destination() -> void:
	var travel := GameView.Travel.new()
	travel.destination = "3,-3"
	assert_eq(MapView.bearer_label(travel), "to 3,-3")


## A travelling bearer's dot is bigger than the old tenth of a hex and never shrinks too small to
## see on a phone.
func test_bearer_dot_is_large_enough() -> void:
	assert_gt(MapView.bearer_radius(40.0), 4.0 * 1.5)
	assert_eq(MapView.bearer_radius(3.0), MapView.BEARER_MIN_RADIUS)
