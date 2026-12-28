class_name MapRoads
extends RefCounted
## Which sides of which hexes the roads of a view lead to, and in what condition. A road between two
## hexes is a side of each, so what lies in a fogged hex is dimmed with it.

## A side's road, from no road at all to one into or out of a damaged space.
enum Road { NONE, WHOLE, WORN, DAMAGED }

## The road of each side of every hex that has any, the sides in the order of
## `RouteFinder.DIRECTIONS`.
var sides: Dictionary[Vector2i, PackedInt32Array] = { }


func _init(view: GameView = null) -> void:
	if view == null:
		return
	var conditions: Dictionary[String, float] = { }
	for edge in view.edges:
		if edge.road_condition < 0.0:
			continue
		if not (MapLayout.has_space(edge.from_space) and MapLayout.has_space(edge.to_space)):
			continue
		conditions[edge.from_space + " " + edge.to_space] = edge.road_condition
		conditions[edge.to_space + " " + edge.from_space] = edge.road_condition
		var from := MapLayout.hex_of(edge.from_space)
		var to := MapLayout.hex_of(edge.to_space)
		var road := _road(view, edge.from_space, edge.to_space, edge.road_condition)
		_set_side(from, to - from, road)
		_set_side(to, from - to, road)
	_add_exits(view, conditions)


## The road on the side of `hex` that `step` leads to.
func road_at(hex: Vector2i, step: Vector2i) -> Road:
	if not sides.has(hex):
		return Road.NONE
	return sides[hex][RouteFinder.DIRECTIONS.find(step)] as Road


## The unit points where the roads of `hex` leave it, relative to its centre.
func ways_out(hex: Vector2i) -> PackedVector2Array:
	var ways := PackedVector2Array()
	for index in RouteFinder.DIRECTIONS.size():
		if sides.has(hex) and sides[hex][index] != Road.NONE:
			ways.append(MapLayout.unit_center(RouteFinder.DIRECTIONS[index]) / 2.0)
	return ways


## Carries each road built to the edge of the map on to the edge itself, through the outer side
## most nearly straight ahead. A road that ends at a hold or town there stops at it.
func _add_exits(view: GameView, conditions: Dictionary[String, float]) -> void:
	for space in view.road_exits:
		var from := view.road_exits[space]
		if not conditions.has(from + " " + space):
			continue
		if view.holds.values().has(space) or view.towns.has(space):
			continue
		var hex := MapLayout.hex_of(space)
		var ahead := MapLayout.unit_center(hex - MapLayout.hex_of(from))
		var exit := Vector2i.ZERO
		for step in RouteFinder.DIRECTIONS:
			var gain := MapLayout.unit_center(step).dot(ahead)
			if gain <= MapLayout.unit_center(exit).dot(ahead):
				continue
			if not view.spaces.has(MapLayout.space_of_hex(hex + step)):
				exit = step
		_set_side(hex, exit, _road(view, from, space, conditions[from + " " + space]))


static func _road(view: GameView, from: String, to: String, condition: float) -> Road:
	if view.damaged.has(from) or view.damaged.has(to):
		return Road.DAMAGED
	return Road.WHOLE if condition >= 100.0 else Road.WORN


func _set_side(hex: Vector2i, step: Vector2i, road: Road) -> void:
	var index := RouteFinder.DIRECTIONS.find(step)
	if index < 0:
		return
	if not sides.has(hex):
		var none := PackedInt32Array()
		none.resize(RouteFinder.DIRECTIONS.size())
		sides[hex] = none
	sides[hex][index] = road
