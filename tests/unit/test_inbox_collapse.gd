extends GutTest
## Covers the collapsible inbox on the game screen (#369): it opens collapsed, one tap on the badge
## expands and collapses it, the map takes the freed height, the badge counts messages not yet seen,
## a new message does not expand it, the state survives polls, Seats expands it, and the count is
## right after the screen is opened again (#370).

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
				"edges": [],
				"damaged": [],
				"places": { "market": "", "capital": [], "holds": [], "towns": [], "roadExits": [] },
			},
			"units": { "own": [], "allies": [], "enemies": [], "bearers": [], "others": [] },
			"losses": [],
			"vision": [],
			"intel": [],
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


## Pressing Seats while the inbox is collapsed expands it so the panel can be seen.
func test_seats_button_expands_a_collapsed_inbox() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1, []))
	var screen := await _open(api)
	screen.set_inbox_collapsed(true)
	for node in screen.find_children("*", "Button", true, false):
		var button: Button = node as Button
		if button != null and button.text == GameScreen.SEATS_TEXT:
			button.button_pressed = true
	assert_false(screen.is_inbox_collapsed())


## While the Seats panel hides the lists, messages do not count as seen: collapsing from there keeps
## the count, and the Seats button is released so it does not stay pressed over a hidden panel.
func test_seats_open_does_not_mark_seen_and_collapse_releases_seats() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1, []))
	var screen := await _open(api)
	var seats: Button = null
	for node in screen.find_children("*", "Button", true, false):
		var button: Button = node as Button
		if button != null and button.text == GameScreen.SEATS_TEXT:
			seats = button
	seats.button_pressed = true
	api.queue(_view(2, [_message("m1"), _message("m2")]))
	screen.refresh_now()
	await wait_process_frames(2)
	_badge(screen).pressed.emit()
	assert_true(screen.is_inbox_collapsed())
	assert_false(seats.button_pressed, "collapsing releases Seats")
	assert_eq(_badge(screen).text, "Inbox (2 new)", "messages hidden by Seats were not seen")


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
