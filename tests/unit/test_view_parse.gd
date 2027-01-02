extends GutTest
## Covers the boundaries of GameView.parse as tables: every field it checks is rejected when it is
## missing or of the wrong type, optional fields accept their absence, and the checked fields are
## copied into the view. The base body is the golden server view in tests/contract/.

const GOLDEN := "res://tests/contract/view_seat0.json"
## Where the golden view's travelling own bearer is.
const OWN_TRAVEL: Array = ["units", "bearers", 1, "travel"]
const OTHER_TRAVEL: Array = ["units", "others", 0, "travel"]
## Where the golden view's moving own unit is.
const UNIT_TRAVEL: Array = ["units", "own", 1, "travel"]


func _golden() -> Dictionary:
	var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))
	if not parsed is Dictionary:
		fail_test("%s is missing or not a JSON object" % GOLDEN)
		return { }
	var body: Dictionary = parsed
	return body


## The container holding the last key of `path`.
func _parent(body: Dictionary, path: Array) -> Variant:
	var node: Variant = body
	for index in path.size() - 1:
		node = node[path[index]]
	return node


func _with(path: Array, value: Variant) -> Dictionary:
	var body := _golden()
	var parent: Variant = _parent(body, path)
	parent[path.back()] = value
	return body


func _without(path: Array) -> Dictionary:
	var body := _golden()
	var parent: Dictionary = _parent(body, path)
	assert_true(parent.erase(path.back()), "%s is in the golden view" % [path])
	return body


func _numbers() -> Array[Array]:
	var paths: Array[Array] = [["serverTime"], ["revision"], ["seat"]]
	for travel: Array in [OWN_TRAVEL, OTHER_TRAVEL, UNIT_TRAVEL]:
		paths.append(travel + ["departedAt"])
		paths.append(travel + ["arrivesAt"])
	for key: String in ["fromSeat", "toSeat", "sentAt"]:
		paths.append(["messages", 0, key])
	paths.append(["units", "bearers", 0, "slot"])
	paths.append(["units", "others", 0, "seat"])
	paths.append(["units", "allies", 0, "seat"])
	paths.append(["map", "edges", 0, "road", "condition"])
	for key: String in ["level", "maxLevel"]:
		paths.append(["map", "damagedPlaces", 0, key])
	paths.append(["map", "places", "holds", 0, "seat"])
	paths.append(["map", "buildAreas", 0, "seat"])
	paths.append(["map", "places", "towns", 0, "reservedFor"])
	paths.append(["intel", 0, "level"])
	paths.append(["frozenSeats", 0, "seat"])
	paths.append(["losses", 0, "lostAt"])
	for list: String in ["cost", "short", "arriving"]:
		paths.append(["upkeep", list, 0, "amount"])
	for key: String in ["amount", "cap"]:
		paths.append(["supply", 0, key])
	paths.append(["wagons", "own", 0, "arrivesAt"])
	paths.append(["wagons", "own", 0, "travel", "arrivesAt"])
	paths.append(["wagons", "own", 0, "cargo", 0, "amount"])
	paths.append(["wagons", "others", 0, "seat"])
	for key: String in ["target", "yes", "needed"]:
		paths.append(["kickVotes", 0, key])
	return paths


func _strings() -> Array[Array]:
	var paths: Array[Array] = [["map", "edges", 0, "from"], ["map", "edges", 0, "to"]]
	for travel: Array in [OWN_TRAVEL, OTHER_TRAVEL, UNIT_TRAVEL]:
		for key: String in ["from", "to", "destination"]:
			paths.append(travel + [key])
	paths.append(["messages", 0, "id"])
	paths.append(["messages", 0, "body"])
	paths.append(["units", "bearers", 0, "state"])
	for list: String in ["own", "allies"]:
		for key: String in ["id", "kind", "space"]:
			paths.append(["units", list, 0, key])
	paths.append(["units", "enemies", 0, "id"])
	paths.append(["units", "enemies", 0, "space"])
	paths.append(["intel", 0, "space"])
	paths.append(["map", "terrain", "0,0"])
	paths.append(["map", "places", "market"])
	for key: String in ["space", "kind"]:
		paths.append(["map", "damagedPlaces", 0, key])
	paths.append(["map", "places", "holds", 0, "space"])
	for key: String in ["space", "name"]:
		paths.append(["map", "places", "towns", 0, key])
	paths.append(["map", "places", "roadExits", 0, "space"])
	paths.append(["map", "places", "roadExits", 0, "from"])
	paths.append(["frozenSeats", 0, "reason"])
	for key: String in ["unitId", "kind"]:
		paths.append(["losses", 0, key])
	# Losses 0 to 2 are a Builder, a bearer and a Wagon lost out of sight, their space null; loss 3
	# is a Soldier's and must name one.
	paths.append(["losses", 3, "space"])
	paths.append(["supply", 0, "good"])
	for list: String in ["cost", "short", "arriving"]:
		paths.append(["upkeep", list, 0, "good"])
	for list: String in ["own", "others"]:
		paths.append(["wagons", list, 0, "id"])
		paths.append(["wagons", list, 0, "travel", "destination"])
		paths.append(["wagons", list, 0, "cargo", 0, "good"])
	paths.append(["kickVotes", 0, "voteId"])
	return paths


func _dictionaries() -> Array[Array]:
	var map_parts: Array[Array] = [["map"], ["map", "terrain"], ["map", "deposits"], ["map", "places"]]
	map_parts.append_array([["units"], ["wagons"], ["upkeep"], OTHER_TRAVEL])
	return map_parts


func _arrays() -> Array[Array]:
	return [
		["messages"],
		["map", "spaces"],
		["map", "edges"],
		["map", "places", "capital"],
		["map", "places", "holds"],
		["map", "places", "towns"],
		["map", "places", "roadExits"],
		["map", "buildAreas"],
		["map", "buildAreas", 0, "spaces"],
		["units", "bearers"],
		["units", "others"],
		["units", "own"],
		["units", "allies"],
		["units", "enemies"],
		["vision"],
		["map", "damaged"],
		["map", "damagedPlaces"],
		["losses"],
		["supply"],
		["upkeep", "cost"],
		["upkeep", "short"],
		["upkeep", "arriving"],
		["wagons", "own"],
		["wagons", "others"],
		["wagons", "own", 0, "cargo"],
		["intel"],
		["frozenSeats"],
		["kickVotes"],
	]


## Every required field with the values of the wrong type for it. Each case is the field's path
## and the values the parser must refuse there.
func _required_cases() -> Array[Array]:
	var cases: Array[Array] = []
	for path: Array in _numbers():
		cases.append([path, [null, "1", true, [], { }]])
	for path: Array in _strings():
		cases.append([path, [null, 5, true, [], { }]])
	for path: Array in _dictionaries():
		cases.append([path, [null, "x", 5, true, []]])
	for path: Array in _arrays():
		cases.append([path, [null, "x", 5, true, { }]])
	# Required but nullable: null means undelivered.
	cases.append([["messages", 0, "deliveredAt"], ["1", true, [], { }]])
	# Null means the game has no upkeep.
	cases.append([["upkeep", "nextAt"], ["1", true, [], { }]])
	# Null means a Scout holds the level full.
	cases.append([["intel", 0, "changesAt"], ["1", true, [], { }]])
	# Null means the unit is not moving.
	cases.append([UNIT_TRAVEL, ["x", 5, true, [], { }]])
	# Null means no road.
	cases.append([["map", "edges", 0, "road"], ["x", 5, true, [], { }]])
	cases.append([["intel", 0, "rising"], [null, "x", 1, [], { }]])
	cases.append([["kickVotes", 0, "youVoted"], [null, "x", 1, [], { }]])
	cases.append([["isHost"], [null, "x", 1, [], { }]])
	# Null means the seat is not the host, or there is no code.
	cases.append([["inviteCode"], [5, true, [], { }]])
	return cases


## True when the golden view still has every entry the tables index, with each list non-empty.
## Otherwise fails the test naming the first one missing.
func _golden_shape_ok() -> bool:
	var paths: Array[Array] = [["refreshIntervalMs"], OWN_TRAVEL]
	for case: Array in _required_cases():
		paths.append(case[0])
	for list: Array in _arrays():
		paths.append(list + [0])
	var golden := _golden()
	for path: Array in paths:
		var node: Variant = golden
		for depth in path.size():
			var key: Variant = path[depth]
			var found := false
			if node is Dictionary:
				var dict: Dictionary = node
				found = dict.has(key)
			elif node is Array and key is int:
				var list: Array = node
				var index: int = key
				found = index < list.size()
			if not found:
				var walked := path.slice(0, depth + 1)
				var parts := walked.map(func(part: Variant) -> String: return str(part))
				var name := ".".join(parts)
				fail_test("golden view shape changed: %s is missing" % name)
				return false
			node = node[key]
	return true


## The unchanged golden view parses, so every rejection below comes from the one thing changed.
func test_base_body_parses() -> void:
	if not _golden_shape_ok():
		return
	assert_not_null(GameView.parse(_golden()))


## A body missing any one required field is rejected whole.
func test_rejects_every_missing_required_field() -> void:
	if not _golden_shape_ok():
		return
	assert_null(GameView.parse({ }), "empty body")
	for case: Array in _required_cases():
		var path: Array = case[0]
		assert_null(GameView.parse(_without(path)), "missing %s" % [path])


## A body with any one required field of the wrong type (including null) is rejected whole.
func test_rejects_every_mistyped_required_field() -> void:
	if not _golden_shape_ok():
		return
	for case: Array in _required_cases():
		var path: Array = case[0]
		var bad_values: Array = case[1]
		for bad: Variant in bad_values:
			var label := "%s = %s" % [path, var_to_str(bad)]
			assert_null(GameView.parse(_with(path, bad)), label)


## A bad entry anywhere in a list rejects the whole body, also when good entries come before it;
## it is never skipped.
func test_rejects_a_bad_entry_in_any_list() -> void:
	if not _golden_shape_ok():
		return
	var lists: Array[Array] = _arrays()
	for path: Array in lists:
		var entry_values: Array = [null, 5, true, "x", []]
		var strings: Array[Array] = [["map", "spaces"], ["map", "places", "capital"]]
		strings.append(["map", "buildAreas", 0, "spaces"])
		strings.append_array([["vision"], ["map", "damaged"]])
		if path in strings:
			entry_values = [null, 5, true, [], { }]
		else:
			entry_values.append({ })
		for bad: Variant in entry_values:
			var body := _golden()
			var parent: Variant = _parent(body, path)
			var list: Array = parent[path.back()]
			list.append(bad)
			assert_null(GameView.parse(body), "%s gets %s" % [path, var_to_str(bad)])


## A town's seat is null while it is unclaimed, and the seat that may claim it is kept either way.
## The seat must still be sent, and anything but null or a number is refused, as is an empty name.
func test_town_seat_is_required_and_nullable() -> void:
	if not _golden_shape_ok():
		return
	var path: Array = ["map", "places", "towns", 0, "seat"]
	var town: Dictionary = _parent(_golden(), path)
	var space: String = town["space"]
	var view := GameView.parse(_with(path, null))
	assert_not_null(view)
	if view != null:
		assert_eq(view.towns[space], GameView.UNCLAIMED)
		assert_eq(view.town_reserved[space], int(town["reservedFor"]))
	assert_null(GameView.parse(_without(path)), "a missing seat")
	var name_path: Array = ["map", "places", "towns", 0, "name"]
	assert_null(GameView.parse(_with(name_path, "")), "an empty name")
	for bad: Variant in ["1", true, [], { }]:
		assert_null(GameView.parse(_with(path, bad)), "seat %s" % var_to_str(bad))


## An own bearer's travel may be absent or null (it waits at the hold); anything else there must
## be a complete travel.
func test_own_travel_is_optional_but_checked() -> void:
	if not _golden_shape_ok():
		return
	for body: Dictionary in [_without(OWN_TRAVEL), _with(OWN_TRAVEL, null)]:
		var view := GameView.parse(body)
		assert_not_null(view)
		if view != null:
			assert_null(view.own_bearers[1].travel)
	for bad: Variant in ["x", 5, true, [], { }]:
		assert_null(GameView.parse(_with(OWN_TRAVEL, bad)), "travel = %s" % var_to_str(bad))


## The clock fields parse from the golden view, and a missing, mistyped or non-positive one rejects
## the body (the server always sends both).
func test_clock_fields() -> void:
	if not _golden_shape_ok():
		return
	var view := GameView.parse(_with(["clockSpeed"], 60))
	assert_not_null(view)
	if view != null:
		assert_eq(view.clock_speed, 60.0)
		assert_false(view.clock_paused)
	var paused := GameView.parse(_with(["clockPaused"], true))
	assert_not_null(paused)
	if paused != null:
		assert_true(paused.clock_paused)
	assert_null(GameView.parse(_without(["clockSpeed"])))
	assert_null(GameView.parse(_without(["clockPaused"])))
	for bad: Variant in ["1", 0, -2.5, true, null]:
		assert_null(GameView.parse(_with(["clockSpeed"], bad)), "clockSpeed = %s" % var_to_str(bad))
	for bad: Variant in [1, "false", null]:
		assert_null(GameView.parse(_with(["clockPaused"], bad)), "clockPaused = %s" % var_to_str(bad))


## refreshIntervalMs may be absent, null or a number; a value of another type rejects the body.
## The range 500 to 60000 includes both ends, and a number outside it is ignored.
func test_refresh_interval_boundaries() -> void:
	if not _golden_shape_ok():
		return
	for body: Dictionary in [_without(["refreshIntervalMs"]), _with(["refreshIntervalMs"], null)]:
		var view := GameView.parse(body)
		assert_not_null(view)
		if view != null:
			assert_eq(view.refresh_interval_ms, -1)
	var whole := GameView.parse(_with(["refreshIntervalMs"], 1500))
	assert_not_null(whole)
	if whole != null:
		assert_eq(whole.refresh_interval_ms, 1500, "an int counts like a JSON float")
	var numbers := { -5: -1, 0: -1, 499: -1, 500: 500, 501: 501, 1500: 1500 }
	numbers.merge({ 59999: 59999, 60000: 60000, 60001: -1 })
	for sent: int in numbers:
		var view := GameView.parse(_with(["refreshIntervalMs"], float(sent)))
		assert_not_null(view)
		if view != null:
			assert_eq(view.refresh_interval_ms, numbers[sent], "sent %d" % sent)
	for bad: Variant in ["1500", true, [], { }]:
		var label := "refreshIntervalMs = %s" % var_to_str(bad)
		assert_null(GameView.parse(_with(["refreshIntervalMs"], bad)), label)


## Each checked field lands in its own place in the view: distinct values are sent and read back,
## so a swapped or dropped field shows.
func test_copies_each_checked_field() -> void:
	if not _golden_shape_ok():
		return
	var body := _golden()
	body["serverTime"] = 11
	body["revision"] = 12
	body["seat"] = 2
	body["map"] = {
		"spaces": ["s1", "s2"],
		"terrain": { "s1": "rough", "s2": "open" },
		"deposits": { },
		"edges": [
			{ "from": "s1", "to": "s2", "road": { "condition": 35 } },
			{ "from": "s2", "to": "s1", "road": null },
		],
		"damaged": ["s2"],
		"damagedPlaces": [{ "space": "s1", "kind": "building", "level": 64, "maxLevel": 65 }],
		"buildAreas": [],
		"places": {
			"market": "s2",
			"capital": ["s2", "s1"],
			"holds": [{ "seat": 0, "space": "s1" }, { "seat": 3, "space": "s2" }],
			"towns": [{ "seat": 3, "space": "s1", "reservedFor": 3, "name": "Marrowford" }],
			"roadExits": [{ "space": "s2", "from": "s1" }],
		},
	}
	body["vision"] = ["s2"]
	body["intel"] = [
		{ "space": "s1", "level": 61, "rising": true, "changesAt": 62 },
		{ "space": "s2", "level": 63, "rising": false, "changesAt": null },
	]
	var units: Dictionary = body["units"]
	var moving := { "from": "s1", "to": "s2", "destination": "d3", "departedAt": 51 }
	moving["arrivesAt"] = 52
	units["own"] = [{ "id": "u1", "kind": "scout", "space": "s1", "travel": moving }]
	units["allies"] = [{ "seat": 5, "id": "u2", "kind": "scout", "space": "s2", "travel": null }]
	units["enemies"] = [{ "id": "e1", "space": "s1" }]
	var own: Dictionary = _parent(body, OWN_TRAVEL + ["from"])
	var other: Dictionary = _parent(body, OTHER_TRAVEL + ["from"])
	own.merge(
		{ "from": "f1", "to": "t1", "destination": "d1", "departedAt": 21, "arrivesAt": 22 },
		true,
	)
	other.merge(
		{ "from": "f2", "to": "t2", "destination": "d2", "departedAt": 31, "arrivesAt": 32 },
		true,
	)
	var message: Dictionary = _parent(body, ["messages", 0, "id"])
	message.merge({ "id": "m9", "body": "text", "fromSeat": 1, "toSeat": 2, "sentAt": 41 }, true)
	message["deliveredAt"] = 42
	var bearer: Dictionary = _parent(body, ["units", "bearers", 1, "slot"])
	bearer.merge({ "slot": 3, "state": "returning" }, true)
	var sender: Dictionary = _parent(body, ["units", "others", 0, "seat"])
	sender["seat"] = 4
	var view := GameView.parse(body)
	assert_not_null(view)
	if view == null:
		return
	assert_eq([view.server_time, view.revision, view.seat], [11, 12, 2])
	assert_eq(view.spaces, ["s1", "s2"] as Array[String])
	assert_eq(view.market, "s2")
	assert_eq(view.capital, ["s2", "s1"] as Array[String])
	assert_eq(view.holds, { 0: "s1", 3: "s2" } as Dictionary[int, String])
	assert_eq(view.towns, { "s1": 3 } as Dictionary[String, int])
	assert_eq(view.town_reserved, { "s1": 3 } as Dictionary[String, int])
	assert_eq(view.road_exits, { "s2": "s1" } as Dictionary[String, String])
	assert_eq([view.edges[0].from_space, view.edges[0].to_space], ["s1", "s2"])
	var travels: Array[GameView.Travel] = [view.own_bearers[1].travel, view.others[0].travel]
	var expected: Array[Array] = [["f1", "t1", "d1", 21, 22], ["f2", "t2", "d2", 31, 32]]
	for index in travels.size():
		var travel := travels[index]
		var got: Array = [travel.from_space, travel.to_space, travel.destination]
		got.append_array([travel.departed_at, travel.arrives_at])
		assert_eq(got, expected[index], "travel %d" % index)
	var read := view.messages[0]
	assert_eq([read.id, read.body], ["m9", "text"])
	assert_eq([read.from_seat, read.to_seat, read.sent_at], [1, 2, 41])
	assert_eq(read.delivered_at, 42)
	assert_eq([view.own_bearers[1].slot, view.own_bearers[1].state], [3, "returning"])
	assert_eq(view.others[0].seat, 4)
	assert_eq(view.terrain, { "s1": "rough", "s2": "open" } as Dictionary[String, String])
	assert_eq([view.edges[0].road_condition, view.edges[1].road_condition], [35.0, -1.0])
	assert_eq(view.vision, ["s2"] as Array[String])
	_assert_copied_units(view)
	var first := view.intel[0]
	assert_eq([first.space, first.level, first.rising, first.changes_at], ["s1", 61, true, 62])
	var second := view.intel[1]
	var held: Array = [second.space, second.level, second.rising, second.changes_at]
	assert_eq(held, ["s2", 63, false, -1])


## The units test_copies_each_checked_field sent: own units belong to the viewing seat.
func _assert_copied_units(view: GameView) -> void:
	var own := view.own_units[0]
	assert_eq([own.id, own.kind, own.space, own.seat], ["u1", "scout", "s1", 2])
	var travel := own.travel
	var got: Array = [travel.from_space, travel.to_space, travel.destination]
	got.append_array([travel.departed_at, travel.arrives_at])
	assert_eq(got, ["s1", "s2", "d3", 51, 52])
	var ally := view.ally_units[0]
	assert_eq([ally.id, ally.kind, ally.space, ally.seat], ["u2", "scout", "s2", 5])
	assert_null(ally.travel)
	assert_eq([view.enemies[0].id, view.enemies[0].space], ["e1", "s1"])


## deliveredAt must be sent but may be null, which leaves the message undelivered; a number, int
## or float, is the delivery time.
func test_delivered_at_is_required_and_nullable() -> void:
	if not _golden_shape_ok():
		return
	var rows: Array[Array] = [[null, -1], [0, 0], [900.0, 900]]
	for row: Array in rows:
		var view := GameView.parse(_with(["messages", 0, "deliveredAt"], row[0]))
		assert_not_null(view, "sent %s" % var_to_str(row[0]))
		if view != null:
			assert_eq(view.messages[0].delivered_at, row[1], "sent %s" % var_to_str(row[0]))


## Travel progress runs from 0 to 1 between departure and arrival, is clamped outside them, and a
## travel with no positive duration counts as arrived.
func test_travel_progress_boundaries() -> void:
	var rows: Array[Array] = [
		# departed, arrives, server time, progress
		[1000, 3000, 0, 0.0],
		[1000, 3000, 1000, 0.0],
		[1000, 3000, 1500, 0.25],
		[1000, 3000, 3000, 1.0],
		[1000, 3000, 9000, 1.0],
		[1000, 1000, 0, 1.0],
		[3000, 1000, 9000, 1.0],
		[3000, 1000, 0, 1.0],
	]
	for row: Array in rows:
		var travel := GameView.Travel.new()
		travel.departed_at = row[0]
		travel.arrives_at = row[1]
		var server_ms: int = row[2]
		var want: float = row[3]
		assert_almost_eq(travel.progress(server_ms), want, 0.0001, "row %s" % [row])


## A message counts as delivered from delivery time 0 on; -1, the unset value, does not.
func test_message_delivered_boundary() -> void:
	var message := GameView.Message.new()
	assert_false(message.is_delivered(), "unset")
	message.delivered_at = 0
	assert_true(message.is_delivered(), "delivered at time 0")


## A deposit's kind must be text. A space may have no deposit, so a missing entry is not an error.
func test_rejects_a_deposit_whose_kind_is_not_text() -> void:
	for bad: Variant in [null, 5, true, [], { }]:
		var body := _golden()
		var map: Dictionary = body["map"]
		var deposits: Dictionary = map["deposits"]
		deposits["0,0"] = bad
		assert_null(GameView.parse(body), "kind %s" % str(bad))
	var without := _golden()
	var map_dict: Dictionary = without["map"]
	map_dict["deposits"] = { }
	assert_not_null(GameView.parse(without), "no deposits at all")


## Every space listed must have its terrain; a space without one rejects the body.
func test_rejects_a_space_without_terrain() -> void:
	if not _golden_shape_ok():
		return
	var body := _golden()
	var map: Dictionary = body["map"]
	var spaces: Array = map["spaces"]
	var terrain: Dictionary = map["terrain"]
	spaces.append("extra")
	assert_null(GameView.parse(body))
	terrain["extra"] = "open"
	assert_not_null(GameView.parse(body))


## An intel level moves in a straight line from the view's level at the view's time to full (rising)
## or empty (draining) at changesAt, never beyond either end, is rounded down, and stays put while a
## Scout holds it full (no changesAt).
func test_intel_level_between_polls() -> void:
	var rows: Array[Array] = [
		# level, rising, changes_at, server time, want (the view's time is 1000)
		[200000, true, 5000, 500, 200000],
		[200000, true, 5000, 1000, 200000],
		[200000, true, 5000, 3000, 600000],
		[200000, true, 5000, 4999, 999800],
		[200000, true, 5000, 5000, 1000000],
		[200000, true, 5000, 9000, 1000000],
		[900000, false, 4000, 1000, 900000],
		[900000, false, 4000, 2000, 600000],
		[900000, false, 4000, 4000, 0],
		[900000, false, 4000, 9000, 0],
		[1000000, false, 1000001, 1001, 999998],
		[1000000, true, -1, 999999, 1000000],
		[300000, true, 1000, 1000, 1000000],
		[300000, false, 500, 1000, 0],
	]
	for row: Array in rows:
		var entry := GameView.Intel.new()
		entry.level = row[0]
		entry.rising = row[1]
		entry.changes_at = row[2]
		var at: int = row[3]
		assert_eq(entry.level_at(at, 1000), row[4], "row %s" % [row])


## The seat fields are copied into the view (#304): frozen seats, each open vote's tally and the
## seat's own yes, the host flag and the invite code, "" when the server sends null.
func test_seat_fields() -> void:
	if not _golden_shape_ok():
		return
	var body := _golden()
	body["frozenSeats"] = [{ "seat": 3, "reason": "vote" }]
	body["kickVotes"] = [{ "voteId": "v9", "target": 4, "yes": 1, "needed": 2, "youVoted": true }]
	body["isHost"] = true
	body["inviteCode"] = "ABCD-EFGH"
	var view := GameView.parse(body)
	assert_not_null(view)
	if view == null:
		return
	var frozen := view.frozen_seats[0]
	assert_eq([view.frozen_seats.size(), frozen.seat, frozen.reason], [1, 3, "vote"])
	var vote := view.kick_votes[0]
	var read: Array = [vote.vote_id, vote.target, vote.yes, vote.needed, vote.you_voted]
	assert_eq(read, ["v9", 4, 1, 2, true])
	assert_eq([view.is_host, view.invite_code], [true, "ABCD-EFGH"])
	body["inviteCode"] = null
	body["isHost"] = false
	var guest := GameView.parse(body)
	assert_eq([guest.is_host, guest.invite_code], [false, ""])
