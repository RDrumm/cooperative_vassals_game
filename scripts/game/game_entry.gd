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


## The name of this game, shown in the picker and the game screen header.
func game_label() -> String:
	return label_for(game_id)


## The game's `GameName`; an id that cannot make one is shown as its short code instead.
static func label_for(id: String) -> String:
	var made := GameName.for_id(id)
	return "Game %s" % code_for(id) if made.is_empty() else made


## The first 8 characters of the id, for testing and for reporting problems.
static func code_for(id: String) -> String:
	return id.substr(0, 8)


## One line of the game picker. Its non-breaking spaces (U+00A0) let a wrapped line break only
## around the dots, never between a number and its word.
func list_text() -> String:
	var players := "1\u00a0player" if seat_count == 1 else "%d\u00a0players" % seat_count
	var own := "you\u00a0are\u00a0%s" % seat_label(seat).replace(" ", "\u00a0")
	return "%s · %s · %s" % [game_label(), players, own]


static func seat_label(index: int) -> String:
	return "Seat %d" % index
