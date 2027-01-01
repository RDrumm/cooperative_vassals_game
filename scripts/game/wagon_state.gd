class_name WagonState
extends RefCounted
## The view's `wagons` (#503): `own`, each with when it arrives or else `away` (#586), and `others`,
## each with its seat.


## An own Wagon out of the seat's vision (#586): only where it goes and what it carries.
class Away:
	extends RefCounted
	var id: String = ""
	var destination: String = ""
	var cargo: Array[GameView.Cargo] = []


## Reads `wagons` into `view`; false when it is not that.
static func parse_into(view: GameView, value: Variant) -> bool:
	if not value is Dictionary:
		return false
	var lists: Dictionary = value
	for list_name: String in ["own", "others"]:
		if not lists.get(list_name) is Array:
			return false
		var list: Array = lists[list_name]
		for raw: Variant in list:
			if list_name == "own" and raw is Dictionary and (raw as Dictionary).has("away"):
				var away := _parse_away(raw as Dictionary)
				if away == null:
					return false
				view.away_wagons.append(away)
				continue
			var wagon := _parse_seen(raw, list_name == "own", view.seat)
			if wagon == null:
				return false
			view.wagons.append(wagon)
	return true


## `{ id, away: true, destination, cargo }`, or null when it is not that.
static func _parse_away(data: Dictionary) -> Away:
	var away: Variant = data["away"]
	if not (away is bool and away == true):
		return null
	if not (data.get("id") is String and data.get("destination") is String):
		return null
	var wagon := Away.new()
	wagon.id = str(data["id"])
	wagon.destination = str(data["destination"])
	return wagon if GameView._parse_cargo(data.get("cargo"), wagon.cargo) else null


static func _parse_seen(raw: Variant, own: bool, own_seat: int) -> GameView.Wagon:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	if not data.get("id") is String or not GameView.is_num(data.get("arrivesAt" if own else "seat")):
		return null
	var wagon := GameView.Wagon.new()
	wagon.id = str(data["id"])
	wagon.seat = own_seat if own else int(data["seat"])
	if own:
		wagon.arrives_at = int(data["arrivesAt"])
	wagon.travel = GameView._parse_travel(data.get("travel"))
	if wagon.travel == null or not GameView._parse_cargo(data.get("cargo"), wagon.cargo):
		return null
	return wagon
