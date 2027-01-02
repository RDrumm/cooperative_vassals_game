extends GutTest
## Covers what waits for a free bearer on the client (#496): reading `sendQueue` from the view, the
## inbox's "Waiting for a bearer" list with its dragging and removing, the commands and their
## errors, the queued reply to a send, and the list fitting a phone. Dragging itself is shared with
## the build queue and covered by `test_build_drag.gd`.

const STORE_PATH := "user://test_send_queue.json"
const GOLDEN := "res://tests/contract/view_seat0.json"
const SCOUT := "30000000-0000-4000-8000-000000000001"
const PHONE := Vector2(360, 740)

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _golden() -> Dictionary:
	return JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))


func _order(id: String, destination: String = "0,2") -> Dictionary:
	return { "id": id, "kind": "order", "unitId": SCOUT, "destination": destination }


func _letter(id: String, body: String = "hello", place: String = "") -> Dictionary:
	var letter := { "id": id, "kind": "message", "toSeat": 1, "body": body }
	if not place.is_empty():
		letter["place"] = place
	return letter


## The golden view of seat 0 with these items waiting.
func _body(items: Array, revision: int = 1) -> Dictionary:
	var body := _golden()
	body["revision"] = revision
	body["sendQueue"] = { "limit": 10, "items": items }
	return body


func _view(items: Array, revision: int = 1) -> ApiResult:
	return ApiResult.success(200, _body(items, revision))


func _service(api: ApiClient) -> GameService:
	var session := Session.new(api, _store)
	session.load_saved()
	return GameService.new(session)


func _screen(api: FakeApiClient, items: Array, frame: Control = null) -> GameScreen:
	api.queue(_view(items))
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = _service(api)
	screen.entry = entry
	if frame == null:
		add_child_autofree(screen)
	else:
		frame.add_child(screen)
	await wait_process_frames(3)
	return screen


func _panel(screen: GameScreen) -> SendQueuePanel:
	return screen._queue_desk.panel


func _posts(api: FakeApiClient) -> Array[Dictionary]:
	var posts: Array[Dictionary] = []
	for record in api.calls:
		if record["method"] == "POST":
			posts.append(record)
	return posts


## The server's golden views read, both kinds, with and without a place.
func test_golden_queue_parses() -> void:
	var view := GameView.parse(_golden())
	assert_eq(view.send_queue.limit, 10)
	var order := view.send_queue.items[0]
	assert_eq([order.kind, order.destination], ["order", "0,2"])
	assert_eq(order.unit_id, "30000000-0000-4000-8000-000000000002")
	var message := view.send_queue.items[1]
	assert_eq([message.kind, message.to_seat, message.place], ["message", 1, "1,0"])
	assert_eq(message.body, "waiting from 0 to 1")


## A missing or malformed queue or item is a bad view, so it never half-replaces a good one.
func test_malformed_queue_is_rejected() -> void:
	var bad: Array = [
		null,
		[],
		{ "items": [] },
		{ "limit": 10 },
		{ "limit": "10", "items": [] },
	]
	for item: Variant in [
		"x",
		{ "kind": "order", "unitId": "u", "destination": "0,0" },
		{ "id": "a", "kind": "trade" },
		{ "id": "a", "kind": "order", "unitId": "u" },
		{ "id": "a", "kind": "order", "unitId": 1, "destination": "0,0" },
		{ "id": "a", "kind": "message", "toSeat": "1", "body": "b" },
		{ "id": "a", "kind": "message", "toSeat": 1 },
		{ "id": "a", "kind": "message", "toSeat": 1, "body": "b", "place": 3 },
	]:
		bad.append({ "limit": 10, "items": [item] })
	for queue: Variant in bad:
		var body := _golden()
		body["sendQueue"] = queue
		assert_null(GameView.parse(body), str(queue))
	var missing := _golden()
	missing.erase("sendQueue")
	assert_null(GameView.parse(missing), "left out")


## The inbox lists what waits in leaving order with the limit, and hides the list once empty.
func test_the_inbox_lists_what_waits() -> void:
	var api := FakeApiClient.new()
	var screen := await _screen(api, [_order("a"), _letter("b", "help me", "1,0")])
	var panel := _panel(screen)
	assert_false(panel.is_visible_in_tree(), "the inbox starts closed")
	screen.set_inbox_collapsed(false)
	assert_true(panel.is_visible_in_tree())
	assert_eq(panel.heading(), "Waiting for a bearer (2 of 10)")
	var view := screen._poller.view
	var place := MapMarkers.space_label(view, "1,0")
	assert_eq(
		panel.row_texts(),
		[
			"1. Order: Sct to %s" % MapMarkers.space_label(view, "0,2"),
			"2. Message to Seat 1: help me\nWith a location: %s" % place,
		] as Array[String],
	)
	api.queue(_view([], 2))
	screen.refresh_now()
	await wait_process_frames(2)
	assert_false(panel.visible)
	assert_eq(panel.row_texts(), [] as Array[String])


## Pressing an order shows its destination on the map, and a message its place.
func test_pressing_a_row_shows_its_space() -> void:
	var api := FakeApiClient.new()
	var screen := await _screen(api, [_order("a"), _letter("b"), _letter("c", "x", "1,0")])
	var panel := _panel(screen)
	watch_signals(panel)
	panel.row_button("b", "open").pressed.emit()
	assert_signal_not_emitted(panel, "space_pressed", "no place")
	panel.row_button("a", "open").pressed.emit()
	assert_signal_emitted_with_parameters(panel, "space_pressed", ["0,2"])
	panel.row_button("c", "open").pressed.emit()
	assert_signal_emitted_with_parameters(panel, "space_pressed", ["1,0"])


## The cross removes the item, and a drag moves it in front of another or to the end; each is one
## POST followed by a fresh view.
func test_remove_and_move_post() -> void:
	var api := FakeApiClient.new()
	var screen := await _screen(api, [_order("a"), _letter("b"), _letter("c", "bye")])
	screen.set_inbox_collapsed(false)
	await wait_process_frames(2)
	var panel := _panel(screen)
	var cases := [
		[func() -> void: panel.row_button("b", "remove").pressed.emit(), "b/remove", { }],
		[func() -> void: panel.drop("c", -1000.0), "c/move", { "before": "a" }],
		[func() -> void: panel.drop("a", 100000.0), "a/move", { "before": null }],
	]
	for case: Array in cases:
		api.queue(ApiResult.success(200, { }))
		api.queue(_view([_order("a"), _letter("b"), _letter("c", "bye")], 2))
		var act: Callable = case[0]
		act.call()
		await wait_process_frames(3)
		var post: Dictionary = _posts(api)[-1]
		assert_eq(post["path"], "/games/g1/queued/%s" % case[1])
		assert_eq(post["body"], case[2])
		assert_eq(api.calls[-1]["method"], "GET", "then a fresh view")
		assert_eq(screen._status_label.text, SendQueueDesk.CHANGED_TEXT)


## An item that has left says so, another refusal shows the server's words, and a move that cannot
## get through puts the row back.
func test_refused_and_lost_changes() -> void:
	var api := FakeApiClient.new()
	var screen := await _screen(api, [_order("a"), _letter("b")])
	screen.set_inbox_collapsed(false)
	await wait_process_frames(2)
	var panel := _panel(screen)
	var gone := ApiResult.failure(404, "queued_not_found", "That is not waiting to be sent.")
	var frozen := ApiResult.failure(409, "seat_frozen", "Your seat is frozen.")
	var cases := [[gone, SendQueueDesk.GONE_TEXT], [frozen, "Your seat is frozen."]]
	for case: Array in cases:
		var answer: ApiResult = case[0]
		api.queue(answer)
		api.queue(_view([_order("a"), _letter("b")]))
		panel.row_button("a", "remove").pressed.emit()
		await wait_process_frames(3)
		assert_eq(screen._status_label.text, case[1])
		assert_false(panel.row_button("a", "remove").disabled)
	var before := panel.row_texts()
	api.queue(ApiResult.network_failure())
	panel.drop("b", -1000.0)
	await wait_process_frames(3)
	assert_eq(panel.row_texts(), before)
	var lost := SendQueueDesk.LOST_TEXT % ApiResult.network_failure().error_message
	assert_eq(screen._status_label.text, lost)


## A queued reply counts as accepted: the draft is cleared, the key dropped and the status says the
## letter waits. A sent one keeps its old status.
func test_a_queued_message_is_accepted() -> void:
	var api := FakeApiClient.new()
	var screen := await _screen(api, [])
	var cases := [
		[{ "messageId": "m", "queued": true }, GameScreen.MESSAGE_QUEUED_TEXT],
		[{ "messageId": "m", "sentAt": 5 }, ""],
	]
	for case: Array in cases:
		screen._text_edit.text = "hi"
		screen._text_edit.text_changed.emit("hi")
		var reply: Dictionary = case[0]
		api.queue(ApiResult.success(200, reply))
		api.queue(_view([_letter("m", "hi")], 2))
		await screen.send()
		assert_eq(screen._status_label.text, case[1])
		assert_eq(screen._text_edit.text, "")
		assert_false(screen.service.has_pending_key("g1", 1, "hi"))


## A queued order clears the selection and says it waits; the next selection drops that text.
func test_a_queued_order_is_accepted() -> void:
	var api := FakeApiClient.new()
	var screen := await _screen(api, [])
	screen._map.space_tapped.emit("3,-3", "")
	screen._map.space_tapped.emit("2,-2", "")
	api.queue(ApiResult.success(200, { "orderId": "o", "queued": true }))
	api.queue(_view([_order("o")], 2))
	await screen.send_order()
	assert_eq(screen._status_label.text, GameScreen.ORDER_QUEUED_TEXT)
	assert_false(screen._orders.is_selecting())
	screen._map.space_tapped.emit("3,-3", "")
	assert_eq(screen._status_label.text, "")


## The "waiting" status stays while the item is listed, also when an answer to a request from
## before the send does not list it, and goes once a later view no longer has it.
func test_the_waiting_status_goes_when_the_item_has_left() -> void:
	var api := DeferredApiClient.new()
	var session := Session.new(api, _store)
	session.load_saved()
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = GameService.new(session)
	screen.entry = entry
	add_child_autofree(screen)
	await wait_process_frames(2)
	api.answer(0, _view([]))
	screen.refresh_now()
	screen._text_edit.text = "hi"
	screen._text_edit.text_changed.emit("hi")
	screen.send()
	api.answer(2, ApiResult.success(200, { "messageId": "m", "queued": true }))
	api.answer(1, _view([], 2))
	assert_eq(screen._status_label.text, GameScreen.MESSAGE_QUEUED_TEXT, "an older request")
	screen.refresh_now()
	api.answer(3, _view([_letter("m", "hi")], 3))
	assert_eq(screen._status_label.text, GameScreen.MESSAGE_QUEUED_TEXT, "still listed")
	screen.refresh_now()
	api.answer(4, _view([], 4))
	assert_eq(screen._status_label.text, "")


## An earlier poll error does not make the next accepted poll wipe the "waiting" status.
func test_a_poll_error_before_a_send_does_not_wipe_the_status() -> void:
	var api := FakeApiClient.new()
	var screen := await _screen(api, [])
	api.queue(ApiResult.failure(409, "x", "Poll refused."))
	screen.refresh_now()
	await wait_process_frames(2)
	assert_eq(screen._status_label.text, "Poll refused.")
	screen._text_edit.text = "hi"
	screen._text_edit.text_changed.emit("hi")
	api.queue(ApiResult.success(200, { "messageId": "m", "queued": true }))
	api.queue(_view([_letter("m", "hi")], 2))
	await screen.send()
	await wait_process_frames(2)
	assert_eq(screen._status_label.text, GameScreen.MESSAGE_QUEUED_TEXT)


## A full list refuses the send with the server's words and keeps the draft.
func test_a_full_list_keeps_the_draft() -> void:
	var api := FakeApiClient.new()
	var screen := await _screen(api, [])
	screen._text_edit.text = "hi"
	screen._text_edit.text_changed.emit("hi")
	var full := "No bearer is free and your waiting list is full."
	api.queue(ApiResult.failure(409, "send_queue_full", full))
	await screen.send()
	assert_eq(screen._status_label.text, full)
	assert_eq(screen._text_edit.text, "hi")


## Removing an item drops the key of an unanswered send of the same thing, so sending it again
## queues it again instead of being answered as a repeat. Other unanswered sends keep theirs.
func test_remove_forgets_the_unanswered_send() -> void:
	var api := FakeApiClient.new()
	var service := _service(api)
	for i in 4:
		api.queue(ApiResult.timeout_failure())
	await service.send_message("g1", 1, "same")
	await service.send_message("g1", 1, "other")
	await service.send_order("g1", SCOUT, "0,2")
	await service.send_order("g1", "u2", "0,2")
	var queue := SendQueueState.parse({ "limit": 10, "items": [_letter("b", "same"), _order("a")] })
	for item in queue.items:
		api.queue(ApiResult.success(200, { }))
		await service.queued.remove("g1", item)
	for i in 4:
		api.queue(ApiResult.success(200, { }))
	await service.send_message("g1", 1, "same")
	await service.send_message("g1", 1, "other")
	await service.send_order("g1", SCOUT, "0,2")
	await service.send_order("g1", "u2", "0,2")
	var keys: Array[String] = []
	for post in _posts(api):
		var body: Dictionary = post["body"]
		if body.has("idempotencyKey"):
			keys.append(str(body["idempotencyKey"]))
	assert_ne(keys[4], keys[0], "the removed message")
	assert_eq(keys[5], keys[1], "another message")
	assert_ne(keys[6], keys[2], "the removed order")
	assert_eq(keys[7], keys[3], "another unit's order")


## A seat removed from the game has no list to change.
func test_removed_from_the_game_hides_the_list() -> void:
	var api := FakeApiClient.new()
	var screen := await _screen(api, [_order("a")])
	screen.set_inbox_collapsed(false)
	await wait_process_frames(2)
	_panel(screen).start_drag("a")
	screen._show_removed()
	await wait_process_frames(2)
	assert_false(_panel(screen).visible)


## A long message wraps and the rows stay inside a phone screen with touch-sized buttons.
func test_the_list_fits_a_phone() -> void:
	var frame := Control.new()
	frame.size = PHONE
	add_child_autofree(frame)
	var api := FakeApiClient.new()
	var long := "a long letter that has to wrap ".repeat(6)
	var screen := await _screen(api, [_order("a"), _letter("b", long)], frame)
	screen.set_inbox_collapsed(false)
	await wait_process_frames(3)
	var panel := _panel(screen)
	for id: String in ["a", "b"]:
		for kind: String in ["drag", "open", "remove"]:
			var rect := panel.row_button(id, kind).get_global_rect()
			assert_gte(rect.size.y, TouchLayout.MIN_TOUCH_SIZE, "%s %s" % [id, kind])
			assert_gte(rect.size.x, TouchLayout.MIN_TOUCH_SIZE, "%s %s" % [id, kind])
			assert_lte(rect.end.x, frame.get_global_rect().end.x, "%s %s" % [id, kind])
