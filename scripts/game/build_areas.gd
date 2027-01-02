class_name BuildAreas
extends RefCounted
## Reads `map.buildAreas` of a view (#521): each seat's building range, as the server works it out.


## Reads `[{ seat, spaces }]` into `view.build_areas`; false when it is not that.
static func parse_into(view: GameView, value: Variant) -> bool:
	if not value is Array:
		return false
	var list: Array = value
	for entry: Variant in list:
		if not entry is Dictionary:
			return false
		var dict: Dictionary = entry
		if not GameView.is_num(dict.get("seat")) or not dict.get("spaces") is Array:
			return false
		var spaces := PackedStringArray()
		var space_list: Array = dict["spaces"]
		for space: Variant in space_list:
			if not space is String:
				return false
			spaces.append(str(space))
		view.build_areas[int(dict["seat"])] = spaces
	return true
