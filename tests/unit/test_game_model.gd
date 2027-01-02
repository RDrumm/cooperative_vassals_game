extends GutTest
## Covers the pure client game logic: the server clock, view parsing, the idle bearer count, the
## space a bearer is in, the inbox lists, the message draft and the game list entries. The draft's
## empty recipient list is in test_message_draft.gd, and an entry with a bad `seatCount` is in
## test_game_entry.gd.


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
		"clockSpeed": 1.0,
		"clockPaused": false,
		"revision": 3,
		"seat": 0,
		"map": {
			"spaces": ["-3,0", "-2,0", "3,-3"],
			"terrain": { "-3,0": "open", "-2,0": "open", "3,-3": "open" },
			"deposits": { },
			"edges": [{ "from": "-3,0", "to": "-2,0", "road": null }],
			"damaged": [],
			"damagedPlaces": [],
			"buildAreas": [],
			"places": {
				"market": "0,0",
				"capital": ["0,0"],
				"holds": [{ "seat": 0, "space": "-3,0" }],
				"towns": [{ "seat": 0, "space": "-2,0", "reservedFor": 0, "name": "Marrowford" }],
				"roadExits": [],
			},
		},
		"losses": [],
		"supply": [],
		"towns": [],
		"requestChoices": [],
		"training": { "limit": 10, "units": [], "queue": [] },
		"upkeep": { "nextAt": null, "cost": [], "short": [], "arriving": [] },
		"wagons": { "own": [], "others": [] },
		"builds": [],
		"fights": [],
		"buildings": { "own": [], "others": [] },
		"vision": ["-3,0", "-2,0"],
		"intel": [],
		"units": {
			"own": [],
			"allies": [],
			"enemies": [],
			"bearers": [
				{ "slot": 0, "state": "at_hold", "messageId": null, "travel": null },
				{
					"slot": 1,
					"state": "outbound",
					"messageId": "m1",
					"travel": _travel_dict(["-3,0", "-2,0"], [1000, 3000], "3,-3"),
				},
			],
			"others": [{ "seat": 1, "travel": _travel_dict(["-2,0", "0,0"], [0, 4000], "-3,0") }],
			"builders": [],
			"otherBuilders": [],
		},
		"sendQueue": { "limit": 10, "items": [] },
		"frozenSeats": [], "kickVotes": [], "isHost": false, "inviteCode": null,
		"messages": [
			{ "id": "m1", "fromSeat": 0, "toSeat": 1, "body": "hi", "sentAt": 100, "deliveredAt": null },
			{ "id": "m2", "fromSeat": 0, "toSeat": 2, "body": "yo", "sentAt": 200, "deliveredAt": 900 },
			{ "id": "m3", "fromSeat": 1, "toSeat": 0, "body": "old", "sentAt": 50, "deliveredAt": 300 },
			{ "id": "m4", "fromSeat": 2, "toSeat": 0, "body": "new", "sentAt": 60, "deliveredAt": 800 },
		],
	}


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


## Every bearer waiting at the hold is counted.
func test_bearer_summary_all_at_hold() -> void:
	var view := _view_with_states(["at_hold", "at_hold", "at_hold"])
	assert_eq(BearerSummary.at_hold_count(view), 3)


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
	assert_eq(BearerSummary.at_hold_count(view), 1)


## The clock keeps the last reading and the device time it was taken at, and reads time from them,
## even when the device clock moves on.
func test_server_clock_anchor() -> void:
	var clock := ServerClock.new()
	assert_false(clock.synced)
	clock.observe(10_000, 4_000)
	assert_true(clock.synced)
	assert_eq(clock.now_ms(4_000), 10_000)
	assert_eq(clock.now_ms(7_500), 13_500)
	clock.observe(20_000, 9_000)
	assert_eq(clock.now_ms(9_000), 20_000, "each refresh re-anchors to its reading")


## At a higher speed game time moves that many times faster than the device clock between views,
## and a new reading re-anchors it.
func test_server_clock_runs_at_speed() -> void:
	var clock := ServerClock.new()
	clock.observe(10_000, 4_000, 60.0)
	assert_eq(clock.now_ms(4_000), 10_000)
	assert_eq(clock.now_ms(4_500), 10_000 + 30_000, "half a second is thirty game seconds")
	assert_eq(clock.now_ms(9_000), 10_000 + 300_000)
	clock.observe(400_000, 9_000, 0.5)
	assert_eq(clock.now_ms(11_000), 401_000, "a slower speed advances less than real time")


## While paused game time stays at the reading, however far the device clock moves.
func test_server_clock_holds_while_paused() -> void:
	var clock := ServerClock.new()
	clock.observe(10_000, 4_000, 60.0, true)
	assert_eq(clock.now_ms(4_000), 10_000)
	assert_eq(clock.now_ms(99_000), 10_000)
	clock.observe(10_000, 99_000, 60.0, false)
	assert_eq(clock.now_ms(100_000), 10_000 + 60_000, "resuming moves it again")


## A reading that carries only the time (an unchanged reply) re-anchors but keeps speed and pause,
## and a device clock that steps back never moves game time back.
func test_server_clock_time_only_reading_keeps_speed() -> void:
	var clock := ServerClock.new()
	clock.observe(10_000, 4_000, 10.0)
	clock.observe_time(50_000, 8_000)
	assert_eq(clock.now_ms(9_000), 60_000)
	assert_eq(clock.now_ms(7_000), 50_000, "no negative elapsed time")
	clock.observe(70_000, 9_000, 10.0, true)
	clock.observe_time(70_000, 12_000)
	assert_true(clock.paused)
	assert_eq(clock.now_ms(20_000), 70_000)


## Game time reads as H:MM:SS, whole seconds only, and a negative time shows as zero instead of
## negative digits.
func test_format_game_time() -> void:
	var rows := {
		-3_725_000: "0:00:00",
		-1000: "0:00:00",
		0: "0:00:00",
		999: "0:00:00",
		1000: "0:00:01",
		59_999: "0:00:59",
		60_000: "0:01:00",
		3_599_999: "0:59:59",
		3_600_000: "1:00:00",
		3_725_000: "1:02:05",
		360_000_000: "100:00:00",
	}
	for ms: int in rows:
		assert_eq(ServerClock.format_game_time(ms), rows[ms], "%d ms" % ms)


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
	assert_eq(view.own_bearers[1].travel.destination, "3,-3")
	assert_eq(view.others[0].seat, 1)
	assert_eq(view.others[0].travel.destination, "-3,0")
	assert_false(view.messages[0].is_delivered())
	assert_eq(view.messages[1].delivered_at, 900)


## A bearer is in the space it left until it arrives, then in the space it arrives at: before and
## just after departure, mid-hop, at and after arrival. It is never drawn between spaces.
func test_space_of_is_departure_space_until_arrival() -> void:
	var travel := _travel("-3,0", "-2,0", 1000, 3000)
	assert_eq(MapLayout.space_of(travel, 0), "-3,0", "before departure")
	assert_eq(MapLayout.space_of(travel, 1001), "-3,0", "just after departure")
	assert_eq(MapLayout.space_of(travel, 2000), "-3,0", "mid-hop")
	assert_eq(MapLayout.space_of(travel, 2999), "-3,0", "just before arrival")
	assert_eq(MapLayout.space_of(travel, 3000), "-2,0", "at arrival")
	assert_eq(MapLayout.space_of(travel, 9999), "-2,0", "after arrival")
	var area := _camera(Rect2(0, 0, 400, 400))
	var before := MapLayout.bearer_space_position(travel, 2000, area)
	assert_eq(before, MapLayout.center_of("-3,0", area))
	assert_eq(MapLayout.bearer_space_position(travel, 3000, area), MapLayout.center_of("-2,0", area))


## On a multi-hop route each hop is its own travel; the bearer steps from space to space and the
## space is always a node, never a point on a road.
func test_space_of_across_a_multi_hop_route() -> void:
	var hops: Array[GameView.Travel] = [
		_travel("-3,0", "-2,0", 0, 1000),
		_travel("-2,0", "-1,0", 1000, 2000),
		_travel("-1,0", "0,0", 2000, 3000),
	]
	var expected: Array[String] = ["-3,0", "-2,0", "-1,0", "0,0"]
	for time: int in [0, 500, 1000, 1500, 2000, 2500, 3000, 4000]:
		var hop: GameView.Travel = hops[mini(time / 1000, 2)]
		var want: String = expected[mini(time / 1000, 2) + (1 if time >= 3000 else 0)]
		assert_eq(MapLayout.space_of(hop, time), want, "at %d" % time)
		var area := _camera(Rect2(0, 0, 400, 400))
		var point := MapLayout.bearer_space_position(hop, time, area)
		assert_eq(point, MapLayout.center_of(want, area), "on a space at %d" % time)


func _travel(from_space: String, to_space: String, departed: int, arrives: int) -> GameView.Travel:
	var travel := GameView.Travel.new()
	travel.from_space = from_space
	travel.to_space = to_space
	travel.departed_at = departed
	travel.arrives_at = arrives
	return travel


## Received lists only this seat's delivered messages, newest delivery first; sent lists this
## seat's own messages newest first, "dispatched" until it has a `deliveredAt`.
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
	assert_eq(Inbox.sent_state(sent[1]), "dispatched")


## Delivery state comes from the message's `deliveredAt` alone (#123): a bearer already on its way
## back with a message, or one missing from the view, never makes the client show it as delivered.
func test_inbox_does_not_guess_delivery_from_bearers() -> void:
	var body := _view_body()
	var units: Dictionary = body["units"]
	var returning := _travel_dict(["-2,0", "-3,0"], [1000, 3000], "-3,0")
	var bearer := { "slot": 1, "state": "returning", "messageId": "m1", "travel": returning }
	for bearers: Array in [[bearer], []]:
		units["bearers"] = bearers
		var sent := Inbox.sent(GameView.parse(body))
		assert_eq(sent[1].id, "m1")
		assert_eq(Inbox.sent_state(sent[1]), "dispatched", "bearers: %d" % bearers.size())
		assert_eq(Inbox.sent_state(sent[0]), "delivered", "its bearer is not in the view")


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
	draft.clear_sent()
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


## A refresh that lands slightly behind the time already shown (network delay times the speed)
## does not step the clock back while it runs at the same speed; time catches up and moves on.
func test_server_clock_never_steps_back_at_same_speed() -> void:
	var clock := ServerClock.new()
	clock.observe(0, 0, 60.0)
	assert_eq(clock.now_ms(5_000), 300_000)
	clock.observe(295_000, 5_000, 60.0)
	assert_eq(clock.now_ms(5_000), 300_000, "the late reading is behind, so the shown time holds")
	assert_eq(clock.now_ms(5_050), 300_000, "and keeps holding until the new anchor catches up")
	assert_eq(clock.now_ms(6_000), 355_000, "then it runs on from the new reading")
	clock.observe_time(350_000, 6_000)
	assert_eq(clock.now_ms(6_000), 355_000, "a time-only reading is guarded the same way")


## A pause still holds at its reading even when that is behind, and a speed change re-anchors
## backward as well as forward.
func test_server_clock_guard_yields_to_pause_and_speed_change() -> void:
	var clock := ServerClock.new()
	clock.observe(0, 0, 60.0)
	clock.observe(250_000, 5_000, 60.0, true)
	assert_eq(clock.now_ms(9_000), 250_000, "pause holds at the server's reading")
	clock.observe(250_000, 9_000, 60.0, false)
	assert_eq(clock.now_ms(10_000), 310_000, "resume re-anchors")
	clock.observe(200_000, 10_000, 10.0)
	assert_eq(clock.now_ms(10_000), 200_000, "a speed change takes the new reading even if lower")
	assert_eq(clock.now_ms(11_000), 210_000)


## A camera showing the whole of a few spaces in `area`.
func _camera(area: Rect2) -> MapCamera:
	var spaces: Array[String] = ["-3,0", "-2,0", "-1,0", "0,0"]
	var camera := MapCamera.new()
	camera.setup(MapLayout.unit_bounds(spaces), area)
	return camera
