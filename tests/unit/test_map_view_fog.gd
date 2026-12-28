extends GutTest
## Covers what MapView dims under fog: every hex outside the vision with what is on it, so that a
## road across the edge of the vision is bright only up to the hex border, and the places there.

const SIZE := Vector2(360, 300)
const SPACES: Array[String] = ["-3,0", "-2,0", "-1,0", "0,0", "1,-1", "2,-2", "3,-3", "0,1", "0,2"]


func _view(seat: int) -> GameView:
	var view := GameView.new()
	view.seat = seat
	view.spaces.assign(SPACES)
	view.holds = { 0: "-3,0", 1: "3,-3", 2: "0,2" }
	return view


## Fog darkens exactly the hexes outside the vision, and a place is dimmed when its own space is
## outside it; both follow the vision of the next view.
func test_fog_dims_hexes_and_places() -> void:
	var view := _view(0)
	view.market = "0,0"
	view.vision.assign(["-3,0", "-2,0"])
	var map: MapView = autofree(MapView.new())
	map.size = SIZE
	map.view = view
	for space in SPACES:
		assert_eq(map.ground.is_fogged(space), not view.vision.has(space), space)
	# Holds of seats 0, 1 and 2 are "-3,0" (seen), "3,-3" and "0,2" (fogged); the market is fogged.
	assert_same(map._place_pictures[0], MapSprites.market())
	assert_eq(map._place_pictures.size(), 4)
	assert_eq(map._place_fogged, [true, false, true, true] as Array[bool])
	view.vision.assign(["0,0", "1,-1"])
	map.view = view
	for space in SPACES:
		assert_eq(map.ground.is_fogged(space), not view.vision.has(space), "next view: %s" % space)
	assert_false(map._place_fogged[0], "the market is seen now")


## A road from a seen hex into a fogged one is a half in each, whichever end is listed first, so the
## fog over the one hex covers its half alone; wear is on both.
func test_a_road_across_the_edge_of_vision_is_split_at_the_border() -> void:
	for reversed: bool in [false, true]:
		var view := _view(0)
		view.vision.assign(["-2,0"])
		var road := GameView.Edge.new()
		road.from_space = "-1,0" if reversed else "-2,0"
		road.to_space = "-2,0" if reversed else "-1,0"
		road.road_condition = 40.0
		view.edges.assign([road])
		var map: MapView = autofree(MapView.new())
		map.size = SIZE
		map.view = view
		var label := "reversed %s" % reversed
		assert_false(map.ground.is_fogged("-2,0"), label)
		assert_true(map.ground.is_fogged("-1,0"), label)
		var roads := map.ground.roads
		assert_eq(roads.road_at(Vector2i(-2, 0), Vector2i.RIGHT), MapRoads.Road.WORN, label)
		assert_eq(roads.road_at(Vector2i(-1, 0), Vector2i.LEFT), MapRoads.Road.WORN, label)
		var seen_half := roads.ways_out(Vector2i(-2, 0))
		assert_eq(seen_half.size(), 1, label)
		var border := MapLayout.unit_center(Vector2i.RIGHT) / 2.0
		assert_almost_eq(seen_half[0], border, Vector2(0.001, 0.001), label)


## Every deposit is on the map also outside the vision, dimmed there, as terrain is (#395); one on a
## space the view has no hex for is left out.
func test_deposits_are_drawn_also_in_the_fog() -> void:
	var view := _view(0)
	view.deposits = { "-2,0": "stone", "1,-1": "gold", "9,9": "ore" }
	view.vision.assign(["-2,0"])
	var map: MapView = autofree(MapView.new())
	map.size = SIZE
	map.view = view
	var drawn: Array[MapSprites.Picture] = [MapSprites.deposit("stone"), MapSprites.deposit("gold")]
	assert_eq(map._deposit_pictures, drawn)
	assert_eq(map._deposit_fogged, [false, true] as Array[bool])
