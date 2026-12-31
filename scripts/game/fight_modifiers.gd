class_name FightModifiers
extends RefCounted
## What applies to a fight's dice (#572), as the view's `fights` entries and each round of the
## combat log send it: who attacks, the attacker's penalties and the Soldiers' bonus, in die points
## out of 10. The server computes it; the app only says it.

const SOLDIERS := "soldiers"
const ENEMIES := "enemies"


class Penalty:
	extends RefCounted
	## "rough", "town" or "hold".
	var kind: String = ""
	var points: int = 0


## `SOLDIERS` or `ENEMIES`.
var attacker: String = ""
var penalties: Array[Penalty] = []
## Every Soldier's; 0 while only one player's Soldiers take part.
var bonus: int = 0


## Reads `attacker`, `penalties` and `bonus`; null when they are malformed.
static func parse(data: Dictionary) -> FightModifiers:
	var side: Variant = data.get("attacker")
	var list_value: Variant = data.get("penalties")
	if not (side is String and list_value is Array and GameView.is_num(data.get("bonus"))):
		return null
	if str(side) != SOLDIERS and str(side) != ENEMIES:
		return null
	var modifiers := FightModifiers.new()
	modifiers.attacker = str(side)
	modifiers.bonus = int(data["bonus"])
	var list: Array = list_value
	for raw: Variant in list:
		if not raw is Dictionary:
			return null
		var entry: Dictionary = raw
		if not (entry.get("kind") is String and GameView.is_num(entry.get("points"))):
			return null
		var penalty := Penalty.new()
		penalty.kind = str(entry["kind"])
		penalty.points = int(entry["points"])
		modifiers.penalties.append(penalty)
	return modifiers


## Reads the view's `fights` list into `into`, by space; false when it is not that.
static func parse_list(value: Variant, into: Dictionary[String, FightModifiers]) -> bool:
	if not value is Array:
		return false
	var list: Array = value
	for raw: Variant in list:
		if not raw is Dictionary:
			return false
		var data: Dictionary = raw
		var modifiers := parse(data)
		if modifiers == null or not data.get("space") is String:
			return false
		into[str(data["space"])] = modifiers
	return true


## "Raider attacking: -1 town. Your side: +2 together." Every player's Soldiers are "your side" to a
## player with a Soldier there (`in_fight`); one who only watches reads "Soldiers" instead.
func text(in_fight: bool = true) -> String:
	var against: PackedStringArray = []
	for penalty in penalties:
		against.append("-%d %s" % [penalty.points, penalty.kind])
	var cost := "no penalty" if against.is_empty() else ", ".join(against)
	var together := "+%d together" % bonus
	var soldiers := "Your side" if in_fight else "Soldiers"
	if attacker == SOLDIERS:
		if bonus > 0:
			cost += ", " + together
		return "%s attacking: %s." % [soldiers, cost]
	var said := "Raider attacking: %s." % cost
	if bonus > 0:
		said += " %s: %s." % [soldiers, together]
	return said
