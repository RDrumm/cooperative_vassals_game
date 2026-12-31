class_name FightLog
extends RefCounted
## One seat's past fights, parsed from `GET /games/:id/fights` (#417), the newest first. `parse`
## returns null for a body that does not have the expected shape.


## One hourly round the seat's own Soldiers rolled in.
class Round:
	extends RefCounted
	var at: int = 0
	## How many of the seat's Soldiers rolled, and how many of those hit.
	var soldiers: int = 0
	var hits: int = 0
	## Whose Soldier the raider hit, or -1 when it missed.
	var struck_seat: int = -1
	var struck_destroyed: bool = false
	var raider_destroyed: bool = false
	## What applied to the round's hit chances (#572).
	var modifiers: FightModifiers


class Fight:
	extends RefCounted
	var id: String = ""
	var space: String = ""
	## The seat's first round, and when its part in the fight was over.
	var started_at: int = 0
	var ended_at: int = 0
	var raiders_destroyed: int = 0
	var soldiers_lost: int = 0
	var soldiers_wounded: int = 0
	var rounds: Array[Round] = []


## The seat the list is for.
var seat: int = 0
## Game time when the server answered.
var server_time: int = 0
var fights: Array[Fight] = []


static func parse(body: Dictionary) -> FightLog:
	var list_value: Variant = body.get("fights")
	var numbers_ok := GameView.is_num(body.get("seat")) and GameView.is_num(body.get("serverTime"))
	if not (numbers_ok and list_value is Array):
		return null
	var log := FightLog.new()
	log.seat = int(body["seat"])
	log.server_time = int(body["serverTime"])
	var list: Array = list_value
	for raw: Variant in list:
		var fight := _parse_fight(raw)
		if fight == null:
			return null
		log.fights.append(fight)
	return log


static func _parse_fight(value: Variant) -> Fight:
	if not value is Dictionary:
		return null
	var data: Dictionary = value
	if not (data.get("id") is String and data.get("space") is String):
		return null
	for key: String in [
		"startedAt", "endedAt", "raidersDestroyed", "soldiersLost", "soldiersWounded",
	]:
		if not GameView.is_num(data.get(key)):
			return null
	var rounds_value: Variant = data.get("rounds")
	if not rounds_value is Array:
		return null
	var fight := Fight.new()
	fight.id = str(data["id"])
	fight.space = str(data["space"])
	fight.started_at = int(data["startedAt"])
	fight.ended_at = int(data["endedAt"])
	fight.raiders_destroyed = int(data["raidersDestroyed"])
	fight.soldiers_lost = int(data["soldiersLost"])
	fight.soldiers_wounded = int(data["soldiersWounded"])
	var rounds: Array = rounds_value
	for raw: Variant in rounds:
		var fought := _parse_round(raw)
		if fought == null:
			return null
		fight.rounds.append(fought)
	return fight


static func _parse_round(value: Variant) -> Round:
	if not value is Dictionary:
		return null
	var data: Dictionary = value
	for key: String in ["at", "soldiers", "hits"]:
		if not GameView.is_num(data.get(key)):
			return null
	if not (data.has("struck") and data.get("raiderDestroyed") is bool):
		return null
	var fought := Round.new()
	fought.at = int(data["at"])
	fought.soldiers = int(data["soldiers"])
	fought.hits = int(data["hits"])
	fought.raider_destroyed = data["raiderDestroyed"]
	fought.modifiers = FightModifiers.parse(data)
	if fought.modifiers == null:
		return null
	var struck_value: Variant = data["struck"]
	if struck_value != null:
		if not struck_value is Dictionary:
			return null
		var struck: Dictionary = struck_value
		if not (GameView.is_num(struck.get("seat")) and struck.get("destroyed") is bool):
			return null
		fought.struck_seat = int(struck["seat"])
		fought.struck_destroyed = struck["destroyed"]
	return fought
