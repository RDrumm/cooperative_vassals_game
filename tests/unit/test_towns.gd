extends GutTest
## Covers the seat's own towns on the client (#504): how the view's `towns` and `requestChoices` are
## parsed, what the town panel shows and reports, the pictures of the goods, the two town commands,
## and that a tap on an own town opens the panel in the game screen.

const STORE_PATH := "user://test_towns.json"
const GOLDEN := "res://tests/contract/view_seat0.json"
const TOWN := "-2,0"
const GOODS: Array[String] = [
	"grain", "fish", "logs", "stone", "ore", "gold", "food", "wood", "cut_stone", "metal",
]

var _store: SessionStore
var _api: FakeApiClient


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")
	_api = FakeApiClient.new()


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _golden() -> Dictionary:
	return JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))


func _view() -> GameView:
	return GameView.parse(_golden())


func _service() -> GameService:
	var session := Session.new(_api, _store)
	session.load_saved()
	return GameService.new(session)


func _panel() -> TownPanel:
	var panel := TownPanel.new()
	add_child_autofree(panel)
	panel.open(_view(), TOWN)
	return panel


## A game screen whose first polls have answered with the golden view.
func _screen(polls: int = 6) -> GameScreen:
	for poll in polls:
		_api.queue(ApiResult.success(200, _golden()))
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = _service()
	screen.entry = entry
	add_child_autofree(screen)
	await wait_process_frames(3)
	return screen


## The golden view's town has its five lines, what leaves with the next Wagon and the four choices.
func test_the_golden_view_holds_the_seats_town() -> void:
	var view := _view()
	assert_eq(view.own_towns.size(), 1)
	var town := view.own_town(TOWN)
	assert_eq(town.next_wagon_at, 9000)
	assert_eq(SupplyPanel.cargo_text(town.leaving), "Gold 2, Food 4")
	assert_eq(town.lines.size(), 5)
	var grain := town.lines[0]
	assert_eq(
		[grain.good, grain.output, grain.stored, grain.capacity, grain.working, grain.request_hours],
		["grain", "food", 7, 10, true, 6],
	)
	assert_eq(view.request_choices.map(func(c: TownState.Choice) -> int: return c.per_day),
			[24, 12, 6, 3])
	assert_null(view.own_town("0,0"))


## A view whose towns or choices are missing or lack a part is refused as a whole.
func test_bad_towns_are_refused() -> void:
	for key: String in ["towns", "requestChoices"]:
		var body := _golden()
		body.erase(key)
		assert_null(GameView.parse(body), key)
	for key: String in ["space", "lines", "leaving"]:
		var body := _golden()
		(body["towns"][0] as Dictionary).erase(key)
		assert_null(GameView.parse(body), key)
	for key: String in [
		"good", "output", "stored", "capacity", "working", "requestHours", "disabled",
	]:
		var body := _golden()
		(body["towns"][0]["lines"][0] as Dictionary).erase(key)
		assert_null(GameView.parse(body), key)


## Each row shows the line's setting as goods a day, its storage as the input good's picture and
## "7/10" with a gap between them (#589), and the mark of work.
func test_a_row_shows_its_line() -> void:
	var panel := _panel()
	var grain := panel.row("grain")
	assert_eq(grain.stored.text, "7/10")
	for good: String in ["grain", "fish", "logs", "stone", "ore"]:
		var row := panel.row(good)
		assert_same(row.stored_icon.texture, GoodIcons.texture(good), good)
		assert_same(row.stored_icon.get_parent(), row.stored.get_parent(), "beside it")
		var box: HBoxContainer = row.stored.get_parent()
		assert_eq(box.get_theme_constant("separation"), TownPanel.STORED_GAP)
	assert_eq(grain.request.get_item_text(grain.request.selected), "12")
	assert_eq(grain.working.modulate.a, 1.0)
	assert_eq(panel.row("fish").working.modulate.a, 0.0)
	assert_false(grain.disable.button_pressed)
	assert_true(panel.row("fish").disable.button_pressed)
	var stone := panel.row("stone")
	assert_eq(stone.request.get_item_text(stone.request.selected), "Never")
	var ore := panel.row("ore")
	assert_eq(ore.request.get_item_text(ore.request.selected), "24")
	var items: Array[String] = []
	for index in ore.request.item_count:
		items.append(ore.request.get_item_text(index))
	assert_eq(items, ["24", "12", "6", "3", "Never"] as Array[String])


## Everything is off while a change is being sent, and on again afterwards.
func test_controls_are_off_while_sending() -> void:
	var panel := _panel()
	panel.set_busy(true)
	assert_true(panel.row("grain").disable.disabled)
	assert_true(panel.row("grain").request.disabled)
	panel.set_busy(false)
	assert_false(panel.row("grain").disable.disabled)
	assert_false(panel.row("grain").request.disabled)


## A choice in the dropdown and a switch of "Disable" report the town, the line and the value,
## and a view that switches it reports nothing.
func test_the_panel_reports_what_was_pressed() -> void:
	var panel := _panel()
	watch_signals(panel)
	panel.row("grain").request.item_selected.emit(4)
	assert_signal_emitted_with_parameters(panel, "request_chosen", [TOWN, "grain", 0])
	var body := _golden()
	body["towns"][0]["lines"][0]["disabled"] = true
	panel.show_view(GameView.parse(body))
	assert_true(panel.row("grain").disable.button_pressed)
	assert_signal_not_emitted(panel, "disable_toggled")
	panel.row("logs").disable.button_pressed = true
	assert_signal_emitted_with_parameters(panel, "disable_toggled", [TOWN, "logs", true])
	panel.row("logs").disable.button_pressed = false
	assert_signal_emitted_with_parameters(panel, "disable_toggled", [TOWN, "logs", false])


## A fresh view keeps the same controls, so an open dropdown stays, and a lost town closes it.
func test_a_fresh_view_updates_the_rows_in_place() -> void:
	var panel := _panel()
	var dropdown := panel.row("grain").request
	var body := _golden()
	body["towns"][0]["lines"][0]["stored"] = 6
	panel.show_view(GameView.parse(body))
	assert_same(panel.row("grain").request, dropdown)
	assert_eq(panel.row("grain").stored.text, "6/10")
	body["towns"] = []
	panel.show_view(GameView.parse(body))
	assert_false(panel.visible)


## The next Wagon is counted down to.
func test_the_panel_counts_down_to_the_wagon() -> void:
	var panel := _panel()
	panel.update_time(4000)
	assert_eq(panel.next_text(), "Next Wagon in 1 min")
	panel.update_time(-3600000)
	assert_eq(panel.next_text(), "Next Wagon in 1 h 1 min")


## Every good has a picture of its own, as has the mark of a working line.
func test_every_good_has_its_own_picture() -> void:
	var seen: Array[PackedByteArray] = []
	for good: String in GOODS + [GoodIcons.WORKING] as Array[String]:
		var rows: Array = GoodIcons.PICTURES[good]
		assert_eq(rows.size(), GoodIcons.SIDE, good)
		for row: String in rows:
			assert_eq(row.length(), GoodIcons.SIDE, good)
		var data := GoodIcons.texture(good).get_image().get_data()
		assert_false(seen.has(data), "%s looks like no other" % good)
		seen.append(data)
	assert_null(GoodIcons.texture("nothing"))


## The Wagon popup shows its cargo as each good's picture with the amount.
func test_the_wagon_popup_shows_pictures() -> void:
	var view := _view()
	var info := WagonInfo.new()
	add_child_autofree(info)
	info.open(view, view.wagons[0].travel.from_space, view.server_time)
	var pictures: Array[Texture2D] = []
	for node in info.find_children("*", "TextureRect", true, false):
		pictures.append((node as TextureRect).texture)
	assert_has(pictures, GoodIcons.texture(view.wagons[0].cargo[0].good))


## A tap on an own town opens its panel in place of the lists; a tap elsewhere or Close ends it.
func test_a_tap_on_an_own_town_opens_the_panel() -> void:
	var screen := await _screen()
	screen._on_space_tapped(TOWN)
	assert_true(screen._town_panel.is_visible_in_tree())
	assert_true(screen.is_inbox_collapsed())
	screen._town_panel.close_button().pressed.emit()
	assert_false(screen._town_panel.visible)
	screen._on_space_tapped(TOWN)
	screen._on_space_tapped("0,0")
	assert_false(screen._town_panel.visible)
	screen._on_space_tapped(TOWN)
	screen.set_inbox_collapsed(false)
	assert_false(screen._town_panel.visible)


## The town's panel and the Build panel share the same part of the screen: opening one closes the
## other.
func test_the_town_panel_and_build_close_each_other() -> void:
	var screen := await _screen()
	screen._on_space_tapped(TOWN)
	screen._build_button.button_pressed = true
	assert_false(screen._town_panel.visible)
	assert_true(screen._build_panel.visible)
	screen._on_space_tapped(TOWN)
	assert_true(screen._town_panel.visible)
	assert_false(screen._build_panel.visible)
	assert_false(screen._build_button.button_pressed)


## The request command posts the good and the hours with a key, to the town's own address.
func test_the_request_command() -> void:
	_api.queue(ApiResult.success(200, { "space": TOWN }))
	await _service().towns.set_request("g1", TOWN, "ore", 12)
	var call: Dictionary = _api.calls.back()
	assert_eq(call["path"], "/games/g1/towns/%s/request" % TOWN.uri_encode())
	assert_eq([call["body"]["good"], call["body"]["hours"]], ["ore", 12])
	assert_ne(str(call["body"]["idempotencyKey"]), "")


## An unanswered request is dropped when the line is set to something else, so that choosing it
## again is not answered as a repeat.
func test_a_lost_request_does_not_outlive_another_choice() -> void:
	var service := _service()
	_api.queue(ApiResult.timeout_failure())
	await service.towns.set_request("g1", TOWN, "ore", 3)
	var first: String = _api.calls.back()["body"]["idempotencyKey"]
	_api.queue(ApiResult.success(200, { }))
	await service.towns.set_request("g1", TOWN, "ore", 6)
	_api.queue(ApiResult.success(200, { }))
	await service.towns.set_request("g1", TOWN, "ore", 3)
	assert_ne(str(_api.calls.back()["body"]["idempotencyKey"]), first)


## The disable command posts the good and the value with a key, to the town's own address, and
## keeps the key for a retry.
func test_the_disable_command() -> void:
	var service := _service()
	_api.queue(ApiResult.timeout_failure())
	await service.towns.set_line_disabled("g1", TOWN, "fish", true)
	var call: Dictionary = _api.calls.back()
	assert_eq(call["path"], "/games/g1/towns/%s/disable" % TOWN.uri_encode())
	assert_eq([call["body"]["good"], call["body"]["disabled"]], ["fish", true])
	var first: String = call["body"]["idempotencyKey"]
	_api.queue(ApiResult.timeout_failure())
	await service.towns.set_line_disabled("g1", TOWN, "fish", true)
	assert_eq(str(_api.calls.back()["body"]["idempotencyKey"]), first)


## An unanswered command is forgotten when the line is switched the other way, when a view shows
## the line already set that way and when the player leaves the game.
func test_a_lost_command_does_not_swallow_a_later_one() -> void:
	var service := _service()
	var lost := ApiResult.timeout_failure()
	var forgetters: Array[Callable] = [
		func() -> void:
			_api.queue(ApiResult.success(200, { }))
			await service.towns.set_line_disabled("g1", TOWN, "fish", false),
		func() -> void: service.towns.settle("g1", _view()),
		func() -> void: service.towns.forget("g1"),
	]
	for index in forgetters.size():
		_api.queue(lost)
		await service.towns.set_line_disabled("g1", TOWN, "fish", true)
		var first: String = _api.calls.back()["body"]["idempotencyKey"]
		await forgetters[index].call()
		_api.queue(ApiResult.success(200, { }))
		await service.towns.set_line_disabled("g1", TOWN, "fish", true)
		assert_ne(str(_api.calls.back()["body"]["idempotencyKey"]), first, "way %d" % index)


## Leaving the game screen forgets its unanswered town commands.
func test_leaving_the_game_forgets_town_commands() -> void:
	var screen := await _screen(1)
	_api.queue(ApiResult.timeout_failure())
	await screen.service.towns.set_line_disabled("g1", TOWN, "grain", true)
	var first: String = _api.calls.back()["body"]["idempotencyKey"]
	var service := screen.service
	screen.free()
	_api.queue(ApiResult.success(200, { }))
	await service.towns.set_line_disabled("g1", TOWN, "grain", true)
	assert_ne(str(_api.calls.back()["body"]["idempotencyKey"]), first)


## After a successful change the dropdown keeps what was chosen; after a refused one it goes back.
func test_the_dropdown_keeps_a_choice_that_was_taken() -> void:
	var screen := await _screen(1)
	screen._on_space_tapped(TOWN)
	var dropdown := screen._town_panel.row("grain").request
	_api.queue(ApiResult.success(200, { "space": TOWN }))
	dropdown.select(3)
	await screen._town_desk.set_request(TOWN, "grain", 24)
	assert_eq(dropdown.selected, 3)
	_api.queue(ApiResult.failure(409, "seat_frozen", "Frozen.", ApiResult.KIND_CLIENT_ERROR))
	dropdown.select(0)
	await screen._town_desk.set_request(TOWN, "grain", 3)
	assert_eq(dropdown.get_item_text(dropdown.selected), "12")
