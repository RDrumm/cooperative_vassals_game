class_name TownState
extends RefCounted
## The viewing seat's own towns as a view carries them (#504): a part of `GameView`, which parses
## them with `parse_town`.


## One refining line of an own town (#504).
class Line:
	extends RefCounted
	var good: String = ""
	## What the good is refined into.
	var output: String = ""
	var stored: int = 0
	var capacity: int = 0
	var working: bool = false
	## Game hours between two deliveries of the good from the hold; 0 for never.
	var request_hours: int = 0
	## A disabled line takes nothing from the town's pool and asks for nothing.
	var disabled: bool = false


## A town of the viewing seat.
class Town:
	extends RefCounted
	var space: String = ""
	## When the towns' next Wagons leave, or -1 in a game without them.
	var next_wagon_at: int = -1
	## What leaves for the hold with that Wagon if nothing changes.
	var leaving: Array[GameView.Cargo] = []
	var lines: Array[Line] = []


## A request setting a line can have besides never.
class Choice:
	extends RefCounted
	var hours: int = 0
	var per_day: int = 0


## The town `value` describes, or null when it is not of the expected shape.
static func parse_town(value: Variant) -> Town:
	if not value is Dictionary:
		return null
	var data: Dictionary = value
	var next: Variant = data.get("nextWagonAt")
	if not data.get("space") is String or not data.get("lines") is Array:
		return null
	if next != null and not GameView.is_num(next):
		return null
	var town := Town.new()
	town.space = str(data["space"])
	town.next_wagon_at = -1 if next == null else int(next)
	if not GameView._parse_cargo(data.get("leaving"), town.leaving):
		return null
	var lines: Array = data["lines"]
	for raw: Variant in lines:
		if not raw is Dictionary:
			return null
		var entry: Dictionary = raw
		if not (entry.get("good") is String and entry.get("output") is String):
			return null
		for key: String in ["stored", "capacity", "requestHours"]:
			if not GameView.is_num(entry.get(key)):
				return null
		if not (entry.get("working") is bool and entry.get("disabled") is bool):
			return null
		var line := Line.new()
		line.good = str(entry["good"])
		line.output = str(entry["output"])
		line.stored = int(entry["stored"])
		line.capacity = int(entry["capacity"])
		line.working = bool(entry["working"])
		line.request_hours = int(entry["requestHours"])
		line.disabled = bool(entry["disabled"])
		town.lines.append(line)
	return town


## The viewing seat's town on `space`, or null.
