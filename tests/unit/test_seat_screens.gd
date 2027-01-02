extends GutTest
## Covers the seat screens against the fake API client (#304): the game screen's "Seats" view (host
## code and its copy button, frozen seats, open votes, voting yes and taking it back, starting a
## vote with a confirmation), the notice of a vote against this seat, the removed message when the
## game is gone, and the picker's removed games and invite code box.

const STORE_PATH := "user://test_seat_screens.json"

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _service(api: ApiClient) -> GameService:
	var session := Session.new(api, _store)
	session.load_saved()
	return GameService.new(session)


## A seat 0 view of a four seat game; `extra` replaces the seat fields.
func _view(revision: int, extra: Dictionary = { }) -> ApiResult:
	var body := {
		"serverTime": 1000,
		"clockSpeed": 1.0,
		"clockPaused": false,
		"revision": revision,
		"seat": 0,
		"map": {
			"spaces": [],
			"terrain": { },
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
		"messages": [],
		"sendQueue": { "limit": 10, "items": [] },
		"frozenSeats": [],
		"kickVotes": [],
		"isHost": false,
		"inviteCode": null,
	}
	body.merge(extra, true)
	return ApiResult.success(200, body)


func _vote(id: String, target: int, yes: int, voted: bool) -> Dictionary:
	return { "voteId": id, "target": target, "yes": yes, "needed": 2, "youVoted": voted }


func _open_screen(api: ApiClient) -> GameScreen:
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 4
	var screen := GameScreen.new()
	screen.service = _service(api)
	screen.entry = entry
	add_child_autofree(screen)
	await wait_process_frames(3)
	return screen


func _labels(node: Node) -> Array[String]:
	var texts: Array[String] = []
	for child in node.find_children("*", "Label", true, false):
		var label: Label = child as Label
		if label != null and label.is_visible_in_tree():
			texts.append(label.text)
	return texts


func _button(node: Node, text: String) -> Button:
	for child in node.find_children("*", "Button", true, false):
		var button: Button = child as Button
		if button != null and button.text.begins_with(text):
			return button
	return null


func _posts(api: FakeApiClient) -> Array[String]:
	var paths: Array[String] = []
	for call in api.calls:
		if call["method"] == "POST":
			paths.append(str(call["path"]))
	return paths


## The host's Seats view shows the invite code; another seat's shows none.
func test_host_sees_invite_code() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1, { "isHost": true, "inviteCode": "K7QM-2XPA" }))
	var screen := await _open_screen(api)
	assert_false(_labels(screen).has("Invite code: K7QM-2XPA"), "the view starts closed")
	_button(screen, "Seats").button_pressed = true
	assert_true(_labels(screen).has("Invite code: K7QM-2XPA"), str(_labels(screen)))
	api.queue(_view(2))
	screen.refresh_now()
	await wait_process_frames(2)
	for text in _labels(screen):
		assert_false(text.begins_with("Invite code"), text)


## "Copy code" puts the host's code on the clipboard and says so; with no code, and for another
## seat, there is no button.
func test_host_copies_invite_code() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1, { "isHost": true, "inviteCode": "K7QM-2XPA" }))
	var screen := await _open_screen(api)
	var copied: Array[String] = []
	screen.write_clipboard = func(text: String) -> void: copied.append(text)
	_button(screen, "Seats").button_pressed = true
	_button(screen, "Copy code").pressed.emit()
	assert_eq(copied, ["K7QM-2XPA"] as Array[String])
	assert_true(_labels(screen).has("Invite code copied."))
	for extra: Dictionary in [{ "isHost": true }, { }]:
		api.queue(_view(2, extra))
		screen.refresh_now()
		await wait_process_frames(2)
		assert_null(_button(screen, "Copy code"), str(extra))


## The next accepted poll clears "Invite code copied.", so it does not linger; a failed poll does
## not count, and a later vote's status stays through a poll.
func test_copy_confirmation_is_cleared_by_a_poll() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1, { "isHost": true, "inviteCode": "K7QM-2XPA" }))
	var screen := await _open_screen(api)
	screen.write_clipboard = func(_text: String) -> void: pass
	_button(screen, "Seats").button_pressed = true
	_button(screen, "Copy code").pressed.emit()
	api.queue(ApiResult.network_failure())
	screen.refresh_now()
	await wait_process_frames(2)
	assert_true(_labels(screen).has("Invite code copied."), "no poll was accepted")
	api.queue(_view(2, { "isHost": true, "inviteCode": "K7QM-2XPA" }))
	screen.refresh_now()
	await wait_process_frames(2)
	assert_false(_labels(screen).has("Invite code copied."), str(_labels(screen)))
	api.queue(ApiResult.success(200, { "voteId": "v3" }))
	api.queue(_view(3))
	await screen.start_vote(3)
	await wait_process_frames(2)
	assert_true(_labels(screen).has("Vote sent."), str(_labels(screen)))


## The Seats view lists each frozen seat with why, and a seat frozen by a later view appears.
func test_frozen_seats_are_listed() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1))
	var screen := await _open_screen(api)
	_button(screen, "Seats").button_pressed = true
	for text in _labels(screen):
		assert_false(text.contains("frozen"), text)
	var frozen := [
		{ "seat": 1, "reason": "vote" },
		{ "seat": 2, "reason": "inactivity" },
		{ "seat": 3, "reason": "qa" },
		{ "seat": 4, "reason": "something_new" },
	]
	api.queue(_view(2, { "frozenSeats": frozen }))
	screen.refresh_now()
	await wait_process_frames(2)
	var labels := _labels(screen)
	assert_true(labels.has("Seat 1 is frozen: removed by vote"), str(labels))
	assert_true(labels.has("Seat 2 is frozen: inactive too long"), str(labels))
	assert_true(labels.has("Seat 3 is frozen: removed by a tester"), str(labels))
	assert_true(labels.has("Seat 4 is frozen"), str(labels))


## "Take back yes" shows only on a vote this seat said yes to; it posts the withdraw once, and the
## next view offers "Vote yes" again.
func test_take_back_yes() -> void:
	var api := FakeApiClient.new()
	var votes := [_vote("v1", 1, 1, false), _vote("v2", 2, 1, true)]
	api.queue(_view(1, { "kickVotes": votes }))
	var screen := await _open_screen(api)
	_button(screen, "Seats").button_pressed = true
	assert_null(_button(screen, "Take back yes on Seat 1"), "not voted")
	api.queue(ApiResult.success(200, { "voteId": "v2" }))
	api.queue(_view(2, { "kickVotes": [_vote("v2", 2, 0, false)] }))
	_button(screen, "Take back yes on Seat 2").pressed.emit()
	await wait_process_frames(2)
	assert_eq(_posts(api), ["/games/g1/kick-votes/v2/withdraw"] as Array[String])
	assert_true(_labels(screen).has("Yes taken back."), str(_labels(screen)))
	assert_false(_labels(screen).has("Vote sent."))
	assert_null(_button(screen, "Take back yes on Seat 2"))
	assert_not_null(_button(screen, "Vote yes on Seat 2"))


## Open votes against other seats are listed with their tally; "Vote yes" posts once and a seat that
## has voted gets no button. The vote against this seat is a notice, not a row.
func test_open_votes_and_notice() -> void:
	var api := FakeApiClient.new()
	# The vote against this seat has its own tally, so the notice cannot read another seat's vote.
	var votes := [_vote("v0", 0, 0, false), _vote("v1", 1, 1, false), _vote("v2", 2, 1, true)]
	api.queue(_view(1, { "kickVotes": votes }))
	var screen := await _open_screen(api)
	var notice := "A vote to remove you is open: 0 of 2 yes."
	assert_true(_labels(screen).has(notice), "shown without opening Seats")
	var toggle := _button(screen, "Seats")
	assert_eq(toggle.text, "Seats (2 votes)")
	toggle.button_pressed = true
	var labels := _labels(screen)
	assert_true(labels.has("Remove Seat 1: 1 of 2 yes"), str(labels))
	assert_true(labels.has("You voted yes"))
	assert_false(labels.has("Remove Seat 0: 0 of 2 yes"))
	assert_null(_button(screen, "Vote yes on Seat 0"))
	assert_null(_button(screen, "Vote yes on Seat 2"))
	api.queue(ApiResult.success(200, { "voteId": "v1" }))
	api.queue(_view(2))
	_button(screen, "Vote yes on Seat 1").pressed.emit()
	await wait_process_frames(2)
	assert_eq(_posts(api), ["/games/g1/kick-votes/v1/yes"] as Array[String])
	assert_true(_labels(screen).has("Vote sent."))
	assert_false(_labels(screen).has(notice), "the next view has no vote left")
	assert_eq(toggle.text, "Seats")


## Starting a vote asks first: Cancel sends nothing, "Start vote" posts the seat. Frozen seats and
## seats with an open vote are not offered.
func test_start_vote_asks_first() -> void:
	var api := FakeApiClient.new()
	var extra := {
		"frozenSeats": [{ "seat": 1, "reason": "vote" }],
		"kickVotes": [_vote("v2", 2, 1, true)],
	}
	api.queue(_view(1, extra))
	var screen := await _open_screen(api)
	_button(screen, "Seats").button_pressed = true
	assert_null(_button(screen, "Vote to remove Seat 1"), "frozen")
	assert_null(_button(screen, "Vote to remove Seat 2"), "already open")
	_button(screen, "Vote to remove Seat 3").pressed.emit()
	assert_true(_labels(screen).has("Start a vote to remove Seat 3?"))
	_button(screen, "Cancel").pressed.emit()
	assert_eq(_posts(api).size(), 0)
	_button(screen, "Vote to remove Seat 3").pressed.emit()
	api.queue(ApiResult.success(200, { "voteId": "v3" }))
	api.queue(_view(2, extra))
	_button(screen, "Start vote").pressed.emit()
	await wait_process_frames(2)
	assert_eq(_posts(api), ["/games/g1/kick-votes"] as Array[String])
	var body: Dictionary = api.calls[1]["body"]
	assert_eq(body["targetSeat"], 3)


## While a vote is on its way every Seats button is off, so no second command can be pressed; the
## buttons come back once the answer is in.
func test_buttons_are_off_while_a_vote_is_sending() -> void:
	var api := DeferredApiClient.new()
	var screen := GameScreen.new()
	screen.service = _service(api)
	screen.entry = GameEntry.new()
	screen.entry.game_id = "g1"
	screen.entry.seat = 0
	screen.entry.seat_count = 4
	add_child_autofree(screen)
	await wait_process_frames(3)
	api.answer(0, _view(1, { "kickVotes": [_vote("v1", 1, 1, false)] }))
	await wait_process_frames(2)
	_button(screen, "Seats").button_pressed = true
	assert_false(_button(screen, "Vote yes on Seat 1").disabled, "on before sending")
	_button(screen, "Vote yes on Seat 1").pressed.emit()
	await wait_process_frames(2)
	assert_eq(api.calls.size(), 2, "the vote is on its way")
	for text: String in ["Vote yes on Seat 1", "Vote to remove Seat 2", "Vote to remove Seat 3"]:
		assert_true(_button(screen, text).disabled, text + " is off while sending")
	api.answer(1, ApiResult.network_failure())
	await wait_process_frames(2)
	assert_false(_button(screen, "Vote yes on Seat 1").disabled, "on again once the answer is in")


## A refused vote shows the server's words; one that did not reach the server says so.
func test_vote_failures_are_shown() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1, { "kickVotes": [_vote("v1", 1, 1, false)] }))
	var screen := await _open_screen(api)
	api.queue(ApiResult.failure(409, "seat_frozen", "That seat is frozen."))
	await screen.vote_yes("v1")
	assert_true(_labels(screen).has("That seat is frozen."))
	api.queue(ApiResult.network_failure())
	await screen.start_vote(3)
	assert_true(
		_labels(screen).has("Vote not sent: Could not reach the server. Press the button again.")
	)


## A vote start that timed out and then shows in a view is settled: starting again after that vote
## ended uses a new key.
func test_timed_out_start_is_settled_by_the_view() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1))
	var screen := await _open_screen(api)
	api.queue(ApiResult.timeout_failure())
	await screen.start_vote(3)
	api.queue(_view(2, { "kickVotes": [_vote("v3", 3, 1, true)] }))
	screen.refresh_now()
	await wait_process_frames(2)
	api.queue(_view(3))
	screen.refresh_now()
	await wait_process_frames(2)
	api.queue(ApiResult.success(200, { "voteId": "v4" }))
	api.queue(_view(4))
	await screen.start_vote(3)
	var keys: Array[String] = []
	for call in api.calls:
		if call["method"] == "POST":
			var body: Dictionary = call["body"]
			keys.append(str(body["idempotencyKey"]))
	assert_eq(keys.size(), 2)
	assert_ne(keys[1], keys[0])


## A poll answered "game not found" for a game the list says this account was removed from shows
## the removed message and stops the screen: no more polls, votes or sends.
func test_removed_game_stops_the_screen() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1))
	var screen := await _open_screen(api)
	api.queue(ApiResult.failure(404, "game_not_found", "That game does not exist."))
	api.queue(ApiResult.success(200, { "games": [], "removed": [{ "gameId": "g1" }] }))
	screen.refresh_now()
	await wait_process_frames(2)
	assert_true(_labels(screen).has("You were removed from this game."), str(_labels(screen)))
	assert_true(_button(screen, "Seats").disabled)
	var calls := api.calls.size()
	screen.refresh_now()
	await screen.vote_yes("v1")
	assert_eq(api.calls.size(), calls, "nothing more is sent")


## A "game not found" for a game the list does not name as removed keeps the server's error.
func test_unknown_game_is_not_called_removed() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1))
	var screen := await _open_screen(api)
	api.queue(ApiResult.failure(404, "game_not_found", "That game does not exist."))
	api.queue(ApiResult.success(200, { "games": [], "removed": [] }))
	screen.refresh_now()
	await wait_process_frames(2)
	assert_false(_labels(screen).has("You were removed from this game."))
	assert_true(_labels(screen).has("That game does not exist."))


## A game the list does not name as removed is checked once, not on every failed poll; a list that
## could not be read is asked again, and so is the list after a poll has succeeded.
func test_removed_check_is_not_repeated() -> void:
	var api := FakeApiClient.new()
	api.queue(_view(1))
	var screen := await _open_screen(api)
	var gone := ApiResult.failure(404, "game_not_found", "That game does not exist.")
	var unlisted := ApiResult.success(200, { "games": [], "removed": [] })
	var queued: Array[ApiResult] = [gone, ApiResult.network_failure(), gone, unlisted, gone]
	queued.append_array([_view(2), gone, unlisted])
	for result in queued:
		api.queue(result)
	for poll in 5:
		screen.refresh_now()
		await wait_process_frames(2)
	var lists := 0
	for call in api.calls:
		if call["path"] == "/games":
			lists += 1
	assert_eq(lists, 3, "after the failed list, after the next 404, and after the good poll")
	assert_eq(api.calls.size(), 9, "every queued answer was asked for, and no more")


## The picker lists removed games as plain lines, not buttons, after the games.
func test_picker_lists_removed_games() -> void:
	var api := FakeApiClient.new()
	var body := { "games": [], "removed": [{ "gameId": "abcdef123456" }] }
	api.queue(ApiResult.success(200, body))
	var picker := GamePickerScreen.new()
	picker.service = _service(api)
	add_child_autofree(picker)
	await wait_process_frames(2)
	var labels := _labels(picker)
	assert_true(labels.has("Owlbanner Holt - You were removed"), str(labels))
	assert_false(labels.has("You have no games yet."))
	assert_null(_button(picker, "Owlbanner Holt"))


## A wrong code shows the server's words and stays in the box; an accepted one clears the box,
## reloads the list and says which seat was taken.
func test_picker_joins_with_a_code() -> void:
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(200, { "games": [], "removed": [] }))
	var picker := GamePickerScreen.new()
	picker.service = _service(api)
	add_child_autofree(picker)
	await wait_process_frames(2)
	var edit: LineEdit = picker.find_children("*", "LineEdit", true, false)[0]
	var join := _button(picker, "Join")
	assert_true(join.disabled, "nothing typed")
	edit.text = "nope"
	edit.text_changed.emit("nope")
	assert_false(join.disabled)
	api.queue(ApiResult.failure(404, "invite_not_found", "That invite code does not work."))
	await picker.join()
	assert_true(_labels(picker).has("That invite code does not work."))
	assert_eq(edit.text, "nope")
	api.queue(ApiResult.success(200, { "gameId": "abcdef123456", "seat": 2 }))
	var listed := { "games": [{ "gameId": "abcdef123456", "seat": 2, "seatCount": 4 }] }
	api.queue(ApiResult.success(200, listed))
	await picker.join()
	await wait_process_frames(2)
	assert_eq(edit.text, "")
	assert_true(join.disabled)
	assert_not_null(_button(picker, "Owlbanner Holt · 4\u00a0players · Seat\u00a02"))
	assert_true(_labels(picker).has("You took over Seat 2. Open the game above."))


## While a code is being checked, editing the box or pressing Enter neither turns Join back on nor
## sends a second claim.
func test_picker_join_stays_off_while_checking() -> void:
	var api := DeferredApiClient.new()
	var picker := GamePickerScreen.new()
	picker.service = _service(api)
	add_child_autofree(picker)
	await wait_process_frames(2)
	api.answer(0, ApiResult.success(200, { "games": [], "removed": [] }))
	var edit: LineEdit = picker.find_children("*", "LineEdit", true, false)[0]
	var join := _button(picker, "Join")
	edit.text = "abcd"
	edit.text_changed.emit("abcd")
	join.pressed.emit()
	edit.text = "abcdefgh"
	edit.text_changed.emit("abcdefgh")
	assert_true(join.disabled)
	edit.text_submitted.emit("abcdefgh")
	assert_eq(api.calls.size(), 2, "the list and one claim")
	api.answer(1, ApiResult.failure(404, "invite_not_found", "That invite code does not work."))
	await wait_process_frames(1)
	assert_false(join.disabled, "on again once the answer is in")
