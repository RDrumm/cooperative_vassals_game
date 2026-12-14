class_name GameEntry
extends RefCounted
## One line of `GET /games`: a game the account has a seat in.

var game_id: String = ""
var seat: int = 0
var seat_count: int = 0


## Parses the `{"games": [...]}` body. Entries that do not have the right shape are skipped.
static func parse_list(body: Dictionary) -> Array[GameEntry]:
	var entries: Array[GameEntry] = []
	var games: Variant = body.get("games")
	if not games is Array:
		return entries
	var game_list: Array = games
	for raw: Variant in game_list:
		if not raw is Dictionary:
			continue
		var data: Dictionary = raw
		var numbers_ok := GameView.is_num(data.get("seat")) and GameView.is_num(data.get("seatCount"))
		if not (data.get("gameId") is String and numbers_ok):
			continue
		var entry := GameEntry.new()
		entry.game_id = str(data["gameId"])
		entry.seat = int(data["seat"])
		entry.seat_count = int(data["seatCount"])
		entries.append(entry)
	return entries


## The ids in the body's `removed` list: games this account was kicked from (#304). Entries that do
## not have the right shape are skipped.
static func parse_removed(body: Dictionary) -> Array[String]:
	var ids: Array[String] = []
	var removed: Variant = body.get("removed")
	if not removed is Array:
		return ids
	var removed_list: Array = removed
	for raw: Variant in removed_list:
		if not raw is Dictionary:
			continue
		var data: Dictionary = raw
		if data.get("gameId") is String:
			ids.append(str(data["gameId"]))
	return ids


## Every seat index except this account's own: the people a message can go to.
func recipient_seats() -> Array[int]:
	var seats: Array[int] = []
	for index in range(seat_count):
		if index != seat:
			seats.append(index)
	return seats


## The short name of this game, shown in the picker and the game screen header (games have no names
## yet).
func game_label() -> String:
	return label_for(game_id)


static func label_for(id: String) -> String:
	return "Game %s" % id.substr(0, 8)


static func seat_label(index: int) -> String:
	return "Seat %d" % index
