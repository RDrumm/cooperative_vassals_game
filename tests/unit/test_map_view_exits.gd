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
		"deposits": { },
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


## The sides of `space` on the edge of the map that a road leaves it through.
func _stubs(map: MapView, space: String) -> int:
	var hex := MapLayout.hex_of(space)
	var found := 0
	for step in RouteFinder.DIRECTIONS:
		var outside := not map.view.spaces.has(MapLayout.space_of_hex(hex + step))
		if outside and map.ground.roads.road_at(hex, step) != MapRoads.Road.NONE:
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
	var exits: Array[MapRoads.Road] = []
	for step in RouteFinder.DIRECTIONS:
		if not map.view.spaces.has(MapLayout.space_of_hex(Vector2i(13, 5) + step)):
			exits.append(map.ground.roads.road_at(Vector2i(13, 5), step))
	assert_has(exits, MapRoads.Road.WORN, "as worn as the main road")
