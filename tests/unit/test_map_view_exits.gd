extends GutTest
## Covers which roads MapView carries on to the edge of the map when the view names the road exits
## (#402), on views the map workbench's sheet makes.

const MapSheet := preload("res://tools/map/map_sheet.gd")
const SIZE := Vector2(360, 300)


## A hexagonal map of `radius` hexes with `roads` (pairs of spaces) and `exits` (hex, hex before
## it), as the generator writes them.
func _edge_map(radius: int, roads: Array, exits: Array) -> MapView:
	var spaces: Array[String] = []
	var terrain: Dictionary = { }
	for q in range(-radius, radius + 1):
		for r in range(maxi(-radius, -radius - q), mini(radius, radius - q) + 1):
			spaces.append("%d,%d" % [q, r])
			terrain[spaces[-1]] = "open"
	var sheet := {
		"spaces": spaces,
		"terrain": terrain,
		"capital": [],
		"market": "0,0",
		"domains": [],
		"roads": [],
		"roadExits": [],
	}
	for road: Array in roads:
		(sheet["roads"] as Array).append({ "from": road[0], "to": road[1], "condition": 100.0 })
	for exit: Array in exits:
		(sheet["roadExits"] as Array).append({ "space": exit[0], "from": exit[1] })
	var map: MapView = autofree(MapView.new())
	map.size = SIZE
	map.view = MapSheet.view_of(sheet)
	return map


## The road parts that start at `space`'s centre and end half a hex away, on its outer side.
func _stubs(map: MapView, space: String) -> int:
	var center := MapLayout.unit_center(MapLayout.hex_of(space))
	var next := MapLayout.unit_center(Vector2i(1, 0))
	var half := next.distance_to(MapLayout.unit_center(Vector2i.ZERO)) / 2.0
	var found := 0
	for index in map._road_starts.size():
		var length := map._road_starts[index].distance_to(map._road_ends[index])
		if map._road_starts[index].is_equal_approx(center) and is_equal_approx(length, half):
			found += 1
	return found


## A road built to the edge touches it even where another road goes on from its last hex, and a road
## only passing through an edge hex gets no stub (#402). Taken from the 8-player map of seed 8: the
## main road ends on "13,5" and another town's road runs on along the edge through "14,4".
func test_a_road_to_the_edge_reaches_it_where_another_road_goes_on() -> void:
	var roads := [["12,5", "13,5"], ["13,5", "14,4"], ["14,4", "15,3"]]
	var map := _edge_map(18, roads, [["13,5", "12,5"]])
	assert_eq(_stubs(map, "13,5"), 1, "carried on to the edge")
	assert_eq(_stubs(map, "14,4"), 0, "only passed through")
	# The stub looks like the road it carries on, not like the one that goes on beside it.
	map.view.edges[0].road_condition = 40.0
	map.view = map.view
	assert_false(map._road_solid[-1], "as damaged as the main road")
