class_name DamageState
extends RefCounted
## Raid damage as a view carries it: a part of `GameView`, which holds the parsed `damaged` roads
## and `damaged_places` (#507), and what of it the viewing seat may repair.


## A damaged town or building: `level` raids of `max_level`, at which it stops.
class Place:
	extends RefCounted
	var space: String = ""
	## "town" or "building".
	var kind: String = ""
	var level: int = 0
	var max_level: int = 0

	func is_stopped() -> bool:
		return level >= max_level


## Reads `map.damaged` and `map.damagedPlaces` of `map_dict` into `view`; false when either is not
## what it should be.
static func parse(view: GameView, map_dict: Dictionary) -> bool:
	var roads: Variant = map_dict.get("damaged")
	var places: Variant = map_dict.get("damagedPlaces")
	if not roads is Array or not places is Array:
		return false
	var road_list: Array = roads
	for space: Variant in road_list:
		if not space is String:
			return false
		view.damaged.append(str(space))
	var place_list: Array = places
	for raw: Variant in place_list:
		if not raw is Dictionary:
			return false
		var data: Dictionary = raw
		if not (data.get("space") is String and data.get("kind") is String):
			return false
		if not (GameView.is_num(data.get("level")) and GameView.is_num(data.get("maxLevel"))):
			return false
		var place := Place.new()
		place.space = str(data["space"])
		place.kind = str(data["kind"])
		place.level = int(data["level"])
		place.max_level = int(data["maxLevel"])
		view.damaged_places.append(place)
	return true


## The damaged town or building on `space`, or null.
static func place_on(view: GameView, space: String) -> Place:
	for place in view.damaged_places:
		if place.space == space:
			return place
	return null


## The seat's own damaged town or building on `space`, which only it may repair, or null.
static func own_place(view: GameView, space: String) -> Place:
	var place := place_on(view, space)
	if place == null:
		return null
	if place.kind == "town":
		return place if view.towns.get(space, GameView.UNCLAIMED) == view.seat else null
	var building := view.buildings.own_on(space)
	return place if building != null and building.built else null


## What the seat may repair on `space`, in the order a Builder does it: its town or building,
## by name, then the road.
static func repairable(view: GameView, space: String) -> PackedStringArray:
	var things: PackedStringArray = []
	var place := own_place(view, space)
	if place != null:
		var building := "town"
		if place.kind == "building":
			building = BuildingState.kind_name(view.buildings.own_on(space).kind)
		things.append(building)
	if view.damaged.has(space):
		things.append("road")
	return things
