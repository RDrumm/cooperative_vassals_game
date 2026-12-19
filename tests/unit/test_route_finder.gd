extends GutTest
## Covers RouteFinder, the client's copy of the server's pathfinding (#233): the travel-time numbers
## and the path cases the server writes to tests/contract/ (server/test/contract.test.ts), so CI
## fails when the two disagree, and the route of a moving unit.

const DIR := "res://tests/contract/"


func _golden(file_name: String) -> Dictionary:
	var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(DIR + file_name))
	if parsed is Dictionary:
		return parsed
	fail_test("%s is missing or not a JSON object" % file_name)
	return { }


## A view holding one of the golden maps.
func _view(map: Dictionary) -> GameView:
	var view := GameView.new()
	view.spaces.assign(map["spaces"] as Array)
	view.terrain.assign(map["terrain"] as Dictionary)
	for raw: Dictionary in map["roads"]:
		var edge := GameView.Edge.new()
		edge.from_space = raw["from"]
		edge.to_space = raw["to"]
		edge.road_condition = raw["condition"]
		view.edges.append(edge)
	return view


func _moving_unit(from: String, to: String, destination: String) -> GameView.Unit:
	var unit := GameView.Unit.new()
	unit.space = from
	unit.travel = GameView.Travel.new()
	unit.travel.from_space = from
	unit.travel.to_space = to
	unit.travel.destination = destination
	return unit


## The copied seconds per hop and the rough-terrain and road percentages are the server's defaults.
func test_travel_numbers_match_server() -> void:
	var numbers := _golden("travel_numbers.json")
	assert_eq(RouteFinder.UNIT_SECONDS_PER_HOP, int(numbers["seconds_per_hop"] as float))
	assert_eq(
		RouteFinder.ROUGH_TERRAIN_TIME_PERCENT,
		int(numbers["rough_terrain_time_percent"] as float),
	)
	assert_eq(RouteFinder.ROAD_TIME_PERCENT, int(numbers["road_time_percent"] as float))


## The hop-time formula gives the server's milliseconds for open and rough ground, with no road and
## with roads in every state of repair.
func test_hop_times_match_server() -> void:
	var hop_times: Array = _golden("path_cases.json").get("hopTimes", [])
	assert_gt(hop_times.size(), 0)
	for entry: Dictionary in hop_times:
		var condition: float = -1.0 if entry["condition"] == null else entry["condition"]
		var rough: bool = entry["rough"]
		assert_eq(
			RouteFinder.hop_time_ms(rough, condition),
			int(entry["ms"] as float),
			"rough %s, road %s" % [rough, condition],
		)


## Every shared case gives the server's path: ties settled by the order of the spaces, impassable
## ground crossed only by road, and no path for an unreachable destination.
func test_paths_match_server() -> void:
	var golden := _golden("path_cases.json")
	var cases: Array = golden.get("cases", [])
	assert_gt(cases.size(), 0)
	for entry: Dictionary in cases:
		var map: Dictionary = golden["maps"][entry["map"]]
		var path := RouteFinder.fastest_path(_view(map), entry["from"], entry["destination"])
		assert_eq(Array(path), entry["path"] as Array, str(entry["name"]))


## A moving unit's route keeps the server's current hop, even where the client would not choose it,
## and plans on from where that hop ends.
func test_unit_route_keeps_the_hop_under_way() -> void:
	var view := GameView.new()
	view.spaces.assign(["0,0", "1,0", "0,1", "1,1"])
	var route := RouteFinder.unit_route(view, _moving_unit("0,0", "0,1", "1,1"))
	assert_eq(Array(route), ["0,0", "0,1", "1,1"])
	route = RouteFinder.unit_route(view, _moving_unit("0,0", "1,0", "1,0"))
	assert_eq(Array(route), ["0,0", "1,0"])


## A unit that is not moving has no route.
func test_idle_unit_has_no_route() -> void:
	var unit := GameView.Unit.new()
	unit.space = "0,0"
	assert_eq(RouteFinder.unit_route(GameView.new(), unit).size(), 0)
