extends GutTest
## Covers how MapView draws under fog: the parts of roads and the place markers that lie outside the
## vision are dimmed, and a road across the edge of the vision is split at the hex border.

const SIZE := Vector2(360, 300)
const SPACES: Array[String] = ["-3,0", "-2,0", "-1,0", "0,0", "1,-1", "2,-2", "3,-3", "0,1", "0,2"]


func _view(seat: int) -> GameView:
	var view := GameView.new()
	view.seat = seat
	view.spaces.assign(SPACES)
	view.holds = { 0: "-3,0", 1: "3,-3", 2: "0,2" }
	return view


## Fog dims roads and place markers as it dims the ground: the part of a road inside a hex outside
## the vision is dimmed and the part inside a seen hex is not, a place is dimmed when its own space
## is outside the vision, and `shade` darkens a colour.
func test_fog_dims_roads_and_places() -> void:
	var view := _view(0)
	view.market = "0,0"
	view.vision.assign(["-3,0", "-2,0"])
	var seen_road := GameView.Edge.new()
	seen_road.from_space = "-3,0"
	seen_road.to_space = "-2,0"
	seen_road.road_condition = 100.0
	var half_road := GameView.Edge.new()
	half_road.from_space = "-2,0"
	half_road.to_space = "-1,0"
	half_road.road_condition = 100.0
	var fogged_road := GameView.Edge.new()
	fogged_road.from_space = "0,0"
	fogged_road.to_space = "1,-1"
	fogged_road.road_condition = 100.0
	view.edges.assign([seen_road, half_road, fogged_road])
	var map: MapView = autofree(MapView.new())
	map.size = SIZE
	map.view = view
	# The second road leaves the vision, so it is two parts, split where it crosses into "-1,0".
	# The stretches out to the map edge come after these (`test_map_view.gd` covers them).
	assert_eq(map._road_fogged.slice(0, 4), [false, false, true, true] as Array[bool])
	# Holds of seats 0, 1 and 2 are "-3,0" (seen), "3,-3" and "0,2" (fogged); the market is fogged.
	assert_eq(map._place_kinds, PackedInt32Array([0, 1, 1, 1]))
	assert_eq(map._place_fogged, [true, false, true, true] as Array[bool])
	var plain := MapView.ROAD_COLOR
	assert_eq(MapView.shade(plain, false), plain)
	assert_lt(MapView.shade(plain, true).get_luminance(), plain.get_luminance())
	var gold := MapPlaceArt.MARKET_COLOR
	assert_lt(MapView.shade(gold, true).get_luminance(), gold.get_luminance())
	view.vision.assign(["0,0", "1,-1"])
	map.view = view
	var after: Array[bool] = [true, true, false]
	assert_eq(map._road_fogged.slice(0, 3), after, "follows the vision of the next view")


## A road from a seen hex into a fogged one is bright only up to the hex border: no part of it
## inside the fogged hex is bright, whichever end is listed first, and damage stays on both parts.
func test_a_road_across_the_edge_of_vision_is_split_at_the_border() -> void:
	var seen_centre := MapLayout.unit_center(Vector2i(-2, 0))
	var fogged_centre := MapLayout.unit_center(Vector2i(-1, 0))
	var border := (seen_centre + fogged_centre) / 2.0
	for reversed: bool in [false, true]:
		var view := _view(0)
		view.vision.assign(["-2,0"])
		# Holds at both ends, so that the road is not carried on to the map edge.
		view.holds = { 0: "-2,0", 1: "-1,0" }
		var road := GameView.Edge.new()
		road.from_space = "-1,0" if reversed else "-2,0"
		road.to_space = "-2,0" if reversed else "-1,0"
		road.road_condition = 40.0
		view.edges.assign([road])
		var map: MapView = autofree(MapView.new())
		map.size = SIZE
		map.view = view
		var label := "reversed %s" % reversed
		assert_eq(map._road_starts.size(), 2, label)
		if map._road_starts.size() != 2:
			return
		for part in 2:
			var start := map._road_starts[part]
			var end := map._road_ends[part]
			var middle := (start + end) / 2.0
			var in_fog := middle.distance_to(fogged_centre) < middle.distance_to(seen_centre)
			assert_eq(map._road_fogged[part], in_fog, "%s part %d" % [label, part])
			assert_true(start.is_equal_approx(border) or end.is_equal_approx(border), label)
			assert_false(map._road_solid[part], label)
