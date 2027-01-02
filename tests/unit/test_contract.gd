extends GutTest
## Covers the golden contract fixtures in tests/contract/, which the server test
## (server/test/contract.test.ts) produces from the real server code: the client parsers
## (GameView.parse, GameEntry.parse_list, ApiResult.from_response, GameService.fetch_view and the
## view poller) read the real response shapes, and the client's duplicated constants and rules (the
## map space ids and their hexes, the refresh bounds, the name length, control and trimmed
## characters, the push channel id, tap type and device platform, the full intel level and the
## unit kinds) equal the server's. Never edit the JSON by hand; regenerate it with
## `cd server && UPDATE_CONTRACT=1 npm test` and review this test when it changes.

const STORE_PATH := "user://test_contract.json"
const DIR := "res://tests/contract/"

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


## Loads one golden file as a Dictionary (fails the test and returns an empty one if unreadable).
func _golden(file_name: String) -> Dictionary:
	var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(DIR + file_name))
	if not parsed is Dictionary:
		fail_test("%s is missing or not a JSON object" % file_name)
		return { }
	var body: Dictionary = parsed
	return body


## The golden claim preview (#505) is read: its town, cost and route, and that no Wagon is on
## its way.
func _assert_claim_preview() -> void:
	var preview := ClaimPreview.parse(_golden("claim_preview.json"))
	assert_not_null(preview)
	assert_eq([preview.space, preview.on_its_way], ["c1", false])
	assert_eq(SupplyPanel.cargo_text(preview.cost), "Food 10, Wood 30")
	assert_eq(preview.route, ["A_hold", "a1", "a2", "hub", "c1"] as Array[String])


## The golden views carry each seat's own upkeep (#509): when it is, what it costs, what the supply
## lacks and what Wagons bring in time, and seat 0's disbanded Scout with the goods that ran short.
## Seat 1 is sent its own numbers and no disbanding of another seat.
func _assert_upkeep() -> void:
	var seen := GameView.parse(_golden("view_seat0.json"))
	assert_not_null(seen)
	var upkeep := seen.upkeep
	assert_eq(upkeep.next_at, 86400000)
	assert_eq(SupplyPanel.cargo_text(upkeep.cost), "Gold 3, Food 4")
	assert_eq(SupplyPanel.cargo_text(upkeep.short), "Food 4")
	assert_eq(SupplyPanel.cargo_text(upkeep.arriving), "Food 7")
	var disbanded := seen.losses.filter(
		func(loss: GameView.Loss) -> bool: return not loss.missing.is_empty()
	)
	assert_eq(disbanded.size(), 1)
	var scout: GameView.Loss = disbanded[0]
	assert_eq([scout.kind, scout.space, scout.lost_at], ["scout", "3,-3", 4600])
	assert_eq(scout.missing, ["food"] as Array[String])
	var second := GameView.parse(_golden("view_seat1.json"))
	assert_not_null(second)
	assert_eq(SupplyPanel.cargo_text(second.upkeep.cost), "Gold 2, Food 3")
	assert_eq(SupplyPanel.cargo_text(second.upkeep.short), "Food 3")
	assert_true(second.upkeep.arriving.is_empty())
	for loss in second.losses:
		assert_true(loss.missing.is_empty())


## The code points in golden [first, last] ranges, without U+0000, which a String cannot hold.
func _code_points(ranges: Array) -> Array[int]:
	var codes: Array[int] = []
	for span: Array in ranges:
		for code in range(int(span[0]), int(span[1]) + 1):
			if code > 0:
				codes.append(code)
	return codes


func _service(api: ApiClient) -> GameService:
	var session := Session.new(api, _store)
	session.load_saved()
	return GameService.new(session)


func _poller(api: ApiClient) -> ViewPoller:
	return ViewPoller.new(_service(api), "g1", ServerClock.new(), func() -> int: return 0, 5.0)


## The seat 0 view (refreshIntervalMs null) parses, and every field the client relies on is read:
## envelope, map, own bearers (waiting, travelling and lost), other seats' bearers in vision, and
## only the messages seat 0 may see. The unit, intel and vision fields are in the test below.
func test_view_seat0_parses() -> void:
	var view := GameView.parse(_golden("view_seat0.json"))
	assert_not_null(view)
	assert_eq(view.server_time, 5000)
	assert_eq(view.clock_speed, 1.0)
	assert_false(view.clock_paused)
	assert_eq(view.revision, 7)
	assert_eq(view.seat, 0)
	assert_eq(view.refresh_interval_ms, -1, "null means the client default")
	assert_eq(view.spaces.size(), 9)
	assert_eq(view.edges.size(), 7)
	assert_eq(view.edges[0].from_space, "-3,0")
	assert_eq(view.edges[0].to_space, "-2,0")
	assert_eq(view.own_bearers.size(), 3)
	assert_eq(view.own_bearers[2].state, "lost")
	assert_null(view.own_bearers[2].travel)
	assert_eq(view.own_bearers[0].state, "at_hold")
	assert_null(view.own_bearers[0].travel)
	var travel := view.own_bearers[1].travel
	assert_eq(view.own_bearers[1].state, "outbound")
	assert_not_null(travel)
	assert_eq([travel.from_space, travel.to_space, travel.destination], ["-3,0", "-2,0", "3,-3"])
	assert_eq([travel.departed_at, travel.arrives_at], [1000, 3000])
	assert_eq(view.others.size(), 2, "seat 2's is in the vision of one of seat 0's units")
	assert_eq([view.others[0].seat, view.others[1].seat], [1, 2])
	assert_eq(view.others[0].travel.destination, "3,-3", "returning: route start")
	assert_eq(view.messages.size(), 3, "its own two sent messages and the one delivered to it")
	assert_eq(view.messages[0].body, "undelivered from 0 to 1")
	assert_false(view.messages[0].is_delivered())
	assert_eq(view.messages[1].delivered_at, 900)
	assert_eq([view.messages[0].bearer_killed, view.messages[2].bearer_killed], [false, true])
	# Neither the Builder nor the bearer it could not see die has a place (#444, #554).
	assert_eq([view.losses[0].kind, view.losses[0].space], ["builder", ""])
	assert_eq([view.losses[1].kind, view.losses[1].space], ["bearer", ""])
	var away := view.own_builders[3]
	var got := [away.state, away.space, away.travel, away.repair_space]
	assert_eq(got, ["away", "", null, ""])


## Seat 0's terrain, roads, vision, own units (idle and moving), allies, enemy and intel are read.
## The training (#508) is the queue limit, what a Soldier and a Scout cost and take, and the own
## queue with the unit in training first; a waiting one has no finishing time.
func test_view_seat0_map_units_and_intel() -> void:
	var view := GameView.parse(_golden("view_seat0.json"))
	assert_not_null(view)
	assert_eq([view.terrain["-1,0"], view.terrain["0,0"]], ["forest", "open"])
	var deposits: Dictionary[String, String] = { "-1,0": "stone", "0,0": "ore", "1,-1": "gold" }
	assert_eq(view.deposits, deposits)
	var damaged := view.edges[1]
	assert_eq(damaged.road_condition, 40.0)
	var seen := ["-3,0", "-2,0", "-1,0", "0,0", "1,-1", "2,-2", "3,-3", "0,1"]
	assert_eq(view.vision, seen as Array[String], "all but seat 2's hold")
	assert_eq(view.own_units.size(), 3)
	var scout := view.own_units[0]
	assert_eq([scout.kind, scout.space, scout.seat], ["scout", "3,-3", 0])
	assert_null(scout.travel)
	var soldier := view.own_units[1]
	assert_eq([soldier.kind, soldier.space, soldier.travel.destination], ["soldier", "0,0", "0,2"])
	assert_eq(view.ally_units.size(), 3)
	assert_eq([view.ally_units[0].seat, view.ally_units[0].space], [1, "-3,0"])
	assert_eq(view.enemies.size(), 1)
	assert_eq(view.enemies[0].space, "2,-2")
	assert_eq(view.intel.size(), 2)
	var full := view.intel[0]
	var expected := ["2,-2", GameView.Intel.FULL, true, -1]
	assert_eq([full.space, full.level, full.rising, full.changes_at], expected)
	var rising := view.intel[1]
	assert_eq([rising.space, rising.level, rising.changes_at], ["1,-1", 250, 3604100])
	var training := view.training
	assert_eq(training.limit, 10)
	var offers: Array[Array] = []
	for offer in training.offers:
		offers.append([offer.kind, offer.duration_ms, SupplyPanel.cargo_text(offer.cost)])
	assert_eq(
		offers,
		[
			["soldier", 14400000, "Gold 10, Food 10, Wood 5"],
			["scout", 7200000, "Gold 5, Food 5"],
		] as Array[Array],
	)
	assert_eq(training.queue.size(), 2)
	var first := training.queue[0]
	assert_eq(
		[first.id, first.kind, first.finishes_at],
		["b0000000-0000-4000-8000-000000000001", "soldier", 14405000],
	)
	assert_eq([training.queue[1].kind, training.queue[1].finishes_at], ["scout", -1])


## The seat 1 view (refreshIntervalMs a number) parses: the interval is read in milliseconds and
## the other seats' bearers are the two in the vision of seat 1's hold and unit. Its training queue
## is its own one Scout.
func test_view_seat1_parses() -> void:
	var view := GameView.parse(_golden("view_seat1.json"))
	assert_not_null(view)
	assert_eq(view.seat, 1)
	assert_eq(view.refresh_interval_ms, 1500)
	assert_eq(view.clock_speed, 60.0)
	assert_true(view.clock_paused)
	assert_eq(view.own_bearers.size(), 1, "its other bearer is out of its vision, so absent")
	assert_eq(view.others.size(), 2)
	assert_eq([view.others[0].seat, view.others[1].seat], [0, 2])
	assert_eq(view.messages.size(), 2)
	for message in view.messages:
		assert_ne(message.body, "secret from 0 to 2", "another seat's undelivered body never arrives")
	var other := view.training
	assert_eq(other.queue.size(), 1)
	assert_eq(
		[other.queue[0].id, other.queue[0].kind],
		["b0000000-0000-4000-8000-000000000003", "scout"],
	)


## The seat fields of the golden views are read (#304): the host's code, the other frozen seats and
## the open votes with only the viewer's own yes; the seat that is not host gets no code. Each view
## also carries its own upkeep (#509).
func test_view_seat_fields() -> void:
	var host := GameView.parse(_golden("view_seat0.json"))
	assert_not_null(host)
	assert_eq([host.is_host, host.invite_code], [true, "K7QM-2XPA"])
	assert_eq(host.frozen_seats.size(), 2)
	assert_eq([host.frozen_seats[0].seat, host.frozen_seats[0].reason], [1, "qa"])
	assert_eq(host.kick_votes.size(), 2)
	assert_eq([host.kick_votes[0].target, host.kick_votes[0].needed], [0, 2])
	assert_eq([host.kick_votes[1].target, host.kick_votes[1].yes], [1, 2])
	assert_eq([host.kick_votes[0].you_voted, host.kick_votes[1].you_voted], [false, true])
	var other := GameView.parse(_golden("view_seat1.json"))
	assert_not_null(other)
	assert_eq([other.is_host, other.invite_code], [false, ""])
	_assert_upkeep()
	_assert_claim_preview()


## Every freeze reason in the golden views has its own text in the seats panel (#328):
## a reason renamed on one side only would show as "is frozen".
func test_frozen_reasons_have_texts() -> void:
	var reasons: Array[String] = []
	for file: String in ["view_seat0.json", "view_seat1.json"]:
		var view := GameView.parse(_golden(file))
		assert_not_null(view)
		for entry in view.frozen_seats:
			if not reasons.has(entry.reason):
				reasons.append(entry.reason)
	reasons.sort()
	var all: Array[String] = ["inactivity", "qa", "vote"]
	assert_eq(reasons, all, "the goldens carry all three reasons")
	for reason in reasons:
		assert_true(SeatsPanel.FROZEN_TEXTS.has(reason), "no text for the freeze reason " + reason)


## The game list golden parses to the account's entry and the game it was removed from.
func test_games_list_parses() -> void:
	var entries := GameEntry.parse_list(_golden("games.json"))
	assert_eq(entries.size(), 1)
	assert_eq(entries[0].game_id, "00000000-0000-4000-8000-0000000000aa")
	assert_eq(entries[0].seat, 0)
	assert_eq(entries[0].seat_count, 3)
	var removed := GameEntry.parse_removed(_golden("games.json"))
	assert_eq(removed, ["00000000-0000-4000-8000-0000000000cc"] as Array[String])


## The message-send reply is a success body with messageId and sentAt, and the message list shape
## parses through GameView.
func test_message_shapes_parse() -> void:
	var reply := ApiResult.from_response(200, _golden("message_sent.json"))
	assert_true(reply.ok)
	assert_true(reply.body.get("messageId") is String)
	assert_true(GameView.is_num(reply.body.get("sentAt")))
	var view_body := _golden("view_seat0.json")
	var listed: Variant = JSON.parse_string(FileAccess.get_file_as_string(DIR + "messages_seat0.json"))
	assert_true(listed is Array)
	view_body["messages"] = listed
	var view := GameView.parse(view_body)
	assert_not_null(view)
	assert_eq(view.messages.size(), 1)
	assert_eq(view.messages[0].body, "hello")
	assert_eq(view.messages[0].from_seat, 0)
	assert_eq(view.messages[0].to_seat, 1)
	assert_eq(view.messages[0].sent_at, 4321)
	assert_eq(reply.body.get("sentAt"), 4321.0)


## The error golden (the HTTP status and body the server sent) becomes a client error carrying the
## server status, code and message.
func test_error_body_becomes_failure() -> void:
	var golden := _golden("error_not_found.json")
	var body: Dictionary = golden["body"]
	var result := ApiResult.from_response(int(golden["status"]), body)
	assert_eq(result.status, 404)
	assert_false(result.ok)
	assert_eq(result.kind, ApiResult.KIND_CLIENT_ERROR)
	assert_eq(result.error_code, "game_not_found")
	assert_eq(result.error_message, "That game does not exist.")


## The unchanged golden, asked for at its own revision, is read as unchanged with the server clock;
## the poller then keeps its held view and counts the answer as accepted.
func test_unchanged_reply_is_handled() -> void:
	var unchanged := _golden("view_unchanged.json")
	var revision := int(unchanged["revision"])
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(200, unchanged))
	var answer := await _service(api).fetch_view("g1", revision)
	assert_true(answer["unchanged"])
	assert_eq(revision, 1)
	assert_eq(answer["server_time"], 12345)
	var held := _golden("view_seat0.json")
	held["revision"] = revision
	var api2 := FakeApiClient.new()
	api2.queue(ApiResult.success(200, held))
	api2.queue(ApiResult.success(200, unchanged))
	var poller := _poller(api2)
	watch_signals(poller)
	await poller.refresh()
	var kept := poller.view
	await poller.refresh()
	assert_same(poller.view, kept)
	assert_signal_not_emitted(poller, "refresh_failed")
	assert_signal_emit_count(poller, "refresh_accepted", 2)


## The poller follows the refreshIntervalMs of the golden views: the default for the null one
## (seat 0) and 1.5 seconds for seat 1.
func test_poller_interval_from_golden_views() -> void:
	var expected := { "view_seat0.json": 5.0, "view_seat1.json": 1.5 }
	for file_name: String in expected:
		var api := FakeApiClient.new()
		api.queue(ApiResult.success(200, _golden(file_name)))
		var poller := _poller(api)
		await poller.refresh()
		assert_eq(poller.current_interval(), expected[file_name], file_name)


## The client reads every space id of the golden map as a hex ("q,r"), every road joins two hexes
## that share a side, and the places (market, capital, holds, towns) are spaces of the map: the
## server's output and the client's reading of it agree.
func test_golden_map_is_readable_as_hexes() -> void:
	var view := GameView.parse(_golden("view_seat0.json"))
	for space in view.spaces:
		assert_true(MapLayout.has_space(space), "%s is a hex id" % space)
		assert_eq(MapLayout.space_of_hex(MapLayout.hex_of(space)), space, "%s round trips" % space)
	# The view lists only edges with a road, so each must join two hexes that share a side.
	assert_gt(view.edges.size(), 0)
	for edge in view.edges:
		var label := "%s-%s" % [edge.from_space, edge.to_space]
		var from_hex := MapLayout.hex_of(edge.from_space)
		var to_hex := MapLayout.hex_of(edge.to_space)
		assert_true(HexSides.share(from_hex, to_hex), label)
	assert_true(view.market in view.spaces, "the market is a space")
	assert_gt(view.capital.size(), 0)
	for space in view.capital:
		assert_true(space in view.spaces, "capital %s" % space)
	assert_eq(view.holds.size(), 3)
	for seat: int in view.holds:
		assert_true(view.holds[seat] in view.spaces, "hold of seat %d" % seat)
	assert_gt(view.towns.size(), 0)
	for space: String in view.towns:
		assert_true(space in view.spaces, "town %s" % space)
	# Every town is named, the unclaimed one too (#457).
	var names := { "-2,0": "Marrowford", "-1,0": "Cinderwick", "2,-2": "Thistlecombe" }
	for space: String in names:
		assert_eq(view.town_names[space], names[space], space)
		assert_eq(MapMarkers.place_name(view, space), names[space], space)
	assert_eq(view.town_names.size(), view.towns.size())
	# Two starting towns of seat 0, and one unclaimed outer town that only seat 1 may claim.
	assert_eq(view.towns.values().count(0), 2)
	assert_eq(view.towns.values().count(GameView.UNCLAIMED), 1)
	for space: String in view.towns:
		var owner := view.towns[space]
		assert_eq(view.town_reserved[space], 1 if owner == GameView.UNCLAIMED else owner, space)


## Every seat is sent the same places, so each can mark every hold and town and centre on its own.
func test_places_are_the_same_in_every_seat_view() -> void:
	var first := GameView.parse(_golden("view_seat0.json"))
	var second := GameView.parse(_golden("view_seat1.json"))
	assert_eq(first.market, second.market)
	assert_eq(first.capital, second.capital)
	assert_eq(first.holds, second.holds)
	assert_eq(first.towns, second.towns)
	assert_eq(first.town_names, second.town_names, "every seat reads the same names")
	assert_gt(first.road_exits.size(), 0, "the road exits are read")
	assert_eq(first.road_exits, second.road_exits)
	assert_eq(first.hold_of(0), "-3,0")
	assert_eq(second.hold_of(1), "3,-3")
	assert_eq(second.hold_of(9), "", "no hold for an unknown seat")


## The client refresh bounds equal the range the server accepts (taken from the golden limits).
func test_refresh_bounds_match_server() -> void:
	var limits := _golden("limits.json")
	assert_eq(ClientConfig.MIN_REFRESH_SEC, float(limits["minRefreshSec"]))
	assert_eq(ClientConfig.MAX_REFRESH_SEC, float(limits["maxRefreshSec"]))


## The client's full intel level equals the server's (taken from the golden world constants).
func test_full_intel_level_matches_server() -> void:
	assert_eq(GameView.Intel.FULL, int(_golden("world_constants.json")["fullIntel"]))


## The unit kinds the client has a map name for, and the building it offers on each deposit mark,
## are exactly the server's, so one added, renamed or removed on one side only fails here.
func test_kind_tables_match_server() -> void:
	var client_kinds: Array = MapMarkers.KIND_NAMES.keys()
	var server_kinds: Array = _golden("world_constants.json")["unitKinds"]
	client_kinds.sort()
	server_kinds.sort()
	assert_eq(client_kinds, server_kinds)
	var golden: Dictionary = _golden("world_constants.json")["markBuildings"]
	var marks: Dictionary = BuildingState.MARK_KINDS
	assert_eq(marks.size(), golden.size())
	for mark: String in golden:
		assert_eq(str(marks.get(mark, "")), str(golden[mark]), mark)


## The client's name length limit, refused control characters and trimmed characters equal the
## server's. Every code point a Godot String can hold is tried inside a name and around one (not
## U+0000 or surrogates).
func test_name_rules_match_server() -> void:
	var golden := _golden("name_rules.json")
	var max_length := int(golden["maxLength"])
	assert_eq(NameRules.MAX_LENGTH, max_length)
	assert_ne(NameRules.normalize("a".repeat(max_length)), "")
	assert_eq(NameRules.normalize("a".repeat(max_length + 1)), "")
	var client_refused: Array[int] = []
	var client_trimmed: Array[int] = []
	for code in range(1, 0x110000):
		if code >= 0xd800 and code <= 0xdfff:
			continue
		var character := String.chr(code)
		if NameRules.normalize("a%sa" % character).is_empty():
			client_refused.append(code)
		if NameRules.normalize("%sa%s" % [character, character]) == "a":
			client_trimmed.append(code)
	assert_eq(client_refused, _code_points(golden["refusedInside"]), "refused inside a name")
	assert_eq(client_trimmed, _code_points(golden["trimmed"]), "trimmed from a name")


## The client's notification channel id and tap type equal the ones in the server's push, and the
## server's tap data opens its game.
func test_push_constants_match_server() -> void:
	var golden := _golden("push.json")
	var data: Dictionary = golden["data"]
	assert_eq(PushService.CHANNEL_ID, golden["channelId"])
	assert_eq(PushTap.TYPE_MESSAGE_RECEIVED, data["type"])
	assert_eq(PushTap.game_id_from(data), "00000000-0000-4000-8000-0000000000aa")


## The platform the client registers its device with is the one the server accepts and stores.
func test_device_platform_matches_server() -> void:
	assert_eq(DeviceRegistration.PLATFORM, _golden("device.json")["platform"])
