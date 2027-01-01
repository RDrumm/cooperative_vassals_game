extends GutTest
## Covers what applies to a fight in the client (#572): reading `fights` of the golden view and the
## fields of the golden combat log, refusing a malformed answer, the words for the penalties and the
## bonus, the game screen's strip for a tapped fight space, and the note on each past round.

const STORE_PATH := "user://test_fight_modifiers.json"
## Where the golden view has its fight: a raider attacking into a town, with no own Soldier.
const FIGHT_SPACE := "2,-2"
const FIGHT_TEXT := "Raider attacking: -1 town."
## The own, damaged town of the golden view.
const TOWN_SPACE := "-2,0"
## A space with no unit, so a tap on it selects nothing.
const EMPTY_SPACE := "1,0"
const PHONE := Vector2(360, 740)
const SLACK := 0.5

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


## Loads one golden contract file.
func _golden(file_name: String) -> Dictionary:
	var path := "res://tests/contract/" + file_name
	return JSON.parse_string(FileAccess.get_file_as_string(path))


func _modifiers(attacker: String, penalties: Array, bonus: int) -> FightModifiers:
	return FightModifiers.parse({ "attacker": attacker, "penalties": penalties, "bonus": bonus })


## A phone-sized game screen showing `view`.
func _screen(api: FakeApiClient, view: Dictionary) -> GameScreen:
	api.queue(ApiResult.success(200, view))
	var session := Session.new(api, _store)
	session.load_saved()
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = GameService.new(session)
	screen.entry = entry
	var frame := Control.new()
	frame.size = PHONE
	add_child_autofree(frame)
	GameTheme.apply(frame, GamePalette.menu_of(0))
	frame.add_child(screen)
	await wait_process_frames(3)
	return screen


## The server's golden view lists its running fight with the attacker and the town penalty.
func test_the_golden_view_lists_its_fight() -> void:
	var view := GameView.parse(_golden("view_seat0.json"))
	assert_eq(view.fights.keys(), [FIGHT_SPACE])
	var fight := view.fights[FIGHT_SPACE]
	assert_eq(fight.attacker, FightModifiers.ENEMIES)
	assert_eq(fight.penalties.size(), 1)
	assert_eq(fight.penalties[0].kind, "town")
	assert_eq(fight.penalties[0].points, 1)
	assert_eq(fight.bonus, 0)


## The golden log's rounds each say what applied, and the panel notes it under the round.
func test_each_round_of_the_golden_log_notes_what_applied() -> void:
	var fight_log := FightLog.parse(_golden("fights.json"))
	var older := fight_log.fights[1]
	for fought in older.rounds:
		assert_string_contains(
			FightsPanel.round_text(0, fought),
			"\nRaider attacking: -1 town. Your side: +2 together.",
		)
	var newer := FightsPanel.round_text(0, fight_log.fights[0].rounds[0])
	assert_string_contains(newer, "\nYour side attacking: no penalty.")


## Each penalty is named with its die points, they are listed together, and the bonus is said only
## while there is one, for whichever side attacks.
func test_what_the_words_say() -> void:
	var town := { "kind": "town", "points": 1 }
	var rough := { "kind": "rough", "points": 1 }
	var hold := { "kind": "hold", "points": 2 }
	assert_eq(
		_modifiers("enemies", [town], 2).text(),
		"Raider attacking: -1 town. Your side: +2 together.",
	)
	assert_eq(_modifiers("enemies", [hold], 0).text(), "Raider attacking: -2 hold.")
	assert_eq(_modifiers("enemies", [], 0).text(), "Raider attacking: no penalty.")
	assert_eq(
		_modifiers("soldiers", [rough, town], 2).text(),
		"Your side attacking: -1 rough, -1 town, +2 together.",
	)
	assert_eq(_modifiers("soldiers", [], 0).text(), "Your side attacking: no penalty.")


## A view without `fights`, or with a malformed entry, and a round with a missing or wrong modifier
## field are each refused whole.
func test_a_malformed_answer_is_refused() -> void:
	var missing := _golden("view_seat0.json")
	missing.erase("fights")
	assert_null(GameView.parse(missing), "no fights")
	var good := { "space": "a", "attacker": "enemies", "penalties": [], "bonus": 0 }
	assert_true(FightModifiers.parse_list([good], { }))
	var broken: Array = [
		{ "space": 1 },
		{ "attacker": "nobody" },
		{ "penalties": null },
		{ "penalties": [{ "kind": "town" }] },
		{ "penalties": ["town"] },
		{ "bonus": "2" },
	]
	for change: Dictionary in broken:
		var entry := good.duplicate()
		entry.merge(change, true)
		assert_false(FightModifiers.parse_list([entry], { }), str(change))
	assert_false(FightModifiers.parse_list({ }, { }))
	assert_false(FightModifiers.parse_list(["a"], { }))
	for key: String in ["attacker", "penalties", "bonus"]:
		var body := _golden("fights.json")
		var fights: Array = body["fights"]
		var fight: Dictionary = fights[0]
		var rounds: Array = fight["rounds"]
		var fought: Dictionary = rounds[0]
		fought.erase(key)
		assert_null(FightLog.parse(body), "a round without %s" % key)


## Tapping the fight's space opens the strip with what applies; the cross, a tap elsewhere and a
## view without the fight close it, and a tap away from a fight opens nothing.
func test_the_strip_follows_the_tapped_fight() -> void:
	var api := FakeApiClient.new()
	var screen := await _screen(api, _golden("view_seat0.json"))
	var strip := screen._fight_strip
	screen._on_space_tapped(EMPTY_SPACE)
	assert_false(strip.visible, "no fight there")
	screen._on_space_tapped(FIGHT_SPACE)
	assert_true(strip.visible)
	assert_eq(strip.text(), FIGHT_TEXT)
	strip.close_button().pressed.emit()
	assert_false(strip.visible)
	screen._on_space_tapped(FIGHT_SPACE)
	screen._on_space_tapped(EMPTY_SPACE)
	assert_false(strip.visible, "a tap elsewhere")
	screen._on_space_tapped(FIGHT_SPACE)
	var changed := _golden("view_seat0.json")
	var fights: Array = changed["fights"]
	var fight: Dictionary = fights[0]
	fight["bonus"] = 2
	screen._on_view_changed(GameView.parse(changed))
	assert_eq(strip.text(), FIGHT_TEXT + " Soldiers: +2 together.")
	changed["fights"] = []
	screen._on_view_changed(GameView.parse(changed))
	assert_false(strip.visible, "the fight is over")


## The tap that chooses a selected Soldier's destination opens no strip.
func test_choosing_a_destination_opens_no_strip() -> void:
	var api := FakeApiClient.new()
	var screen := await _screen(api, _golden("view_seat0.json"))
	var soldiers := screen._poller.view.own_units.filter(
		func(unit: GameView.Unit) -> bool: return unit.kind == "soldier"
	)
	var soldier: GameView.Unit = soldiers[0]
	screen._on_unit_chosen(soldier.id)
	assert_true(screen._orders.is_selecting())
	screen._on_space_tapped(FIGHT_SPACE)
	assert_false(screen._fight_strip.visible)


## A player with no Soldier in the fight reads "Soldiers", for either attacking side; one with a
## Soldier there reads "Your side", on the strip of the game screen.
func test_a_watcher_does_not_read_your_side() -> void:
	var rough := { "kind": "rough", "points": 1 }
	var attacking := _modifiers("soldiers", [rough], 2)
	assert_eq(attacking.text(false), "Soldiers attacking: -1 rough, +2 together.")
	var defending := _modifiers("enemies", [{ "kind": "town", "points": 1 }], 2)
	assert_eq(defending.text(false), "Raider attacking: -1 town. Soldiers: +2 together.")
	var body := _golden("view_seat0.json")
	var fights: Array = body["fights"]
	var fight: Dictionary = fights[0]
	fight["bonus"] = 2
	var api := FakeApiClient.new()
	var screen := await _screen(api, body)
	screen._on_space_tapped(FIGHT_SPACE)
	assert_eq(screen._fight_strip.text(), FIGHT_TEXT + " Soldiers: +2 together.")
	var units: Dictionary = body["units"]
	var own: Array = units["own"]
	for raw: Variant in own:
		var unit: Dictionary = raw
		if unit["kind"] == "soldier":
			unit["space"] = FIGHT_SPACE
			unit["fighting"] = true
	screen._on_view_changed(GameView.parse(body))
	assert_eq(screen._fight_strip.text(), FIGHT_TEXT + " Your side: +2 together.")


## On a phone, a fight at the own damaged town shows its strip and the repair strip over the strip
## of map the town panel leaves, one under the other, inside the screen.
func test_the_strip_fits_a_phone_beside_the_others() -> void:
	var body := _golden("view_seat0.json")
	var fights: Array = body["fights"]
	var fight: Dictionary = fights[0]
	fight["space"] = TOWN_SPACE
	fight["bonus"] = 2
	# A queued repair would not be asked about (#589).
	body["builds"] = []
	var api := FakeApiClient.new()
	var screen := await _screen(api, body)
	screen._on_space_tapped(TOWN_SPACE)
	await wait_process_frames(5)
	assert_true(screen._town_panel.visible)
	var strip := screen._fight_strip.get_global_rect()
	var repair := screen._repair_strip.get_global_rect()
	var map := screen._map.get_global_rect()
	assert_true(map.encloses(strip), "the fight strip is in reach: %s in %s" % [strip, map])
	assert_true(map.encloses(repair), "so is the repair strip: %s in %s" % [repair, map])
	assert_gte(repair.position.y, strip.end.y - SLACK, "one under the other")
	var cross := screen._fight_strip.close_button().get_global_rect()
	assert_gte(cross.size.x, TouchLayout.MIN_TOUCH_SIZE - SLACK)
	assert_gte(cross.size.y, TouchLayout.MIN_TOUCH_SIZE - SLACK)
	assert_lte(cross.end.x, PHONE.x + SLACK)
