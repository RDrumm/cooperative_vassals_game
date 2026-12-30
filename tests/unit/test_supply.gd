extends GutTest
## Covers the seat's own supply on the client (#502): how the view's `supply` is parsed, what the
## "Supply" panel says, and that the game screen's "Supply" button opens it in the place it shares
## with the inbox, Seats and Fights.

const STORE_PATH := "user://test_supply.json"
const GOLDEN := "res://tests/contract/view_seat0.json"

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _golden() -> Dictionary:
	return JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))


func _open() -> GameScreen:
	var api := FakeApiClient.new()
	for poll in 3:
		api.queue(ApiResult.success(200, _golden()))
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
	await wait_process_frames(3)
	return screen


func _button(screen: GameScreen, text: String) -> Button:
	for node in screen.find_children("*", "Button", true, false):
		var button := node as Button
		if button.text.begins_with(text):
			return button
	return null


func _panel(screen: GameScreen) -> SupplyPanel:
	for node in screen.find_children("*", "GridContainer", true, false):
		if node is SupplyPanel:
			return node as SupplyPanel
	return null


func _lines(panel: SupplyPanel) -> Array[String]:
	var lines: Array[String] = []
	for child in panel.get_children():
		# Each good is its picture and then its words.
		lines.append((child.get_child(1) as Label).text)
	return lines


## The server's golden view gives all ten goods with their amounts and caps.
func test_the_golden_view_holds_the_seats_supply() -> void:
	var view := GameView.parse(_golden())
	assert_eq(view.supply.size(), 10)
	var gold := view.supply[5]
	assert_eq([gold.good, gold.amount, gold.cap], ["gold", 35, 200])
	var wood := view.supply[7]
	assert_eq([wood.good, wood.amount, wood.cap], ["wood", 100, 100])


## A view without a supply, or with an entry that lacks a part, is refused as a whole.
func test_a_bad_supply_is_refused() -> void:
	var missing := _golden()
	missing.erase("supply")
	assert_null(GameView.parse(missing))
	for bad: Variant in [null, "x", { }, ["x"], [{ "good": "gold", "amount": 1 }]]:
		var body := _golden()
		body["supply"] = bad
		assert_null(GameView.parse(body), str(bad))


## A line names the good in words, with the amount and the cap.
func test_a_line_says_the_good_the_amount_and_the_cap() -> void:
	var entry := GameView.Supply.new()
	entry.good = "cut_stone"
	entry.amount = 3
	entry.cap = 100
	assert_eq(SupplyPanel.line_text(entry), "Cut stone: 3 / 100")


## "Supply" lists every good of the latest view, and pressing it again closes the list.
func test_the_supply_button_shows_every_good_and_its_cap() -> void:
	var screen := await _open()
	var panel := _panel(screen)
	assert_false(panel.visible)
	_button(screen, GameScreen.SUPPLY_TEXT).button_pressed = true
	assert_true(panel.is_visible_in_tree())
	var lines := _lines(panel)
	assert_eq(lines.size(), 10)
	assert_has(lines, "Gold: 35 / 200")
	assert_has(lines, "Grain: 0 / 100")
	_button(screen, GameScreen.SUPPLY_TEXT).button_pressed = false
	assert_false(panel.is_visible_in_tree())


## Only one of the inbox, Seats, Fights and Supply is open: each one closes the others.
func test_supply_takes_turns_with_the_other_panels() -> void:
	var screen := await _open()
	var supply := _button(screen, GameScreen.SUPPLY_TEXT)
	for other: String in [GameScreen.SEATS_TEXT, GameScreen.FIGHTS_TEXT]:
		var button := _button(screen, other)
		button.button_pressed = true
		supply.button_pressed = true
		assert_false(button.button_pressed, "%s closes for Supply" % other)
		button.button_pressed = true
		assert_false(supply.button_pressed, "Supply closes for %s" % other)
		button.button_pressed = false
	supply.button_pressed = true
	screen.set_inbox_collapsed(false)
	assert_false(supply.button_pressed)
	supply.button_pressed = true
	assert_true(screen.is_inbox_collapsed())
