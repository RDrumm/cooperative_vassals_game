extends GutTest
## Covers the collapsible inbox on the game screen (#369): it opens collapsed, one tap on the badge
## expands and collapses it, the map takes the freed height, the badge counts messages not yet seen,
## a new message does not expand it, the state survives polls, only one of the inbox, Seats and
## Fights is open at a time (#473), and the count is right after the screen is opened again (#370).

const STORE_PATH := "user://test_inbox_collapse.json"
const SEEN_PATH := "user://test_inbox_collapse_seen.json"

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")
	DirAccess.remove_absolute(SEEN_PATH)


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")
	DirAccess.remove_absolute(SEEN_PATH)
	DirAccess.remove_absolute(SEEN_PATH + ".tmp")


func _message(id: String) -> Dictionary:
	return { "id": id, "fromSeat": 1, "toSeat": 0, "body": "hi " + id, "sentAt": 1, "deliveredAt": 2 }


func _view(revision: int, messages: Array) -> ApiResult:
	return ApiResult.success(
		200,
		{
			"serverTime": 1000,
			"clockSpeed": 1.0,
			"clockPaused": false,
			"revision": revision,
			"seat": 0,
			"map": {
				"spaces": ["-3,0", "3,-3"],
				"terrain": { "-3,0": "open", "3,-3": "open" },
				"deposits": { },
				"edges": [],
				"damaged": [],
				"damagedPlaces": [],
				"buildAreas": [],
				"places": { "market": "", "capital": [], "holds": [], "towns": [], "roadExits": [] },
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
			"sendQueue": { "limit": 10, "items": [] },
			"frozenSeats": [], "kickVotes": [], "isHost": false, "inviteCode": null,
			"messages": messages,
		},
	)


func _open(api: FakeApiClient, seen: InboxSeen = InboxSeen.new()) -> GameScreen:
	var session := Session.new(api, _store)
	session.load_saved()
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 2
	var screen := GameScreen.new()
	screen.service = GameService.new(session)
	screen.entry = entry
	screen.inbox_seen = seen
	add_child_autofree(screen)
	await wait_process_frames(3)
	return screen


func _badge(screen: GameScreen) -> Button:
	return screen.find_child("InboxToggle", true, false) as Button


func _header_button(screen: GameScreen, text: String) -> Button:
	for node in screen.find_children("*", "Button", true, false):
		var button: Button = node as Button
		if button != null and button.text == text:
			return button
	return null


func _seats_panel(screen: GameScreen) -> SeatsPanel:
	return screen.find_children("*", "SeatsPanel", true, false)[0]


func _map_height(screen: GameScreen) -> float:
	var map: MapView = screen.find_children("*", "MapView", true, false)[0]
	return map.size.y


## The screen opens collapsed; one press of the badge expands the inbox and one more collapses it.
func test_opens_collapsed_and_one_press_expands() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1, []))
	var screen := await _open(api)
	assert_true(screen.is_inbox_collapsed())
	_badge(screen).pressed.emit()
	assert_false(screen.is_inbox_collapsed())
	_badge(screen).pressed.emit()
	assert_true(screen.is_inbox_collapsed())


## Collapsing hides the message lists and the map becomes taller; expanding gives the height back.
func test_collapsing_gives_the_map_the_freed_space() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1, []))
	var screen := await _open(api)
	var collapsed_height := _map_height(screen)
	screen.set_inbox_collapsed(false)
	await wait_process_frames(2)
	assert_lt(_map_height(screen), collapsed_height, "the lists take height from the map")
	screen.set_inbox_collapsed(true)
	await wait_process_frames(2)
	assert_almost_eq(_map_height(screen), collapsed_height, 0.5)


## The badge floats in the map's top-left corner and is at least touch sized.
func test_badge_sits_in_the_maps_top_left_and_is_touch_sized() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1, []))
	var screen := await _open(api)
	var badge := _badge(screen)
	assert_lt(badge.position.x, 20.0)
	assert_lt(badge.position.y, 20.0)
	assert_gte(badge.custom_minimum_size.y, TouchLayout.MIN_TOUCH_SIZE)


## Collapsed, the badge counts messages not seen yet, those there at opening included; a new message
## raises it without expanding the inbox, and expanding clears it.
func test_collapsed_badge_counts_unseen_and_new_message_does_not_expand() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1, [_message("m1")]))
	var screen := await _open(api)
	assert_eq(_badge(screen).text, "Inbox (1 new)", "m1 is unseen until the inbox is opened")
	screen.set_inbox_collapsed(false)
	assert_eq(_badge(screen).text, GameScreen.INBOX_HIDE_TEXT)
	screen.set_inbox_collapsed(true)
	assert_eq(_badge(screen).text, "Inbox", "m1 was seen while the inbox was open")
	api.queue(_view(2, [_message("m1"), _message("m2"), _message("m3")]))
	screen.refresh_now()
	await wait_process_frames(2)
	assert_true(screen.is_inbox_collapsed(), "a new message never expands the inbox")
	assert_eq(_badge(screen).text, "Inbox (2 new)")
	screen.set_inbox_collapsed(false)
	screen.set_inbox_collapsed(true)
	assert_eq(_badge(screen).text, "Inbox")


## A message that arrives while the inbox is collapsed counts as unseen.
func test_message_arriving_while_collapsed_counts() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1, []))
	var screen := await _open(api)
	screen.set_inbox_collapsed(true)
	api.queue(_view(2, [_message("m1")]))
	screen.refresh_now()
	await wait_process_frames(2)
	assert_eq(_badge(screen).text, "Inbox (1 new)")


## The collapsed state stays through further polls.
func test_state_is_kept_across_polls() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1, []))
	var screen := await _open(api)
	screen.set_inbox_collapsed(true)
	api.queue(_view(2, []))
	screen.refresh_now()
	await wait_process_frames(2)
	assert_true(screen.is_inbox_collapsed())


## Pressing Seats over a collapsed inbox shows the panel without opening the inbox, and closing it
## gives the map its height back.
func test_seats_does_not_open_the_inbox() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1, [_message("m1")]))
	var screen := await _open(api)
	var height := _map_height(screen)
	var seats := _header_button(screen, GameScreen.SEATS_TEXT)
	seats.button_pressed = true
	await wait_process_frames(2)
	assert_true(screen.is_inbox_collapsed())
	assert_true(_seats_panel(screen).is_visible_in_tree())
	assert_lt(_map_height(screen), height, "the panel takes its room from the map")
	assert_eq(_badge(screen).text, "Inbox (1 new)", "the message was not seen")
	seats.button_pressed = false
	await wait_process_frames(2)
	assert_true(screen.is_inbox_collapsed())
	assert_false(_seats_panel(screen).is_visible_in_tree())
	assert_almost_eq(_map_height(screen), height, 0.5)


## Opening Seats or Fights closes an open inbox, which stays closed when that panel is closed; a
## message arriving meanwhile is not marked seen.
func test_a_panel_closes_the_inbox_for_good() -> void:
	for text: String in [GameScreen.SEATS_TEXT, GameScreen.FIGHTS_TEXT]:
		var api := FakeApiClient.new()
		api.queue(_view(1, []))
		var screen := await _open(api)
		var height := _map_height(screen)
		screen.set_inbox_collapsed(false)
		var button := _header_button(screen, text)
		if text == GameScreen.FIGHTS_TEXT:
			api.queue(ApiResult.failure(503, "game_busy", "Busy."))
		button.button_pressed = true
		assert_true(screen.is_inbox_collapsed(), text)
		assert_eq(_badge(screen).text, "Inbox", text)
		await wait_process_frames(2)
		api.queue(_view(2, [_message("m1")]))
		screen.refresh_now()
		await wait_process_frames(2)
		assert_eq(_badge(screen).text, "Inbox (1 new)", text)
		button.button_pressed = false
		await wait_process_frames(2)
		assert_true(screen.is_inbox_collapsed(), text)
		assert_almost_eq(_map_height(screen), height, 0.5, text)
		screen.free()


## The inbox button over an open Seats panel closes it and shows the messages, which are then seen.
func test_the_inbox_button_over_seats_closes_seats() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1, [_message("m1")]))
	var screen := await _open(api)
	var seats := _header_button(screen, GameScreen.SEATS_TEXT)
	seats.button_pressed = true
	_badge(screen).pressed.emit()
	assert_false(screen.is_inbox_collapsed())
	assert_false(seats.button_pressed)
	assert_false(_seats_panel(screen).is_visible_in_tree())
	_badge(screen).pressed.emit()
	assert_eq(_badge(screen).text, "Inbox")


## A screen opened again shows the saved count before the inbox is opened; opening the inbox clears
## it, and the next screen then shows none.
func test_badge_count_survives_a_reopen_until_the_inbox_is_opened() -> void:
	var messages := [_message("m1"), _message("m2")]
	var api := FakeApiClient.new()
	api.queue(_view(1, messages))
	var first := await _open(api, InboxSeen.new(SEEN_PATH, "acc-1", "g1"))
	assert_eq(_badge(first).text, "Inbox (2 new)")
	first.free()
	api.queue(_view(1, messages))
	var second := await _open(api, InboxSeen.new(SEEN_PATH, "acc-1", "g1"))
	assert_eq(_badge(second).text, "Inbox (2 new)", "leaving without opening it marks nothing")
	_badge(second).pressed.emit()
	_badge(second).pressed.emit()
	assert_eq(_badge(second).text, "Inbox")
	second.free()
	api.queue(_view(1, messages))
	var third := await _open(api, InboxSeen.new(SEEN_PATH, "acc-1", "g1"))
	assert_eq(_badge(third).text, "Inbox")
