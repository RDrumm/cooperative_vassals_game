extends GutTest
## Covers the boundaries of GameView.parse as tables: every field it checks is rejected when it is
## missing or of the wrong type, optional fields accept their absence, and the checked fields are
## copied into the view. The base body is the golden server view in tests/contract/.

const GOLDEN := "res://tests/contract/view_seat0.json"
## Where the golden view's travelling own bearer is.
const OWN_TRAVEL: Array = ["units", "bearers", 1, "travel"]
const OTHER_TRAVEL: Array = ["units", "others", 0, "travel"]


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
	for travel: Array in [OWN_TRAVEL, OTHER_TRAVEL]:
		paths.append(travel + ["departedAt"])
		paths.append(travel + ["arrivesAt"])
	for key: String in ["fromSeat", "toSeat", "sentAt"]:
		paths.append(["messages", 0, key])
	paths.append(["map", "edges", 0, "length"])
	paths.append(["units", "bearers", 0, "slot"])
	paths.append(["units", "others", 0, "seat"])
	return paths


func _strings() -> Array[Array]:
	var paths: Array[Array] = [["map", "edges", 0, "from"], ["map", "edges", 0, "to"]]
	for travel: Array in [OWN_TRAVEL, OTHER_TRAVEL]:
		for key: String in ["from", "to", "destination"]:
			paths.append(travel + [key])
	paths.append(["messages", 0, "id"])
	paths.append(["messages", 0, "body"])
	paths.append(["units", "bearers", 0, "state"])
	return paths


func _dictionaries() -> Array[Array]:
	return [["map"], ["units"], OTHER_TRAVEL]


func _arrays() -> Array[Array]:
	return [
		["messages"],
		["map", "spaces"],
		["map", "edges"],
		["units", "bearers"],
		["units", "others"],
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
		if path == ["map", "spaces"]:
			entry_values = [null, 5, true, [], { }]
		else:
			entry_values.append({ })
		for bad: Variant in entry_values:
			var body := _golden()
			var parent: Variant = _parent(body, path)
			var list: Array = parent[path.back()]
			list.append(bad)
			assert_null(GameView.parse(body), "%s gets %s" % [path, var_to_str(bad)])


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
	body["map"] = { "spaces": ["s1", "s2"], "edges": [{ "from": "s1", "to": "s2", "length": 7 }] }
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
	assert_eq(view.edges[0].length, 7.0)
	assert_eq([view.own_bearers[1].slot, view.own_bearers[1].state], [3, "returning"])
	assert_eq(view.others[0].seat, 4)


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
