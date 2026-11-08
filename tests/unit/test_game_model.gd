extends GutTest
## Covers the pure client game logic: the server clock, view parsing, the map layout and bearer
## positions, the inbox lists, the message draft and the game list entries.

const TOLERANCE := Vector2(0.0001, 0.0001)


func _travel_dict(edge: Array[String], times: Array[int], destination: String) -> Dictionary:
	return {
		"from": edge[0],
		"to": edge[1],
		"departedAt": times[0],
		"arrivesAt": times[1],
		"destination": destination,
	}


func _view_body() -> Dictionary:
	return {
		"serverTime": 5000,
		"revision": 3,
		"seat": 0,
		"map": {
			"spaces": ["A_hold", "a1", "B_hold"],
			"edges": [{ "from": "A_hold", "to": "a1", "length": 10 }],
		},
		"units": {
			"bearers": [
				{ "slot": 0, "state": "at_hold", "messageId": null, "travel": null },
				{
					"slot": 1,
					"state": "outbound",
					"messageId": "m1",
					"travel": _travel_dict(["A_hold", "a1"], [1000, 3000], "B_hold"),
				},
			],
			"others": [{ "seat": 1, "travel": _travel_dict(["a1", "hub"], [0, 4000], "A_hold") }],
		},
		"messages": [
			{ "id": "m1", "fromSeat": 0, "toSeat": 1, "body": "hi", "sentAt": 100, "deliveredAt": null },
			{ "id": "m2", "fromSeat": 0, "toSeat": 2, "body": "yo", "sentAt": 200, "deliveredAt": 900 },
			{ "id": "m3", "fromSeat": 1, "toSeat": 0, "body": "old", "sentAt": 50, "deliveredAt": 300 },
			{ "id": "m4", "fromSeat": 2, "toSeat": 0, "body": "new", "sentAt": 60, "deliveredAt": 800 },
		],
	}


## The view's refreshIntervalMs is read when it is a number in range (500 to 60000); null,
## missing or out of range means unset (-1); any other type makes the whole body invalid.
func test_view_refresh_interval() -> void:
	var body := _view_body()
	assert_eq(GameView.parse(body).refresh_interval_ms, -1, "missing")
	body["refreshIntervalMs"] = null
	assert_eq(GameView.parse(body).refresh_interval_ms, -1, "null")
	body["refreshIntervalMs"] = 1500
	assert_eq(GameView.parse(body).refresh_interval_ms, 1500)
	body["refreshIntervalMs"] = 1500.0
	assert_eq(GameView.parse(body).refresh_interval_ms, 1500, "JSON floats count")
	for out_of_range: int in [0, 499, 60001, -5]:
		body["refreshIntervalMs"] = out_of_range
		assert_eq(GameView.parse(body).refresh_interval_ms, -1, "%d ignored" % out_of_range)
	body["refreshIntervalMs"] = "1500"
	assert_null(GameView.parse(body))


func _view_with_states(states: Array[String]) -> GameView:
	var body := _view_body()
	var bearers: Array = []
	for index in states.size():
		bearers.append({ "slot": index, "state": states[index], "messageId": null, "travel": null })
	var units: Dictionary = body["units"]
	units["bearers"] = bearers
	var view := GameView.parse(body)
	assert_not_null(view)
	return view


## With no own bearers in the view the count is zero.
func test_bearer_summary_no_bearers() -> void:
	var view := _view_with_states([])
	assert_eq(BearerSummary.at_hold_count(view), 0)
	assert_eq(BearerSummary.at_hold_text(view), "Bearers at hold: 0")


## Every bearer waiting at the hold is counted.
func test_bearer_summary_all_at_hold() -> void:
	var view := _view_with_states(["at_hold", "at_hold", "at_hold"])
	assert_eq(BearerSummary.at_hold_text(view), "Bearers at hold: 3")


## Travelling bearers (outbound or returning) are not counted, only the ones at the hold.
func test_bearer_summary_mixed() -> void:
	var view := _view_with_states(["at_hold", "outbound", "returning", "at_hold"])
	assert_eq(BearerSummary.at_hold_count(view), 2)


## Bearers outside the seat's vision are simply missing from the list; the count covers only the
## ones present and never implies a total, and other seats' bearers never count.
func test_bearer_summary_ignores_missing_and_other_seats() -> void:
	var view := GameView.parse(_view_body())
	assert_eq(view.own_bearers.size(), 2)
	assert_eq(view.others.size(), 1)
	assert_eq(BearerSummary.at_hold_text(view), "Bearers at hold: 1")


## The clock keeps the offset from the last observation and reads time through it, even when the
## device clock moves on.
func test_server_clock_offset() -> void:
	var clock := ServerClock.new()
	assert_false(clock.synced)
	clock.observe(10_000, 4_000)
	assert_true(clock.synced)
	assert_eq(clock.now_ms(4_000), 10_000)
	assert_eq(clock.now_ms(7_500), 13_500)
	clock.observe(20_000, 9_000)
	assert_eq(clock.now_ms(9_000), 20_000, "each refresh replaces the offset")
	assert_eq(ServerClock.format_game_time(3_725_000), "1:02:05")
	assert_eq(ServerClock.format_game_time(-5), "0:00:00")


## A view with no own bearers (all out of vision, M1-T5-FIX1) still parses, with an empty list.
func test_view_parse_without_own_bearers() -> void:
	var body := _view_body()
	var units: Dictionary = body["units"]
	units["bearers"] = []
	var view := GameView.parse(body)
	assert_not_null(view)
	assert_eq(view.own_bearers.size(), 0)
	assert_eq(view.others.size(), 1)


## A well-formed view parses into typed data: envelope, map, own and other bearers, messages.
func test_view_parse() -> void:
	var view := GameView.parse(_view_body())
	assert_not_null(view)
	assert_eq(view.server_time, 5000)
	assert_eq(view.revision, 3)
	assert_eq(view.seat, 0)
	assert_eq(view.spaces.size(), 3)
	assert_eq(view.edges.size(), 1)
	assert_eq(view.own_bearers.size(), 2)
	assert_null(view.own_bearers[0].travel)
	assert_eq(view.own_bearers[1].travel.destination, "B_hold")
	assert_eq(view.others[0].seat, 1)
	assert_eq(view.others[0].travel.destination, "A_hold")
	assert_false(view.messages[0].is_delivered())
	assert_eq(view.messages[1].delivered_at, 900)


## A body with a missing or mistyped part is rejected whole, so it cannot half-replace a view.
func test_view_parse_rejects_bad_bodies() -> void:
	assert_null(GameView.parse({ }))
	var missing := _view_body()
	missing.erase("units")
	assert_null(GameView.parse(missing))
	var bad_message := _view_body()
	bad_message["messages"] = [{ "id": 5 }]
	assert_null(GameView.parse(bad_message))
	var bad_travel := _view_body()
	bad_travel["units"] = { "bearers": [], "others": [{ "seat": 1, "travel": null }] }
	assert_null(GameView.parse(bad_travel))


## A bearer's position is a straight line along its edge, driven by server time and clamped to
## the edge's ends.
func test_bearer_position_follows_server_time() -> void:
	var view := GameView.parse(_view_body())
	var travel := view.own_bearers[1].travel
	var start := MapLayout.position_of("A_hold")
	var end := MapLayout.position_of("a1")
	assert_almost_eq(MapLayout.bearer_position(travel, 1000), start, TOLERANCE)
	assert_almost_eq(MapLayout.bearer_position(travel, 2000), start.lerp(end, 0.5), TOLERANCE)
	assert_almost_eq(MapLayout.bearer_position(travel, 9999), end, TOLERANCE)
	assert_almost_eq(MapLayout.bearer_position(travel, -50), start, TOLERANCE)
	assert_eq(MapLayout.to_pixels(Vector2(0.5, 0.5), Rect2(10, 20, 100, 200)), Vector2(60, 120))


## A bearer is in the space it left until it arrives, then in the space it arrives at: before and
## just after departure, mid-hop, at and after arrival. It is never drawn between spaces.
func test_space_of_is_departure_space_until_arrival() -> void:
	var travel := _travel("A_hold", "a1", 1000, 3000)
	assert_eq(MapLayout.space_of(travel, 0), "A_hold", "before departure")
	assert_eq(MapLayout.space_of(travel, 1001), "A_hold", "just after departure")
	assert_eq(MapLayout.space_of(travel, 2000), "A_hold", "mid-hop")
	assert_eq(MapLayout.space_of(travel, 2999), "A_hold", "just before arrival")
	assert_eq(MapLayout.space_of(travel, 3000), "a1", "at arrival")
	assert_eq(MapLayout.space_of(travel, 9999), "a1", "after arrival")
	assert_eq(MapLayout.bearer_space_position(travel, 2000), MapLayout.position_of("A_hold"))
	assert_eq(MapLayout.bearer_space_position(travel, 3000), MapLayout.position_of("a1"))


## On a multi-hop route each hop is its own travel; the bearer steps from space to space and the
## space is always a node, never a point on a road.
func test_space_of_across_a_multi_hop_route() -> void:
	var hops: Array[GameView.Travel] = [
		_travel("A_hold", "a1", 0, 1000),
		_travel("a1", "a2", 1000, 2000),
		_travel("a2", "hub", 2000, 3000),
	]
	var expected: Array[String] = ["A_hold", "a1", "a2", "hub"]
	for time: int in [0, 500, 1000, 1500, 2000, 2500, 3000, 4000]:
		var hop: GameView.Travel = hops[mini(time / 1000, 2)]
		var want: String = expected[mini(time / 1000, 2) + (1 if time >= 3000 else 0)]
		assert_eq(MapLayout.space_of(hop, time), want, "at %d" % time)
		var point := MapLayout.bearer_space_position(hop, time)
		assert_true(MapLayout.POSITIONS.values().has(point), "on a space at %d" % time)


func _travel(from_space: String, to_space: String, departed: int, arrives: int) -> GameView.Travel:
	var travel := GameView.Travel.new()
	travel.from_space = from_space
	travel.to_space = to_space
	travel.departed_at = departed
	travel.arrives_at = arrives
	return travel


## Seats map to their holds on the fixed map; every space of the map has a position.
func test_map_layout_holds_and_spaces() -> void:
	assert_eq(MapLayout.hold_for_seat(0), "A_hold")
	assert_eq(MapLayout.hold_for_seat(2), "C_hold")
	assert_eq(MapLayout.hold_for_seat(7), "")
	for space: String in MapLayout.HOLDS + ["a1", "a2", "hub", "b2", "b1", "c1"]:
		assert_true(MapLayout.POSITIONS.has(space), space)


## Received lists only this seat's delivered messages, newest delivery first; sent lists this
## seat's own messages newest first, "on its way" until delivered.
func test_inbox() -> void:
	var view := GameView.parse(_view_body())
	var received := Inbox.received(view)
	assert_eq(received.size(), 2)
	assert_eq(received[0].id, "m4")
	assert_eq(received[1].id, "m3")
	var sent := Inbox.sent(view)
	assert_eq(sent.size(), 2)
	assert_eq(sent[0].id, "m2")
	assert_eq(Inbox.sent_state(sent[0]), "delivered")
	assert_eq(Inbox.sent_state(sent[1]), "on its way")


## The draft keeps its text and its chosen recipient across a refresh that offers the same seats,
## and falls back to the first seat only when the chosen one disappears.
func test_message_draft_survives_refresh() -> void:
	var draft := MessageDraft.new()
	assert_false(draft.can_send())
	assert_true(draft.offer_recipients([1, 2]))
	assert_eq(draft.recipient, 1)
	draft.recipient = 2
	draft.text = "half written"
	assert_false(draft.offer_recipients([1, 2]), "same seats is no change")
	assert_eq(draft.recipient, 2)
	assert_eq(draft.text, "half written")
	assert_true(draft.can_send())
	assert_true(draft.offer_recipients([1]))
	assert_eq(draft.recipient, 1)
	assert_eq(draft.text, "half written")
	draft.text = "   "
	assert_false(draft.can_send(), "blank text cannot be sent")
	draft.text = "x"
	draft.clear_text()
	assert_eq(draft.text, "")


## The list entry offers every other seat index, labelled "Seat N".
func test_game_entry_parsing_and_recipients() -> void:
	var entries := GameEntry.parse_list(
		{
			"games": [
				{ "gameId": "g1", "seat": 1, "seatCount": 3 },
				{ "gameId": "bad" },
				"junk",
			],
		},
	)
	assert_eq(entries.size(), 1)
	assert_eq(entries[0].game_id, "g1")
	assert_eq(entries[0].recipient_seats(), [0, 2] as Array[int])
	assert_eq(GameEntry.seat_label(2), "Seat 2")
	assert_eq(GameEntry.parse_list({ }).size(), 0)


## Idempotency keys are version-4 UUIDs and differ every time.
func test_idempotency_key_format() -> void:
	var pattern := RegEx.create_from_string(
		"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
	)
	var first := IdempotencyKey.generate()
	assert_not_null(pattern.search(first), first)
	assert_ne(first, IdempotencyKey.generate())
