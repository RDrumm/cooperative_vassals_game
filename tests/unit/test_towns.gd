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
func _screen() -> GameScreen:
	for poll in 6:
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
	assert_eq(view.request_choices.map(func(c: GameView.RequestChoice) -> int: return c.per_day),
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
	for key: String in ["good", "output", "stored", "capacity", "working", "requestHours"]:
		var body := _golden()
		(body["towns"][0]["lines"][0] as Dictionary).erase(key)
		assert_null(GameView.parse(body), key)


## Each row shows the line's setting as goods a day, its storage as "7 of 10" and the mark of work.
func test_a_row_shows_its_line() -> void:
	var panel := _panel()
	var grain := panel.row("grain")
	assert_eq(grain.stored.text, "7 of 10")
	assert_eq(grain.request.get_item_text(grain.request.selected), "12")
	assert_eq(grain.working.modulate.a, 1.0)
	assert_eq(panel.row("fish").working.modulate.a, 0.0)
	var stone := panel.row("stone")
	assert_eq(stone.request.get_item_text(stone.request.selected), "Never")
	var ore := panel.row("ore")
	assert_eq(ore.request.get_item_text(ore.request.selected), "24")
	var items: Array[String] = []
	for index in ore.request.item_count:
		items.append(ore.request.get_item_text(index))
	assert_eq(items, ["24", "12", "6", "3", "Never"] as Array[String])


## "Send to hold" is off for a line that stores nothing, and everything is off while sending.
func test_controls_that_cannot_be_used_are_off() -> void:
	var panel := _panel()
	assert_false(panel.row("grain").send_home.disabled)
	assert_true(panel.row("fish").send_home.disabled)
	panel.set_busy(true)
	assert_true(panel.row("grain").send_home.disabled)
	assert_true(panel.row("grain").request.disabled)
	panel.set_busy(false)
	assert_false(panel.row("grain").send_home.disabled)
	assert_true(panel.row("fish").send_home.disabled)


## A choice in the dropdown and a press of the button report the town, the line and the hours.
func test_the_panel_reports_what_was_pressed() -> void:
	var panel := _panel()
	watch_signals(panel)
	panel.row("grain").request.item_selected.emit(4)
	assert_signal_emitted_with_parameters(panel, "request_chosen", [TOWN, "grain", 0])
	panel.row("logs").send_home.pressed.emit()
	assert_signal_emitted_with_parameters(panel, "send_home_pressed", [TOWN, "logs"])


## A fresh view keeps the same controls, so an open dropdown stays, and a lost town closes it.
func test_a_fresh_view_updates_the_rows_in_place() -> void:
	var panel := _panel()
	var dropdown := panel.row("grain").request
	var body := _golden()
	body["towns"][0]["lines"][0]["stored"] = 6
	panel.show_view(GameView.parse(body))
	assert_same(panel.row("grain").request, dropdown)
	assert_eq(panel.row("grain").stored.text, "6 of 10")
	body["towns"] = []
	panel.show_view(GameView.parse(body))
	assert_false(panel.visible)


## The next Wagon is counted down to.
func test_the_panel_counts_down_to_the_wagon() -> void:
	var panel := _panel()
	panel.update_time(4000)
	assert_eq(panel.next_text(), "Next Wagon in 0:00:05")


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


## The request command posts the good and the hours with a key, to the town's own address.
func test_the_request_command() -> void:
	_api.queue(ApiResult.success(200, { "space": TOWN }))
	await _service().set_town_request("g1", TOWN, "ore", 12)
	var call: Dictionary = _api.calls.back()
	assert_eq(call["path"], "/games/g1/towns/%s/request" % TOWN.uri_encode())
	assert_eq([call["body"]["good"], call["body"]["hours"]], ["ore", 12])
	assert_ne(str(call["body"]["idempotencyKey"]), "")


## An unanswered request is dropped when the line is set to something else, so that choosing it
## again is not answered as a repeat.
func test_a_lost_request_does_not_outlive_another_choice() -> void:
	var service := _service()
	_api.queue(ApiResult.timeout_failure())
	await service.set_town_request("g1", TOWN, "ore", 3)
	var first: String = _api.calls.back()["body"]["idempotencyKey"]
	_api.queue(ApiResult.success(200, { }))
	await service.set_town_request("g1", TOWN, "ore", 6)
	_api.queue(ApiResult.success(200, { }))
	await service.set_town_request("g1", TOWN, "ore", 3)
	assert_ne(str(_api.calls.back()["body"]["idempotencyKey"]), first)


## An unanswered "send to hold" keeps its key for a retry, until the view shows the line empty.
func test_a_lost_send_home_is_settled_by_an_empty_line() -> void:
	var service := _service()
	var lost := ApiResult.timeout_failure()
	_api.queue(lost)
	await service.send_town_goods_home("g1", TOWN, "fish")
	var first: String = _api.calls.back()["body"]["idempotencyKey"]
	assert_eq(_api.calls.back()["path"], "/games/g1/towns/%s/eject" % TOWN.uri_encode())
	_api.queue(lost)
	await service.send_town_goods_home("g1", TOWN, "fish")
	assert_eq(str(_api.calls.back()["body"]["idempotencyKey"]), first)
	service.settle_town_commands("g1", _view())
	_api.queue(ApiResult.success(200, { }))
	await service.send_town_goods_home("g1", TOWN, "fish")
	assert_ne(str(_api.calls.back()["body"]["idempotencyKey"]), first)
