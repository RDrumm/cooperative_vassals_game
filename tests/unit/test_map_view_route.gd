extends GutTest
## Covers what MapView draws for things on the move, without drawing (#233): the selected unit's
## route line, cut at the edge of vision, and travelling bearers' labels and dot size.

const SIZE := Vector2(360, 300)
const SPACES: Array[String] = ["-3,0", "-2,0", "-1,0", "0,0"]


## A map with a soldier of seat 0 moving from "-3,0" to "3,-3", with the given spaces in vision.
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


## The line stops at the border of the first hex outside the vision, and does not come back for a
## later hex that is inside it.
func test_route_is_cut_at_the_edge_of_vision() -> void:
	var map := _moving_map(["-3,0", "-2,0", "0,0"])
	map.order.choose("u1")
	var points := _route(map)
	assert_eq(points.size(), 3)
	var seen := MapLayout.center_of("-2,0", map.camera)
	var hidden := MapLayout.center_of("-1,0", map.camera)
	assert_eq(points[2], (seen + hidden) / 2.0)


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
