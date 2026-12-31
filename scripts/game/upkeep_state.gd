class_name UpkeepState
extends RefCounted
## The seat's own upkeep as the view carries it (#509): when the next one is, what its Scouts and
## Soldiers cost then, what its supply alone does not cover, and what its own Wagons should bring of
## those goods before then. Every list is in the server's order. The server sends nothing of any
## other seat and nothing about raiders.

## Game time of the next upkeep, or -1 when the game has none.
var next_at: int = -1
var cost: Array[GameView.Cargo] = []
## Empty when the supply covers the next upkeep.
var short: Array[GameView.Cargo] = []
var arriving: Array[GameView.Cargo] = []


## The view's `upkeep`, or null when it is not that.
static func parse(value: Variant) -> UpkeepState:
	if not value is Dictionary:
		return null
	var data: Dictionary = value
	var next: Variant = data.get("nextAt")
	if not data.has("nextAt") or not (next == null or GameView.is_num(next)):
		return null
	var state := UpkeepState.new()
	if next != null:
		state.next_at = int(next)
	var whole := GameView._parse_cargo(data.get("cost"), state.cost)
	whole = whole and GameView._parse_cargo(data.get("short"), state.short)
	whole = whole and GameView._parse_cargo(data.get("arriving"), state.arriving)
	return state if whole else null


## A loss's `disbanded`, `{ missing: [good, ...] }` naming at least one good, appended to `into`;
## false when it is not that.
static func read_missing(value: Variant, into: Array[String]) -> bool:
	if not value is Dictionary:
		return false
	var data: Dictionary = value
	if not data.get("missing") is Array:
		return false
	var list: Array = data["missing"]
	for good: Variant in list:
		if not good is String:
			return false
		into.append(str(good))
	return not into.is_empty()
