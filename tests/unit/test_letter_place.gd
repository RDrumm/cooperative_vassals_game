extends GutTest
## Covers a letter's place on the client (#577): picking it with "+ Location" and a tap on the map,
## taking it off again, what a tap does meanwhile, what a failed and a successful send do with it,
## its idempotency key, the received letter's "Show place" (also across a poll), and the composer
## fitting a phone.

const STORE_PATH := "user://test_letter_place.json"
const DIR := "res://tests/contract/"
const PHONE := Vector2(360, 740)

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _golden(file_name: String) -> Variant:
	return JSON.parse_string(FileAccess.get_file_as_string(DIR + file_name))


## The golden view of seat 0 with these messages.
func _view(messages: Array, revision: int = 1) -> ApiResult:
	var body: Dictionary = _golden("view_seat0.json")
	body["revision"] = revision
	body["messages"] = messages
	# What waits for a bearer would push the letters down the inbox (`test_send_queue.gd`).
	body["sendQueue"] = { "limit": 10, "items": [] }
	return ApiResult.success(200, body)


func _letter(id: String, place: String = "") -> Dictionary:
	var letter := {
		"id": id, "fromSeat": 1, "toSeat": 0, "body": "hi " + id, "sentAt": 1, "deliveredAt": 2,
	}
	if not place.is_empty():
		letter["place"] = place
	return letter


func _service(api: ApiClient) -> GameService:
	var session := Session.new(api, _store)
	session.load_saved()
	return GameService.new(session)


func _screen(api: FakeApiClient, messages: Array = [], frame: Control = null) -> GameScreen:
	api.queue(_view(messages))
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


func _buttons(screen: GameScreen, text: String) -> Array[Button]:
	var found: Array[Button] = []
	for node in screen.find_children("*", "Button", true, false):
		var button := node as Button
		if button.text == text and button.is_visible_in_tree() and not button.is_queued_for_deletion():
			found.append(button)
	return found


func _write(screen: GameScreen, text: String) -> void:
	screen._text_edit.text = text
	screen._text_edit.text_changed.emit(text)


func _add_place(screen: GameScreen) -> void:
	screen._place_desk.add_button.pressed.emit()


func _tap(screen: GameScreen, space: String) -> void:
	screen._map.space_tapped.emit(space, "")


## The body of the last message POST.
func _posted(api: FakeApiClient) -> Dictionary:
	var posted: Dictionary = { }
	for record in api.calls:
		if str(record["path"]).ends_with("/messages"):
			posted = record["body"]
	return posted


## The golden list from the server parses, the place on its message.
func test_golden_message_with_a_place_parses() -> void:
	var view_body: Dictionary = _golden("view_seat0.json")
	view_body["messages"] = _golden("messages_place_seat0.json")
	var view := GameView.parse(view_body)
	assert_not_null(view)
	assert_eq(view.messages.size(), 1)
	assert_eq(view.messages[0].place, "c1")
	assert_eq(view.messages[0].body, "look there")


## A letter without a place reads as none, and a place of another type is a bad view.
func test_place_is_optional_text() -> void:
	var body: Dictionary = _golden("view_seat0.json")
	body["messages"] = [_letter("a")]
	assert_eq(GameView.parse(body).messages[0].place, "")
	var letter := _letter("a")
	letter["place"] = 3
	body["messages"] = [letter]
	assert_null(GameView.parse(body))


## The send carries the place only when there is one, and an unanswered send's key is reused only
## for the same place: a changed or removed place is another letter.
func test_the_place_is_part_of_the_letter_s_key() -> void:
	var api := FakeApiClient.new()
	var service := _service(api)
	for place: String in ["1,0", "0,1", "", "1,0"]:
		api.queue(ApiResult.failure(0, "timeout", "Timed out.", ApiResult.KIND_TIMEOUT))
		await service.send_message("g1", 1, "hello", place)
	var bodies: Array = api.calls.map(func(record: Dictionary) -> Dictionary: return record["body"])
	assert_eq(bodies[0]["place"], "1,0")
	assert_eq(bodies[1]["place"], "0,1")
	assert_false((bodies[2] as Dictionary).has("place"), "no key without a place")
	assert_ne(bodies[1]["idempotencyKey"], bodies[0]["idempotencyKey"])
	assert_ne(bodies[2]["idempotencyKey"], bodies[0]["idempotencyKey"])
	assert_eq(bodies[3]["idempotencyKey"], bodies[0]["idempotencyKey"], "a retry")


## "+ Location" closes the inbox so the map can be tapped, the next tap picks the space and outlines
## it, and "Remove" takes it off so another can be picked.
func test_add_tap_and_remove_a_place() -> void:
	var screen := await _screen(FakeApiClient.new())
	screen.set_inbox_collapsed(false)
	assert_eq(screen._place_desk.add_button.text, "+ Location")
	_add_place(screen)
	assert_true(screen.is_inbox_collapsed())
	assert_eq(screen._place_desk.row.text(), PlaceRow.PICK_TEXT)
	assert_false(screen._place_desk.add_button.visible)
	_tap(screen, "1,-1")
	assert_eq(screen._draft.place, "1,-1")
	assert_eq(screen._map.highlight_space, "1,-1")
	assert_eq(screen._place_desk.row.text(), PlaceRow.PLACE_TEXT % "1,-1")
	screen._place_desk.row.button().pressed.emit()
	assert_eq(screen._draft.place, "")
	assert_eq(screen._map.highlight_space, "")
	assert_false(screen._place_desk.row.visible)
	assert_true(screen._place_desk.add_button.visible)


## "Cancel" gives up picking, and the next tap is an ordinary one again.
func test_cancel_gives_up_picking() -> void:
	var screen := await _screen(FakeApiClient.new())
	_add_place(screen)
	assert_eq(screen._place_desk.row.button().text, PlaceRow.CANCEL_TEXT)
	screen._place_desk.row.button().pressed.emit()
	_tap(screen, "1,-1")
	assert_eq(screen._draft.place, "")
	assert_false(screen._place_desk.row.visible)


## The tap that picks a place leaves an order being put together as it was, its row hidden until
## then and back afterwards.
func test_picking_leaves_the_order_alone() -> void:
	var screen := await _screen(FakeApiClient.new())
	var unit := screen._poller.view.own_units[0]
	_tap(screen, unit.space)
	screen._orders.choose(unit.id)
	screen._update_order_bar()
	assert_true(screen._order_overlay.visible)
	_add_place(screen)
	assert_false(screen._order_overlay.visible)
	_tap(screen, "1,-1")
	assert_eq(screen._draft.place, "1,-1")
	assert_eq(screen._orders.unit_id, unit.id)
	assert_eq(screen._orders.destination, "")
	assert_true(screen._order_overlay.visible)


## While the keyboard is open the map picks nothing, and picking goes on.
func test_no_pick_with_the_keyboard_open() -> void:
	var screen := await _screen(FakeApiClient.new())
	_add_place(screen)
	screen.read_keyboard_height = func() -> int: return 300
	_tap(screen, "1,-1")
	assert_eq(screen._draft.place, "")
	assert_true(screen._draft.picking_place)


## Changing the text or the recipient keeps the place.
func test_text_and_recipient_keep_the_place() -> void:
	var screen := await _screen(FakeApiClient.new())
	_add_place(screen)
	_tap(screen, "1,-1")
	_write(screen, "meet there")
	screen._recipient_button.item_selected.emit(1)
	assert_eq(screen._draft.place, "1,-1")
	assert_true(screen._place_desk.row.visible)


## A send that cannot get through keeps the place with the text; the accepted one clears both and
## the outline, and keeps the recipient.
func test_failed_send_keeps_the_place_and_success_clears_it() -> void:
	var api := FakeApiClient.new()
	var screen := await _screen(api)
	_write(screen, "meet there")
	_add_place(screen)
	_tap(screen, "1,-1")
	api.queue(ApiResult.failure(0, "timeout", "Timed out.", ApiResult.KIND_TIMEOUT))
	await screen.send()
	assert_eq(_posted(api)["place"], "1,-1")
	assert_eq(screen._draft.place, "1,-1")
	assert_eq(screen._text_edit.text, "meet there")
	api.queue(ApiResult.success(200, { "messageId": "m", "sentAt": 1 }))
	api.queue(_view([], 2))
	var recipient := screen._draft.recipient
	await screen.send()
	assert_eq(screen._draft.place, "")
	assert_eq(screen._text_edit.text, "")
	assert_eq(screen._map.highlight_space, "")
	assert_eq(screen._draft.recipient, recipient)
	assert_false(screen._place_desk.row.visible)


## Sending while still picking sends a letter without a place and stops picking.
func test_send_while_picking_has_no_place() -> void:
	var api := FakeApiClient.new()
	var screen := await _screen(api)
	_write(screen, "hello")
	_add_place(screen)
	api.queue(ApiResult.success(200, { "messageId": "m", "sentAt": 1 }))
	api.queue(_view([], 2))
	await screen.send()
	assert_false(_posted(api).has("place"))
	assert_false(screen._draft.picking_place)


## Only a received letter with a place has "Show place"; it closes the inbox and outlines the space.
func test_show_place_goes_to_it_on_the_map() -> void:
	var sent := _letter("c", "0,1")
	sent["fromSeat"] = 0
	sent["toSeat"] = 1
	var screen := await _screen(FakeApiClient.new(), [_letter("a"), _letter("b", "1,-1"), sent])
	screen.set_inbox_collapsed(false)
	await wait_process_frames(2)
	var found := _buttons(screen, PlaceDesk.SHOW_TEXT)
	assert_eq(found.size(), 1)
	assert_eq(found[0].mouse_filter, Control.MOUSE_FILTER_PASS, "a drag scrolls the list")
	found[0].pressed.emit()
	assert_true(screen.is_inbox_collapsed())
	assert_eq(screen._map.highlight_space, "1,-1")


## A new view with the same letters keeps the "Show place" button, so a tap under way is not lost;
## new letters and a sent letter's changed state still show.
func test_a_poll_keeps_the_show_place_button() -> void:
	var sent := _letter("c")
	sent["fromSeat"] = 0
	sent["toSeat"] = 1
	sent["deliveredAt"] = null
	var screen := await _screen(FakeApiClient.new(), [_letter("a", "1,-1"), sent])
	screen.set_inbox_collapsed(false)
	await wait_process_frames(2)
	var button := _buttons(screen, PlaceDesk.SHOW_TEXT)[0]
	var delivered := sent.duplicate()
	delivered["deliveredAt"] = 2
	var messages := [_letter("a", "1,-1"), delivered]
	screen._on_view_changed(GameView.parse(_view(messages, 2).body))
	await wait_process_frames(2)
	assert_eq(_buttons(screen, PlaceDesk.SHOW_TEXT), [button] as Array[Button])
	assert_true(_has_line(screen, "To Seat 1 (delivered): hi c"))
	messages.append(_letter("b", "0,1"))
	screen._on_view_changed(GameView.parse(_view(messages, 3).body))
	await wait_process_frames(2)
	assert_eq(_buttons(screen, PlaceDesk.SHOW_TEXT).size(), 2)
	assert_true(_has_line(screen, "From Seat 1: hi b"))


func _has_line(screen: GameScreen, text: String) -> bool:
	for node in screen.find_children("*", "Label", true, false):
		if (node as Label).text == text and not node.is_queued_for_deletion():
			return true
	return false


## On a 360x740 phone the composer with "+ Location", the row while picking and with a place, and a
## received letter's "Show place" stay inside the width and touch-sized.
func test_fits_a_phone() -> void:
	var frame := Control.new()
	frame.size = PHONE
	add_child_autofree(frame)
	var screen := await _screen(FakeApiClient.new(), [_letter("a", "1,-1")], frame)
	_assert_fits([screen._recipient_button, screen._text_edit, screen._place_desk.add_button])
	_assert_fits([screen._send_button])
	gut.p("Text box width at %d wide: %s" % [PHONE.x, screen._text_edit.size.x])
	_add_place(screen)
	await wait_process_frames(3)
	_assert_fits([screen._place_desk.row.button(), screen._send_button])
	_tap(screen, "1,-1")
	await wait_process_frames(3)
	_assert_fits([screen._place_desk.row.button(), screen._send_button])
	screen.set_inbox_collapsed(false)
	await wait_process_frames(3)
	_assert_fits(_buttons(screen, PlaceDesk.SHOW_TEXT))


func _assert_fits(controls: Array) -> void:
	assert_gt(controls.size(), 0)
	for control: Control in controls:
		var rect := control.get_global_rect()
		var label := "%s %s" % [control.get_class(), rect]
		assert_true(control.is_visible_in_tree(), "%s shown" % label)
		assert_true(rect.size.x >= TouchLayout.MIN_TOUCH_SIZE - 0.5, "%s wide enough" % label)
		assert_true(rect.size.y >= TouchLayout.MIN_TOUCH_SIZE - 0.5, "%s tall enough" % label)
		assert_true(rect.position.x >= -0.5 and rect.end.x <= PHONE.x + 0.5, "%s inside" % label)
		assert_true(rect.end.y <= PHONE.y + 0.5, "%s on screen" % label)
