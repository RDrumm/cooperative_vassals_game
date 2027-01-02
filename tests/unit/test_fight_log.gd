extends GutTest
## Covers the combat log in the client (#417) against the fake API client: reading the golden
## `tests/contract/fights.json` of the server, refusing a malformed
## answer, what the list and its rounds say, and the game screen's "Fights" view: asked for when
## opened, one panel at a time, a failed or late answer.

const STORE_PATH := "user://test_fight_log.json"

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _round(extra: Dictionary = { }) -> Dictionary:
	var body := {
		"at": 3_600_000,
		"soldiers": 2,
		"hits": 1,
		"struck": null,
		"raiderDestroyed": false,
		"attacker": "soldiers",
		"penalties": [],
		"bonus": 0,
	}
	body.merge(extra, true)
	return body


func _fight(rounds: Array) -> Dictionary:
	return {
		"id": "f1",
		"space": "a2",
		"startedAt": 3_600_000,
		"endedAt": 7_200_000,
		"raidersDestroyed": 1,
		"soldiersLost": 2,
		"soldiersWounded": 3,
		"rounds": rounds,
	}


func _log_body(fights: Array) -> Dictionary:
	return { "serverTime": 1000, "seat": 0, "fights": fights }


func _view_result() -> ApiResult:
	return ApiResult.success(
		200,
		{
			"serverTime": 1000,
			"clockSpeed": 1.0,
			"clockPaused": false,
			"revision": 1,
			"seat": 0,
			"map": {
				"spaces": [],
				"terrain": { },
				"deposits": { },
				"edges": [],
				"damaged": [],
				"damagedPlaces": [],
				"buildAreas": [],
				"places": {
					"market": "a2",
					"capital": [],
					"holds": [],
					"towns": [],
					"roadExits": [],
				},
			},
			"units": {
				"own": [], "allies": [], "enemies": [],
				"bearers": [], "others": [],
				"builders": [], "otherBuilders": [],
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
			"vision": [],
			"intel": [],
			"messages": [],
			"sendQueue": { "limit": 10, "items": [] },
			"frozenSeats": [],
			"kickVotes": [],
			"isHost": false,
			"inviteCode": null,
		},
	)


func _open_screen(api: ApiClient) -> GameScreen:
	var session := Session.new(api, _store)
	session.load_saved()
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 4
	var screen := GameScreen.new()
	screen.service = GameService.new(session)
	screen.entry = entry
	add_child_autofree(screen)
	await wait_process_frames(3)
	return screen


func _button(node: Node, text: String) -> Button:
	for child in node.find_children("*", "Button", true, false):
		var button: Button = child as Button
		if button != null and button.text.begins_with(text):
			return button
	return null


func _shown(node: Node) -> String:
	var texts: Array[String] = []
	for child in node.find_children("*", "Label", true, false):
		var label: Label = child as Label
		if label != null and label.is_visible_in_tree():
			texts.append(label.text)
	return "\n".join(texts)


## The server's golden log parses: the newest fight first, and in the older one each round's rolls,
## who was struck (seat 0's own or another seat's) and the raider's end.
func test_the_golden_log_parses() -> void:
	var text := FileAccess.get_file_as_string("res://tests/contract/fights.json")
	var body: Dictionary = JSON.parse_string(text)
	var fight_log := FightLog.parse(body)
	assert_not_null(fight_log)
	assert_eq(fight_log.seat, 0)
	assert_eq(fight_log.server_time, 20_000_000)
	assert_eq(fight_log.fights.size(), 2)
	var older := fight_log.fights[1]
	assert_eq(older.space, "2,-2")
	assert_eq(older.ended_at, 10_800_000)
	assert_eq(older.raiders_destroyed, 1)
	assert_eq(older.soldiers_lost, 1)
	assert_eq(older.rounds.size(), 3)
	assert_eq(older.rounds[1].struck_seat, 2)
	assert_true(older.rounds[1].struck_destroyed)
	assert_true(older.rounds[2].raider_destroyed)
	assert_eq(fight_log.fights[0].rounds[0].struck_seat, -1, "a miss")


## A body with a missing or wrong field anywhere, down to a round's struck entry, is refused whole.
func test_a_malformed_answer_is_refused() -> void:
	assert_not_null(FightLog.parse(_log_body([_fight([_round()])])))
	assert_null(FightLog.parse({ "seat": 0 }))
	var no_time := _log_body([_fight([_round()])])
	no_time.erase("serverTime")
	assert_null(FightLog.parse(no_time), "only serverTime is missing")
	assert_null(FightLog.parse(_log_body([{ "id": "f1" }])))
	var no_struck := _round()
	no_struck.erase("struck")
	assert_null(FightLog.parse(_log_body([_fight([no_struck])])))
	assert_null(FightLog.parse(_log_body([_fight([_round({ "struck": { "seat": 1 } })])])))


## The entry says where, how long ago and how it ended (#456); a round says the seat's rolls, whose
## Soldier was
## hit and what became of it.
func test_what_an_entry_and_a_round_say() -> void:
	var fight_log := FightLog.parse(
		_log_body(
			[
				_fight(
					[
						_round(),
						_round({ "struck": { "seat": 0, "destroyed": false } }),
						_round({ "struck": { "seat": 2, "destroyed": true }, "raiderDestroyed": true }),
					],
				),
			],
		),
	)
	var fight := fight_log.fights[0]
	var summary := FightsPanel.summary_text(null, fight, 7_200_000 + 5 * 60_000)
	assert_string_contains(summary, "a2, 5 min ago")
	assert_false(summary.contains("game time"))
	assert_string_contains(summary, "Raiders destroyed: 1.")
	assert_string_contains(summary, "lost: 2, wounded: 3.")
	assert_string_contains(FightsPanel.round_text(0, fight.rounds[0]), "rolling: 2, hits: 1.")
	assert_string_contains(FightsPanel.round_text(0, fight.rounds[0]), "The raider missed.")
	assert_string_contains(
		FightsPanel.round_text(0, fight.rounds[1]),
		"hit your Soldier, which was wounded.",
	)
	var last := FightsPanel.round_text(0, fight.rounds[2])
	assert_string_contains(last, "%s's Soldier, which fell." % GameEntry.seat_label(2))
	assert_string_contains(last, "The raider was destroyed.")


## Opening "Fights" asks the server, lists the fight by its place name, and a press on it shows and
## then hides its rounds; the message lists close and do not come back by themselves.
func test_the_fights_button_lists_fights_and_opens_rounds() -> void:
	var api := FakeApiClient.new()
	api.queue(_view_result())
	var screen := await _open_screen(api)
	api.queue(ApiResult.success(200, _log_body([_fight([_round()])])))
	screen.set_inbox_collapsed(false)
	var toggle := _button(screen, GameScreen.FIGHTS_TEXT)
	toggle.button_pressed = true
	await wait_process_frames(2)
	assert_eq(str(api.calls.back()["path"]), "/games/g1/fights")
	var entry := _button(screen, "the market")
	assert_not_null(entry)
	assert_false(_shown(screen).contains("rolling"))
	assert_false(_shown(screen).contains("Received"))
	entry.pressed.emit()
	assert_string_contains(_shown(screen), "rolling: 2")
	_button(screen, "the market").pressed.emit()
	assert_false(_shown(screen).contains("rolling"))
	toggle.button_pressed = false
	assert_false(_shown(screen).contains("Received"))


## A fight's age reads in minutes, then hours and minutes, then whole days, rounded down (#456).
func test_format_ago() -> void:
	var rows := {
		-1000: "just now",
		59_999: "just now",
		60_000: "1 min ago",
		3_599_999: "59 min ago",
		3_600_000: "1 h ago",
		7_500_000: "2 h 5 min ago",
		86_399_999: "23 h 59 min ago",
		86_400_000: "1 day ago",
		604_800_000: "7 days ago",
	}
	for ms: int in rows:
		assert_eq(ServerClock.format_ago(1000, 1000 + ms), rows[ms], "%d ms" % ms)


## The list counts each fight's age from the time the server answered with.
func test_the_list_counts_from_the_servers_time() -> void:
	var api := FakeApiClient.new()
	api.queue(_view_result())
	var screen := await _open_screen(api)
	var body := _log_body([_fight([_round()])])
	body["serverTime"] = 7_200_000 + 3 * 3_600_000
	api.queue(ApiResult.success(200, body))
	_button(screen, GameScreen.FIGHTS_TEXT).button_pressed = true
	await wait_process_frames(2)
	assert_not_null(_button(screen, "the market, 3 h ago"))


## Opening "Fights" over a collapsed inbox shows the fights and no messages, and closing it leaves
## the inbox collapsed with the map as tall as before.
func test_fights_leaves_a_collapsed_inbox_collapsed() -> void:
	var api := FakeApiClient.new()
	api.queue(_view_result())
	var screen := await _open_screen(api)
	var map: Control = screen.find_children("*", "Control", true, false).filter(
		func(node: Node) -> bool: return node is MapView
	)[0]
	var height := map.size.y
	var toggle := _button(screen, GameScreen.FIGHTS_TEXT)
	api.queue(ApiResult.success(200, _log_body([])))
	toggle.button_pressed = true
	await wait_process_frames(2)
	assert_true(screen.is_inbox_collapsed())
	assert_string_contains(_shown(screen), FightsPanel.EMPTY_TEXT)
	assert_false(_shown(screen).contains("Received"))
	assert_lt(map.size.y, height, "the list takes its room from the map")
	toggle.button_pressed = false
	await wait_process_frames(2)
	assert_true(screen.is_inbox_collapsed())
	assert_false(_shown(screen).contains(FightsPanel.EMPTY_TEXT))
	assert_almost_eq(map.size.y, height, 0.5)


## The inbox button over an open Fights list closes the list and shows the messages.
func test_the_inbox_button_over_fights_shows_the_messages() -> void:
	var api := FakeApiClient.new()
	api.queue(_view_result())
	var screen := await _open_screen(api)
	var toggle := _button(screen, GameScreen.FIGHTS_TEXT)
	api.queue(ApiResult.success(200, _log_body([])))
	toggle.button_pressed = true
	await wait_process_frames(2)
	_button(screen, GameScreen.INBOX_SHOW_TEXT).pressed.emit()
	assert_false(toggle.button_pressed)
	assert_false(screen.is_inbox_collapsed())
	assert_string_contains(_shown(screen), "Received")


## An empty list says so, and a failed request shows the server's words.
func test_an_empty_list_and_a_failure() -> void:
	var api := FakeApiClient.new()
	api.queue(_view_result())
	var screen := await _open_screen(api)
	var toggle := _button(screen, GameScreen.FIGHTS_TEXT)
	api.queue(ApiResult.success(200, _log_body([])))
	toggle.button_pressed = true
	await wait_process_frames(2)
	assert_string_contains(_shown(screen), FightsPanel.EMPTY_TEXT)
	toggle.button_pressed = false
	api.queue(ApiResult.failure(503, "game_busy", "The game is busy. Try again."))
	toggle.button_pressed = true
	await wait_process_frames(2)
	assert_string_contains(_shown(screen), "The game is busy.")


## Only one of the Seats and Fights views is open: pressing one releases the other, and opening the
## inbox releases both.
func test_seats_and_fights_take_turns() -> void:
	var api := FakeApiClient.new()
	api.queue(_view_result())
	var screen := await _open_screen(api)
	var seats := _button(screen, GameScreen.SEATS_TEXT)
	var fights := _button(screen, GameScreen.FIGHTS_TEXT)
	seats.button_pressed = true
	api.queue(ApiResult.success(200, _log_body([])))
	fights.button_pressed = true
	await wait_process_frames(2)
	assert_false(seats.button_pressed)
	assert_false(_shown(screen).contains("open votes"))
	seats.button_pressed = true
	assert_false(fights.button_pressed)
	assert_false(_shown(screen).contains(FightsPanel.EMPTY_TEXT))
	fights.button_pressed = true
	screen.set_inbox_collapsed(false)
	assert_false(fights.button_pressed)
	assert_false(seats.button_pressed)


## An answer to an earlier opening does not replace the newer one's.
func test_a_late_answer_is_dropped() -> void:
	var api := DeferredApiClient.new()
	var screen := await _open_screen(api)
	api.answer(0, _view_result())
	await wait_process_frames(2)
	var fights := _button(screen, GameScreen.FIGHTS_TEXT)
	fights.button_pressed = true
	fights.button_pressed = false
	fights.button_pressed = true
	await wait_process_frames(2)
	api.answer(2, ApiResult.success(200, _log_body([_fight([_round()])])))
	await wait_process_frames(2)
	api.answer(1, ApiResult.success(200, _log_body([])))
	await wait_process_frames(2)
	assert_not_null(_button(screen, "the market"))
	assert_false(_shown(screen).contains(FightsPanel.EMPTY_TEXT))
