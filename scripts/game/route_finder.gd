class_name RouteFinder
extends RefCounted
## The route a unit will take, worked out on the client the way the server does it
## (`server/src/world/movement.ts` `fastestRoute`): the least total travel time, equal times settled
## by the order of the view's spaces. A step into or out of Mountains, River or Lake needs a road.
## The server does not send the route (designer, 2026-12-04, #233), so the travel-time numbers are
## copied here; `tests/contract/path_cases.json`, written by the server, checks the copy and the
## paths. Wagons walk at another pace (the server's `wagonPace`) and take the same paths: a hop's
## time is exactly proportional to the seconds per hop (road conditions are whole numbers), so which
## way is fastest, ties included, does not depend on it (`server/test/contract.test.ts` checks it).

## The server's `unit_seconds_per_hop`: game seconds for an open hop without a road.
const UNIT_SECONDS_PER_HOP := 600
## The server's `rough_terrain_time_percent`: hop time into any terrain but open.
const ROUGH_TERRAIN_TIME_PERCENT := 200
## The server's `road_time_percent`: hop time along an undamaged road.
const ROAD_TIME_PERCENT := 50
const IMPASSABLE: Array[String] = ["mountains", "river", "lake"]
## The six neighbours of a hex, as steps in axial coordinates.
const DIRECTIONS: Array[Vector2i] = [
	Vector2i(-1, 1),
	Vector2i(-1, 0),
	Vector2i(0, -1),
	Vector2i(1, -1),
	Vector2i(1, 0),
	Vector2i(0, 1),
]


## Game milliseconds for one hop into a space, at least 1. `road_condition` is from 0 to 100, or
## below 0 where the edge has no road.
static func hop_time_ms(rough: bool, road_condition: float) -> int:
	var terrain_percent := ROUGH_TERRAIN_TIME_PERCENT if rough else 100
	var road_basis := 10000.0 - (100.0 - ROAD_TIME_PERCENT) * maxf(road_condition, 0.0)
	return maxi(1, roundi(UNIT_SECONDS_PER_HOP * terrain_percent * road_basis / 1000.0))


## The fastest path from one space to another under the view's roads, both ends included; empty when
## there is no hop to make (the same space, or no way there).
static func fastest_path(view: GameView, from: String, destination: String) -> Array[String]:
	var path: Array[String] = []
	var count := view.spaces.size()
	var index_of: Dictionary[String, int] = { }
	var at_hex: Dictionary[Vector2i, int] = { }
	var hexes: Array[Vector2i] = []
	for index in count:
		var space := view.spaces[index]
		index_of[space] = index
		var hex := MapLayout.hex_of(space)
		hexes.append(hex)
		if MapLayout.has_space(space):
			at_hex[hex] = index
	if from == destination or not index_of.has(from) or not index_of.has(destination):
		return path
	var roads: Dictionary[int, float] = { }
	for edge in view.edges:
		var a: int = index_of.get(edge.from_space, -1)
		var b: int = index_of.get(edge.to_space, -1)
		if edge.road_condition >= 0.0 and a >= 0 and b >= 0:
			roads[mini(a, b) * count + maxi(a, b)] = edge.road_condition
	var start := index_of[from]
	var goal := index_of[destination]
	var best: Dictionary[int, int] = { start: 0 }
	var previous: Dictionary[int, int] = { }
	# A queue entry is `total * count + index`, so the smallest is the least total time and then the
	# space listed first. Stored negated in ascending order, so the next one is taken off the end.
	var queue := PackedInt64Array([-start])
	while not queue.is_empty():
		var entry := -queue[-1]
		queue.remove_at(queue.size() - 1)
		var current := int(entry % count)
		var total := int(entry / count)
		if current == goal:
			break
		if total > best[current]:
			continue
		var passable := _passable(view, current)
		for step in DIRECTIONS:
			var next: int = at_hex.get(hexes[current] + step, -1)
			if next < 0:
				continue
			var road: float = roads.get(mini(current, next) * count + maxi(current, next), -1.0)
			if road < 0.0 and not (passable and _passable(view, next)):
				continue
			var rough: bool = view.terrain.get(view.spaces[next], "open") != "open"
			var reached := total + hop_time_ms(rough, road)
			if best.has(next) and reached >= best[next]:
				continue
			best[next] = reached
			previous[next] = current
			var key := -(reached * count + next)
			queue.insert(queue.bsearch(key), key)
	if not previous.has(goal):
		return path
	var at := goal
	while at != start:
		path.append(view.spaces[at])
		at = previous[at]
	path.append(from)
	path.reverse()
	return path


## The spaces a moving unit will be in, from the one it is in to its destination; empty for a unit
## that is not moving. The hop under way is the server's; the rest is planned from where it ends.
static func unit_route(view: GameView, unit: GameView.Unit) -> Array[String]:
	if unit.travel == null:
		return []
	return _travel_route(view, unit.travel)


## The same for a Wagon, from the space the map draws it in at `now_ms`: once the hop under way is
## over, the space it left is dropped, also before the next view says so.
static func wagon_route(view: GameView, wagon: GameView.Wagon, now_ms: int) -> Array[String]:
	var route := _travel_route(view, wagon.travel)
	if MapLayout.space_of(wagon.travel, now_ms) != wagon.travel.from_space:
		route.remove_at(0)
	return route


static func _travel_route(view: GameView, travel: GameView.Travel) -> Array[String]:
	var route: Array[String] = [travel.from_space]
	var rest := fastest_path(view, travel.to_space, travel.destination)
	if rest.is_empty():
		rest.append(travel.to_space)
	route.append_array(rest)
	return route


static func _passable(view: GameView, index: int) -> bool:
	return not IMPASSABLE.has(view.terrain.get(view.spaces[index], "open"))
