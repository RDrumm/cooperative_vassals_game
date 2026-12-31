class_name GameView
extends RefCounted
## One seat's view of a game, parsed from `GET /games/:id/view`. `parse` returns null for a body
## that does not have the expected shape, so a bad answer never half-replaces a good view.


## The owner of a town that nobody has claimed yet.
const UNCLAIMED := -1

## A bearer's or unit's travel along its current edge. Times are server milliseconds.
class Travel:
	extends RefCounted
	var from_space: String = ""
	var to_space: String = ""
	var departed_at: int = 0
	var arrives_at: int = 0
	var destination: String = ""
	## True while a fight has stopped a bearer, Builder or Wagon; times are then as if it went on now.
	var waiting: bool = false

	## 0.0 at departure to 1.0 at arrival, from the given server time.
	func progress(server_ms: int) -> float:
		var span := arrives_at - departed_at
		if span <= 0:
			return 1.0
		return clampf(float(server_ms - departed_at) / float(span), 0.0, 1.0)


class OwnBearer:
	extends RefCounted
	var slot: int = 0
	var state: String = ""
	## Null while the bearer waits at the hold, and while it is lost.
	var travel: Travel = null
	## When a `lost` bearer is due back, or -1 when the server names no time.
	var returns_at: int = -1


class OtherBearer:
	extends RefCounted
	var seat: int = 0
	var travel: Travel = null


## A unit the seat sees: its own anywhere, another seat's only while in vision.
class Unit:
	extends RefCounted
	var id: String = ""
	## The owning seat; for an own unit, the viewing seat.
	var seat: int = 0
	var kind: String = ""
	## The space the unit is in: while travelling, the one it left.
	var space: String = ""
	## Null while the unit is not moving.
	var travel: Travel = null
	## A Soldier's health and its full health, or -1 for other units.
	var health: int = -1
	var max_health: int = -1
	var fighting: bool = false


## One of the seat's own Builders (#530). Out of the seat's vision only its job is known (#554).
class Builder:
	extends RefCounted
	var slot: int = 0
	## "at_hold", "travelling", "working", "away" (alive, out of vision) or "lost".
	var state: String = ""
	## The job it left for, or "" when it has none.
	var job_id: String = ""
	## The space it is in (the one it left while travelling); "" while it is away or lost.
	var space: String = ""
	## Null while it is not on the road.
	var travel: Travel = null
	## What it is repairing ("" for nothing) and when that is done.
	var repair_space: String = ""
	var repair_done_at: int = -1
	## When a `lost` Builder is due back, or -1 when the server names no time.
	var returns_at: int = -1


## Another seat's Builder in the seat's vision: never its job.
class OtherBuilder:
	extends RefCounted
	var seat: int = 0
	var space: String = ""
	## Null while it stands.
	var travel: Travel = null


## One job of the seat's own build queue (#530), in queue order.
class BuildJob:
	extends RefCounted
	var id: String = ""
	## "repair" or "build" (#506).
	var kind: String = ""
	## What a "build" job builds, such as "lumber_camp"; "" for a repair.
	var building: String = ""
	var space: String = ""
	## A started job is locked in its place.
	var started: bool = false
	## True once its Builder was lost, until the player resumes it.
	var paused: bool = false


class Enemy:
	extends RefCounted
	var id: String = ""
	var space: String = ""
	## Sent only while it fights: -1 otherwise.
	var health: int = -1
	var max_health: int = -1
	var fighting: bool = false


## So much of one good, in a Wagon or lost with one.
class Cargo:
	extends RefCounted
	var good: String = ""
	var amount: int = 0


## A Wagon the seat sees (#503): its own anywhere, another seat's only while in vision.
class Wagon:
	extends RefCounted
	var id: String = ""
	## The owning seat; for an own Wagon, the viewing seat.
	var seat: int = 0
	var travel: Travel = null
	var cargo: Array[Cargo] = []
	## When an own Wagon reaches its destination, or -1 for another seat's, which is not told.
	var arrives_at: int = -1


## A unit (#421), bearer (#444) or Wagon (#503) the seat lost, or disbanded (#509).
class Loss:
	extends RefCounted
	var unit_id: String = ""
	var kind: String = ""
	## Empty for a bearer or Builder the seat could not see die.
	var space: String = ""
	var lost_at: int = 0
	## What a lost Wagon carried, or what a raid took.
	var cargo: Array[Cargo] = []
	## What a raid took from, "town" or "site"; empty for any other loss.
	var robbed_from: String = ""
	## The goods that ran short, for a unit disbanded for its upkeep; empty for any other loss.
	var missing: Array[String] = []


## The viewing seat's own intel on one space, as it was at the view's `server_time`.
class Intel:
	extends RefCounted
	## A full level; levels are whole millionths of this.
	const FULL := 1000000
	var space: String = ""
	var level: int = 0
	var rising: bool = false
	## When the level reaches full (rising) or 0 (draining); -1 while a Scout holds it full.
	var changes_at: int = -1

	## The level at `server_ms`, moving in a straight line from the level at `view_ms` (the view's
	## `server_time`) to the end it reaches at `changes_at`. The server sends no new view while a
	## level only rises or drains, so the client works it out from its own seat's numbers.
	func level_at(server_ms: int, view_ms: int) -> int:
		if changes_at < 0:
			return level
		var target := FULL if rising else 0
		var span := changes_at - view_ms
		if span <= 0:
			return target
		var weight := clampf(float(server_ms - view_ms) / float(span), 0.0, 1.0)
		return floori(lerpf(float(level), float(target), weight))


class Message:
	extends RefCounted
	var id: String = ""
	var from_seat: int = 0
	var to_seat: int = 0
	var body: String = ""
	var sent_at: int = 0
	## -1 until delivered.
	var delivered_at: int = -1
	## True on a sent message whose bearer was destroyed before the delivery was learned of (#444).
	var bearer_killed: bool = false
	## The space the letter carries (#577), or "" for none.
	var place: String = ""

	func is_delivered() -> bool:
		return delivered_at >= 0


class Edge:
	extends RefCounted
	var from_space: String = ""
	var to_space: String = ""
	## The road's condition from 0 to 100, or -1 where there is no road.
	var road_condition: float = -1.0


## One good of the viewing seat's own supply and the most it holds.
class Supply:
	extends RefCounted
	var good: String = ""
	var amount: int = 0
	var cap: int = 0


## Another seat that is frozen (kicked), and why.
class FrozenSeat:
	extends RefCounted
	var seat: int = 0
	var reason: String = ""


## An open kick vote as this seat may know it: a tally and its own yes, never who else voted.
class KickVote:
	extends RefCounted
	var vote_id: String = ""
	var target: int = 0
	var yes: int = 0
	var needed: int = 0
	var you_voted: bool = false


var server_time: int = 0
## The game clock's speed multiplier at `server_time` (1.0 is real time). Always above zero.
var clock_speed: float = 1.0
## True while the game clock is paused at `server_time`.
var clock_paused: bool = false
var revision: int = 0
var seat: int = 0
## The server's refresh interval for this game in milliseconds, or -1 when it sets none.
var refresh_interval_ms: int = -1
## The server's tag for `spaces`, `terrain` and `deposits` ("" when it names none). The client sends
## it back (`GameService.fetch_view`) and the server then leaves all three out of the view (#341).
var map_version: String = ""
var spaces: Array[String] = []
var edges: Array[Edge] = []
## Terrain ("open", "forest", "hills", "mountains", "river" or "lake") of every space in `spaces`.
var terrain: Dictionary[String, String] = { }
## The kind of deposit ("stone", "ore", "gold", "timber" or "fish") on each space that has one.
## Every seat sees all of them, whatever its vision (#395).
var deposits: Dictionary[String, String] = { }
## The market's space ("" when the server names none).
var market: String = ""
## The capital's spaces: the King's land.
var capital: Array[String] = []
## Each seat's hold space, by seat. Every seat's hold is public (design.md, 2026-12-16).
var holds: Dictionary[int, String] = { }
## Each town's space and the seat that owns it, or `UNCLAIMED`.
var towns: Dictionary[String, int] = { }
## Each town's space and the seat that may claim it, which for a starting town is its owner.
## The map marks an unclaimed town with it, and only that seat may claim the town (#505).
var town_reserved: Dictionary[String, int] = { }
## Each hex where a road built to the map edge ends, and the hex that road comes from.
var road_exits: Dictionary[String, String] = { }
## The spaces in this seat's vision; everything else is fogged.
var vision: Array[String] = []
var own_units: Array[Unit] = []
var ally_units: Array[Unit] = []
var enemies: Array[Enemy] = []
## The running fights in vision, by space, with what applies to each (#572).
var fights: Dictionary[String, FightModifiers] = { }
## The spaces with a damaged road, the same for every seat.
var damaged: Array[String] = []
## The damaged towns and buildings, the same for every seat (#507).
var damaged_places: Array[DamageState.Place] = []
## The seat's destroyed units and what raids took from it (#507), oldest first.
var losses: Array[Loss] = []
## The seat's own supply, in the server's order.
var supply: Array[Supply] = []
## The seat's own towns, in the server's order.
var own_towns: Array[TownState.Town] = []
## The most a day first.
var request_choices: Array[TownState.Choice] = []
## The hold's training (#508) and the seat's own upkeep (#509).
var training := TrainingState.new()
var upkeep := UpkeepState.new()
var intel: Array[Intel] = []
## The seat's own Wagons first, then other seats'.
var wagons: Array[Wagon] = []
var own_builders: Array[Builder] = []
var other_builders: Array[OtherBuilder] = []
var builds: Array[BuildJob] = []
## The sites and resource buildings (#506).
var buildings := BuildingState.new()
var own_bearers: Array[OwnBearer] = []
var others: Array[OtherBearer] = []
var messages: Array[Message] = []
var frozen_seats: Array[FrozenSeat] = []
var kick_votes: Array[KickVote] = []
var is_host: bool = false
## The invite code, or "" for every seat but the host (and for a host when the server has none).
var invite_code: String = ""


## JSON numbers arrive as floats; whole numbers built in code are ints. Both count.
static func is_num(value: Variant) -> bool:
	return typeof(value) == TYPE_FLOAT or typeof(value) == TYPE_INT


## The hold of `seat`, or "" when the view has none for it.
func hold_of(seat_index: int) -> String:
	return holds.get(seat_index, "")


## Reads `map.places` into `view`; false when it is malformed.
static func _parse_places(view: GameView, value: Variant) -> bool:
	if not value is Dictionary:
		return false
	var places: Dictionary = value
	var market_value: Variant = places.get("market")
	var capital_value: Variant = places.get("capital")
	var holds_value: Variant = places.get("holds")
	var towns_value: Variant = places.get("towns")
	if not market_value is String or not capital_value is Array:
		return false
	if not holds_value is Array or not towns_value is Array:
		return false
	view.market = str(market_value)
	var capital_list: Array = capital_value
	for space: Variant in capital_list:
		if not space is String:
			return false
		view.capital.append(str(space))
	var holds_list: Array = holds_value
	for entry: Variant in holds_list:
		var parsed := _seat_space(entry)
		if parsed.is_empty():
			return false
		view.holds[int(parsed["seat"])] = str(parsed["space"])
	var towns_list: Array = towns_value
	for entry: Variant in towns_list:
		if not _parse_town(view, entry):
			return false
	return _parse_road_exits(view, places.get("roadExits"))


## Reads `{ space: kind }` into `view`; false when it is not that.
static func _parse_deposits(view: GameView, value: Variant) -> bool:
	if not value is Dictionary:
		return false
	var found: Dictionary = value
	for space: Variant in found:
		if not space is String or not found[space] is String:
			return false
		view.deposits[str(space)] = str(found[space])
	return true


## Reads `[{ space, from }]` into `view`; false when it is not that.
static func _parse_road_exits(view: GameView, value: Variant) -> bool:
	if not value is Array:
		return false
	var list: Array = value
	for entry: Variant in list:
		if not entry is Dictionary:
			return false
		var dict: Dictionary = entry
		if not dict.get("space") is String or not dict.get("from") is String:
			return false
		view.road_exits[str(dict["space"])] = str(dict["from"])
	return true


## Reads `{ seat, space, reservedFor }` into `view`; `seat` must be sent and is null while the
## town is unclaimed. False when it is not that.
static func _parse_town(view: GameView, entry: Variant) -> bool:
	if not entry is Dictionary:
		return false
	var dict: Dictionary = entry
	if not dict.has("seat") or not dict.get("space") is String:
		return false
	if not is_num(dict.get("reservedFor")):
		return false
	var holder: Variant = dict["seat"]
	if holder != null and not is_num(holder):
		return false
	var space := str(dict["space"])
	view.towns[space] = UNCLAIMED if holder == null else int(holder)
	view.town_reserved[space] = int(dict["reservedFor"])
	return true


## `{ seat, space }` as a dictionary with those two keys, or an empty one when `entry` is not that.
static func _seat_space(entry: Variant) -> Dictionary:
	if not entry is Dictionary:
		return { }
	var dict: Dictionary = entry
	if not is_num(dict.get("seat")) or not dict.get("space") is String:
		return { }
	return { "seat": int(dict["seat"]), "space": str(dict["space"]) }


## `known` is the view the client already holds. A body that leaves out `spaces`, `terrain` and
## `deposits` (the client named its map version) takes them from `known`, and is rejected when there
## is no `known` or its map version differs.
static func parse(body: Dictionary, known: GameView = null) -> GameView:
	var view := GameView.new()
	for key: String in ["serverTime", "revision", "seat"]:
		if not is_num(body.get(key)):
			return null
	var speed: Variant = body.get("clockSpeed")
	var paused: Variant = body.get("clockPaused")
	if not is_num(speed) or float(speed) <= 0.0 or not paused is bool:
		return null
	view.server_time = int(body["serverTime"])
	view.clock_speed = float(speed)
	view.clock_paused = paused
	view.revision = int(body["revision"])
	view.seat = int(body["seat"])
	var refresh: Variant = body.get("refreshIntervalMs")
	if refresh != null:
		if not is_num(refresh):
			return null
		var refresh_ms := int(refresh)
		var min_ms := int(ClientConfig.MIN_REFRESH_SEC * 1000.0)
		var max_ms := int(ClientConfig.MAX_REFRESH_SEC * 1000.0)
		# An out-of-range number is ignored, as if the server had set none.
		if refresh_ms >= min_ms and refresh_ms <= max_ms:
			view.refresh_interval_ms = refresh_ms
	var map_value: Variant = body.get("map")
	var units_value: Variant = body.get("units")
	var messages_value: Variant = body.get("messages")
	if not map_value is Dictionary or not units_value is Dictionary or not messages_value is Array:
		return null
	var map_dict: Dictionary = map_value
	var units: Dictionary = units_value
	var message_list: Array = messages_value
	var version_value: Variant = map_dict.get("version")
	if version_value != null:
		if not version_value is String or str(version_value) == "":
			return null
		view.map_version = str(version_value)
	var trimmed := not (map_dict.has("spaces") or map_dict.has("terrain") or map_dict.has("deposits"))
	if trimmed:
		if known == null or view.map_version == "" or known.map_version != view.map_version:
			return null
		view.spaces = known.spaces.duplicate()
		view.terrain = known.terrain.duplicate()
		view.deposits = known.deposits.duplicate()
	elif not map_dict.get("spaces") is Array:
		return null
	if not map_dict.get("edges") is Array:
		return null
	for key: String in ["own", "allies", "enemies", "bearers", "others", "builders", "otherBuilders"]:
		if not units.get(key) is Array:
			return null
	if not trimmed and not map_dict.get("terrain") is Dictionary:
		return null
	if not trimmed and not _parse_deposits(view, map_dict.get("deposits")):
		return null
	if not _parse_places(view, map_dict.get("places")):
		return null
	var vision_value: Variant = body.get("vision")
	var intel_value: Variant = body.get("intel")
	if not vision_value is Array or not intel_value is Array:
		return null
	if not trimmed:
		var space_list: Array = map_dict["spaces"]
		for space: Variant in space_list:
			if not space is String:
				return null
			var space_text: String = space
			view.spaces.append(space_text)
		var terrain_dict: Dictionary = map_dict["terrain"]
		for space in view.spaces:
			var kind: Variant = terrain_dict.get(space)
			if not kind is String:
				return null
			view.terrain[space] = str(kind)
	var vision_list: Array = vision_value
	for seen: Variant in vision_list:
		if not seen is String:
			return null
		view.vision.append(str(seen))
	var edge_list: Array = map_dict["edges"]
	for raw_edge: Variant in edge_list:
		var edge := _parse_edge(raw_edge)
		if edge == null:
			return null
		view.edges.append(edge)
	var own_list: Array = units["own"]
	for raw_own: Variant in own_list:
		var own_unit := _parse_unit(raw_own, view.seat)
		if own_unit == null:
			return null
		view.own_units.append(own_unit)
	var ally_list: Array = units["allies"]
	for raw_ally: Variant in ally_list:
		if not raw_ally is Dictionary:
			return null
		var ally_dict: Dictionary = raw_ally
		if not is_num(ally_dict.get("seat")):
			return null
		var ally := _parse_unit(ally_dict, int(ally_dict["seat"]))
		if ally == null:
			return null
		view.ally_units.append(ally)
	var enemy_list: Array = units["enemies"]
	for raw_enemy: Variant in enemy_list:
		var enemy := _parse_enemy(raw_enemy)
		if enemy == null:
			return null
		view.enemies.append(enemy)
	if not FightModifiers.parse_list(body.get("fights"), view.fights):
		return null
	var intel_list: Array = intel_value
	for raw_intel: Variant in intel_list:
		var entry := _parse_intel(raw_intel)
		if entry == null:
			return null
		view.intel.append(entry)
	var bearer_list: Array = units["bearers"]
	for raw_bearer: Variant in bearer_list:
		if not raw_bearer is Dictionary:
			return null
		var bearer_dict: Dictionary = raw_bearer
		if not (is_num(bearer_dict.get("slot")) and bearer_dict.get("state") is String):
			return null
		var bearer := OwnBearer.new()
		bearer.slot = int(bearer_dict["slot"])
		bearer.state = str(bearer_dict["state"])
		var returns: Variant = bearer_dict.get("returnsAt")
		if returns != null:
			if not is_num(returns):
				return null
			bearer.returns_at = int(returns)
		var travel_value: Variant = bearer_dict.get("travel")
		if travel_value != null:
			bearer.travel = _parse_travel(travel_value)
			if bearer.travel == null:
				return null
		view.own_bearers.append(bearer)
	var other_list: Array = units["others"]
	for raw_other: Variant in other_list:
		if not raw_other is Dictionary:
			return null
		var other_dict: Dictionary = raw_other
		if not is_num(other_dict.get("seat")):
			return null
		var other := OtherBearer.new()
		other.seat = int(other_dict["seat"])
		other.travel = _parse_travel(other_dict.get("travel"))
		if other.travel == null:
			return null
		view.others.append(other)
	if not _parse_builders(view, units):
		return null
	view.buildings = BuildingState.parse(body.get("buildings"))
	if view.buildings == null or not BuildingState.parse_jobs(body.get("builds"), view.builds):
		return null
	if not _parse_wagons(view, body.get("wagons")):
		return null
	for raw_message: Variant in message_list:
		var message := _parse_message(raw_message)
		if message == null:
			return null
		view.messages.append(message)
	if not _parse_seats(body, view):
		return null
	if not (DamageState.parse(view, map_dict) and _parse_losses(view, body.get("losses"))):
		return null
	if not _parse_supply(view, body.get("supply")):
		return null
	if not _parse_own_towns(view, body.get("towns"), body.get("requestChoices")):
		return null
	view.training = TrainingState.parse(body.get("training"))
	view.upkeep = UpkeepState.parse(body.get("upkeep"))
	if view.training == null or view.upkeep == null:
		return null
	return view


## `units.builders` and `units.otherBuilders` into `view`; false when either is not that.
static func _parse_builders(view: GameView, units: Dictionary) -> bool:
	var own_list: Array = units["builders"]
	for raw: Variant in own_list:
		var builder := _parse_builder(raw)
		if builder == null:
			return false
		view.own_builders.append(builder)
	var other_list: Array = units["otherBuilders"]
	for raw: Variant in other_list:
		if not raw is Dictionary:
			return false
		var data: Dictionary = raw
		if not (is_num(data.get("seat")) and data.get("space") is String and data.has("travel")):
			return false
		var other := OtherBuilder.new()
		other.seat = int(data["seat"])
		other.space = str(data["space"])
		if data["travel"] != null:
			other.travel = _parse_travel(data["travel"])
			if other.travel == null:
				return false
		view.other_builders.append(other)
	return true


## An own Builder. `jobId`, `space`, `travel` and `repair` are always sent and may be null.
static func _parse_builder(raw: Variant) -> Builder:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	if not (is_num(data.get("slot")) and data.get("state") is String):
		return null
	for key: String in ["jobId", "space", "travel", "repair"]:
		if not data.has(key):
			return null
	var builder := Builder.new()
	builder.slot = int(data["slot"])
	builder.state = str(data["state"])
	for key: String in ["jobId", "space"]:
		if data[key] != null and not data[key] is String:
			return null
	builder.job_id = "" if data["jobId"] == null else str(data["jobId"])
	builder.space = "" if data["space"] == null else str(data["space"])
	if data["travel"] != null:
		builder.travel = _parse_travel(data["travel"])
		if builder.travel == null:
			return null
	var repair: Variant = data["repair"]
	if repair != null:
		if not repair is Dictionary:
			return null
		var repair_dict: Dictionary = repair
		if not (repair_dict.get("space") is String and is_num(repair_dict.get("doneAt"))):
			return null
		builder.repair_space = str(repair_dict["space"])
		builder.repair_done_at = int(repair_dict["doneAt"])
	var returns: Variant = data.get("returnsAt")
	if returns != null:
		if not is_num(returns):
			return null
		builder.returns_at = int(returns)
	return builder


static func _parse_losses(view: GameView, value: Variant) -> bool:
	if not value is Array:
		return false
	var list: Array = value
	for raw: Variant in list:
		if not raw is Dictionary:
			return false
		var data: Dictionary = raw
		for key: String in ["unitId", "kind"]:
			if not data.get(key) is String:
				return false
		var space: Variant = data.get("space")
		var placeless: bool = str(data["kind"]) in ["bearer", "builder"]
		var unknown := space == null and data.has("space") and placeless
		if not (space is String or unknown):
			return false
		if not is_num(data.get("lostAt")):
			return false
		var loss := Loss.new()
		loss.unit_id = str(data["unitId"])
		loss.kind = str(data["kind"])
		loss.space = "" if unknown else str(space)
		loss.lost_at = int(data["lostAt"])
		if loss.kind in ["wagon", "raid"] and not _parse_cargo(data.get("cargo"), loss.cargo):
			return false
		if loss.kind == "raid":
			if not data.get("from") is String:
				return false
			loss.robbed_from = str(data["from"])
		if data.has("disbanded") and not UpkeepState.read_missing(data["disbanded"], loss.missing):
			return false
		view.losses.append(loss)
	return true


## `[{ good, amount }]` appended to `into`; false when it is not that.
static func _parse_cargo(value: Variant, into: Array[Cargo]) -> bool:
	if not value is Array:
		return false
	var list: Array = value
	for raw: Variant in list:
		if not raw is Dictionary:
			return false
		var data: Dictionary = raw
		if not (data.get("good") is String and is_num(data.get("amount"))):
			return false
		var entry := Cargo.new()
		entry.good = str(data["good"])
		entry.amount = int(data["amount"])
		into.append(entry)
	return true


## `wagons`: `own`, each with when it arrives, and `others`, each with its seat.
static func _parse_wagons(view: GameView, value: Variant) -> bool:
	if not value is Dictionary:
		return false
	var lists: Dictionary = value
	for list_name: String in ["own", "others"]:
		if not lists.get(list_name) is Array:
			return false
		var list: Array = lists[list_name]
		for raw: Variant in list:
			var wagon := _parse_wagon(raw, list_name == "own", view.seat)
			if wagon == null:
				return false
			view.wagons.append(wagon)
	return true


static func _parse_wagon(raw: Variant, own: bool, own_seat: int) -> Wagon:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	if not data.get("id") is String or not is_num(data.get("arrivesAt" if own else "seat")):
		return null
	var wagon := Wagon.new()
	wagon.id = str(data["id"])
	wagon.seat = own_seat if own else int(data["seat"])
	if own:
		wagon.arrives_at = int(data["arrivesAt"])
	wagon.travel = _parse_travel(data.get("travel"))
	if wagon.travel == null or not _parse_cargo(data.get("cargo"), wagon.cargo):
		return null
	return wagon


## The seat's own `towns` and the `requestChoices` their lines can have, into `view`.
static func _parse_own_towns(view: GameView, value: Variant, choices: Variant) -> bool:
	if not value is Array or not choices is Array:
		return false
	var choice_list: Array = choices
	for raw: Variant in choice_list:
		if not raw is Dictionary:
			return false
		var data: Dictionary = raw
		if not (is_num(data.get("hours")) and is_num(data.get("perDay"))):
			return false
		var choice := TownState.Choice.new()
		choice.hours = int(data["hours"])
		choice.per_day = int(data["perDay"])
		view.request_choices.append(choice)
	var list: Array = value
	for raw: Variant in list:
		var town := TownState.parse_town(raw)
		if town == null:
			return false
		view.own_towns.append(town)
	return true


## Whether the town on `space` is unclaimed and reserved for the viewing seat.
func is_claimable(space: String) -> bool:
	return towns.get(space) == UNCLAIMED and town_reserved.get(space) == seat


## Whether one of the viewing seat's own Wagons is on its way to `space`.
func has_own_wagon_to(space: String) -> bool:
	return wagons.any(
		func(wagon: Wagon) -> bool:
			return wagon.seat == seat and wagon.travel.destination == space
	)


## The viewing seat's town on `space`, or null.
func own_town(space: String) -> TownState.Town:
	for town in own_towns:
		if town.space == space:
			return town
	return null


## The seat's own `supply`, every entry with its good, amount and cap, into `view`.
static func _parse_supply(view: GameView, value: Variant) -> bool:
	if not value is Array:
		return false
	var list: Array = value
	for raw: Variant in list:
		if not raw is Dictionary:
			return false
		var data: Dictionary = raw
		if not (data.get("good") is String and is_num(data.get("amount")) and is_num(data.get("cap"))):
			return false
		var entry := Supply.new()
		entry.good = str(data["good"])
		entry.amount = int(data["amount"])
		entry.cap = int(data["cap"])
		view.supply.append(entry)
	return true


## `health`, `maxHealth` and `fighting` of a unit or raider, sent together or not at all, into
## `target` (a `Unit` or an `Enemy`); false when they are malformed.
static func _parse_health(data: Dictionary, target: Object) -> bool:
	if not data.has("health"):
		return true
	if not (is_num(data["health"]) and is_num(data.get("maxHealth"))):
		return false
	if not data.get("fighting") is bool:
		return false
	target.set("health", int(data["health"]))
	target.set("max_health", int(data["maxHealth"]))
	target.set("fighting", data["fighting"])
	return true


## Frozen seats, open kick votes, `isHost` and `inviteCode` (all always sent; the code may be null).
static func _parse_seats(body: Dictionary, view: GameView) -> bool:
	var frozen_value: Variant = body.get("frozenSeats")
	var votes_value: Variant = body.get("kickVotes")
	var host: Variant = body.get("isHost")
	if not (frozen_value is Array and votes_value is Array and host is bool):
		return false
	if not body.has("inviteCode"):
		return false
	view.is_host = host
	var code: Variant = body["inviteCode"]
	if code != null:
		if not code is String:
			return false
		view.invite_code = str(code)
	var frozen_list: Array = frozen_value
	for raw_frozen: Variant in frozen_list:
		if not raw_frozen is Dictionary:
			return false
		var frozen_dict: Dictionary = raw_frozen
		if not (is_num(frozen_dict.get("seat")) and frozen_dict.get("reason") is String):
			return false
		var frozen := FrozenSeat.new()
		frozen.seat = int(frozen_dict["seat"])
		frozen.reason = str(frozen_dict["reason"])
		view.frozen_seats.append(frozen)
	var vote_list: Array = votes_value
	for raw_vote: Variant in vote_list:
		var vote := _parse_vote(raw_vote)
		if vote == null:
			return false
		view.kick_votes.append(vote)
	return true


static func _parse_vote(raw: Variant) -> KickVote:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	if not (data.get("voteId") is String and data.get("youVoted") is bool):
		return null
	for key: String in ["target", "yes", "needed"]:
		if not is_num(data.get(key)):
			return null
	var vote := KickVote.new()
	vote.vote_id = str(data["voteId"])
	vote.target = int(data["target"])
	vote.yes = int(data["yes"])
	vote.needed = int(data["needed"])
	var voted: bool = data["youVoted"]
	vote.you_voted = voted
	return vote


static func _parse_edge(raw: Variant) -> Edge:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	if not (data.get("from") is String and data.get("to") is String):
		return null
	var edge := Edge.new()
	edge.from_space = str(data["from"])
	edge.to_space = str(data["to"])
	# Always sent; null means no road.
	if not data.has("road"):
		return null
	var road: Variant = data["road"]
	if road != null:
		if not road is Dictionary:
			return null
		var road_dict: Dictionary = road
		if not is_num(road_dict.get("condition")):
			return null
		edge.road_condition = float(road_dict["condition"])
	return edge


static func _parse_unit(raw: Variant, seat_index: int) -> Unit:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	for key: String in ["id", "kind", "space"]:
		if not data.get(key) is String:
			return null
	# Always sent; null means the unit is not moving.
	if not data.has("travel"):
		return null
	var unit := Unit.new()
	unit.id = str(data["id"])
	unit.kind = str(data["kind"])
	unit.space = str(data["space"])
	unit.seat = seat_index
	if data["travel"] != null:
		unit.travel = _parse_travel(data["travel"])
		if unit.travel == null:
			return null
	if not _parse_health(data, unit):
		return null
	return unit


static func _parse_enemy(raw: Variant) -> Enemy:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	if not (data.get("id") is String and data.get("space") is String):
		return null
	var enemy := Enemy.new()
	enemy.id = str(data["id"])
	enemy.space = str(data["space"])
	if not _parse_health(data, enemy):
		return null
	return enemy


static func _parse_intel(raw: Variant) -> Intel:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	if not (data.get("space") is String and data.get("rising") is bool):
		return null
	if not is_num(data.get("level")):
		return null
	# Always sent; null means a Scout is holding the level full.
	if not data.has("changesAt"):
		return null
	var changes: Variant = data["changesAt"]
	if changes != null and not is_num(changes):
		return null
	var intel_entry := Intel.new()
	intel_entry.space = str(data["space"])
	intel_entry.level = int(data["level"])
	var rising_value: bool = data["rising"]
	intel_entry.rising = rising_value
	if changes != null:
		intel_entry.changes_at = int(changes)
	return intel_entry


static func _parse_travel(raw: Variant) -> Travel:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	for key: String in ["from", "to", "destination"]:
		if not data.get(key) is String:
			return null
	if not (is_num(data.get("departedAt")) and is_num(data.get("arrivesAt"))):
		return null
	var travel := Travel.new()
	travel.from_space = str(data["from"])
	travel.to_space = str(data["to"])
	travel.destination = str(data["destination"])
	travel.departed_at = int(data["departedAt"])
	travel.arrives_at = int(data["arrivesAt"])
	var waiting: Variant = data.get("waiting", false)
	if not waiting is bool:
		return null
	travel.waiting = waiting
	return travel


static func _parse_message(raw: Variant) -> Message:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	if not (data.get("id") is String and data.get("body") is String):
		return null
	for key: String in ["fromSeat", "toSeat", "sentAt"]:
		if not is_num(data.get(key)):
			return null
	# Always sent; null means undelivered.
	if not data.has("deliveredAt"):
		return null
	var delivered: Variant = data["deliveredAt"]
	if delivered != null and not is_num(delivered):
		return null
	# Sent only as `true`, and only on a sent message whose bearer was destroyed.
	var killed: Variant = data.get("bearerKilled", false)
	# Left out without a place.
	var place: Variant = data.get("place", "")
	if not (killed is bool and place is String):
		return null
	var message := Message.new()
	message.place = place
	message.bearer_killed = killed
	message.id = str(data["id"])
	message.body = str(data["body"])
	message.from_seat = int(data["fromSeat"])
	message.to_seat = int(data["toSeat"])
	message.sent_at = int(data["sentAt"])
	if delivered != null:
		message.delivered_at = int(delivered)
	return message
