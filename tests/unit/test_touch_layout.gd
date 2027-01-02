extends GutTest
## Covers the portrait phone layout (#59) headless: the dp scaling and inset maths in
## `TouchLayout`, the portrait setting that leaves the PC stretch settings alone, touch-sized
## controls and a fit at a 360x740 dp phone on every skeleton screen, a game list taller than the
## phone scrolling with Reload and Sign out still on screen (#165), and the composer (and the
## first-run name box) staying above an on-screen keyboard once the screen is inset by its height.

const STORE_PATH := "user://test_touch_layout.json"
const PHONE := Vector2(360, 740)
const KEYBOARD := 320.0
## A typical Android status bar inset, in dp.
const STATUS_BAR := 24.0
## Allowed rounding in layout positions.
const SLACK := 0.5

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


## A phone-sized frame laid out like `main.gd`: an outer control of `PHONE` size and an inner
## full-rect control the screens go in, which `TouchLayout.apply_insets` shrinks.
func _frame() -> Control:
	var outer := Control.new()
	outer.position = Vector2.ZERO
	outer.size = PHONE
	add_child_autofree(outer)
	var inner := Control.new()
	outer.add_child(inner)
	inner.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	return inner


func _service(api: ApiClient) -> GameService:
	var session := Session.new(api, _store)
	session.load_saved()
	return GameService.new(session)


func _game_screen(frame: Control, supply: Array[Dictionary] = []) -> GameScreen:
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(200, {
		"serverTime": 1000,
		"clockSpeed": 1.0,
		"clockPaused": false,
		"revision": 1,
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
			"own": [],
			"allies": [],
			"enemies": [],
			"bearers": [],
			"others": [],
			"builders": [],
			"otherBuilders": [],
		},
		"losses": [],
		"supply": supply,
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
		"messages": [],
	}))
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = _service(api)
	screen.entry = entry
	frame.add_child(screen)
	return screen


func _picker(frame: Control, game_count: int = 2) -> GamePickerScreen:
	var games: Array[Dictionary] = [
		{ "gameId": "abcdef123456", "seat": 1, "seatCount": 3 },
		{ "gameId": "fedcba654321", "seat": 2, "seatCount": 3 },
		# The widest name, "The Rainwashed Furlongs": its line fits a phone only if it wraps.
		{ "gameId": "191e0000", "seat": 7, "seatCount": 8 },
	]
	for i in range(games.size(), game_count):
		games.append({ "gameId": "%08dgame" % i, "seat": i % 3, "seatCount": 3 })
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(200, { "games": games }))
	var picker := GamePickerScreen.new()
	picker.service = _service(api)
	picker.show_sign_out = true
	frame.add_child(picker)
	return picker


func _first_run(frame: Control) -> FirstRunScreen:
	var screen := FirstRunScreen.new()
	screen.session = Session.new(FakeApiClient.new(), _store)
	screen.notice = "A notice long enough to wrap onto a second line on a narrow phone screen."
	frame.add_child(screen)
	return screen


## The column the first-run screen centres: the first child of its centre container, or null.
func _first_run_column(screen: FirstRunScreen) -> Control:
	for child in screen.get_children():
		var center := child as CenterContainer
		if center != null and center.get_child_count() > 0:
			return center.get_child(0) as Control
	return null


func _interactive(root: Node) -> Array[Control]:
	var found: Array[Control] = []
	for node in root.find_children("*", "Control", true, false):
		var control := node as Control
		if control != null and control.is_visible_in_tree() and (
				control is BaseButton or control is LineEdit):
			found.append(control)
	return found


## Every visible control sits inside the phone width, and every button and text box is at least
## the minimum touch size in both directions.
func _assert_fits_phone(root: Control, what: String) -> void:
	var controls := _interactive(root)
	assert_gt(controls.size(), 0, "%s has controls to tap" % what)
	for control in controls:
		var rect := control.get_global_rect()
		var label := "%s %s '%s'" % [what, control.get_class(), _caption(control)]
		var least := TouchLayout.MIN_TOUCH_SIZE - SLACK
		assert_true(rect.size.x >= least, "%s wide enough: %s" % [label, rect])
		assert_true(rect.size.y >= least, "%s tall enough: %s" % [label, rect])
		assert_true(rect.end.y <= PHONE.y + SLACK, "%s on screen: %s" % [label, rect])
	for node in root.find_children("*", "Control", true, false):
		var control := node as Control
		if control == null or not control.is_visible_in_tree():
			continue
		var rect := control.get_global_rect()
		var label := "%s %s" % [what, control.get_class()]
		assert_true(rect.position.x >= -SLACK, "%s inside the left edge: %s" % [label, rect])
		assert_true(rect.end.x <= PHONE.x + SLACK, "%s inside the right edge: %s" % [label, rect])


func _caption(control: Control) -> String:
	var button := control as Button
	if button != null:
		return button.text
	var edit := control as LineEdit
	if edit != null:
		return edit.placeholder_text
	return ""


func _message_box(screen: GameScreen) -> LineEdit:
	for node in screen.find_children("*", "LineEdit", true, false):
		var edit := node as LineEdit
		if edit != null and edit.placeholder_text == "Message":
			return edit
	return null


func _send_button(screen: GameScreen) -> Button:
	for node in screen.find_children("*", "Button", true, false):
		var button := node as Button
		if button != null and button.text == "Send":
			return button
	return null


## dp scaling: a 1080x2400 window at 420 dpi becomes 411x914 units; an unknown or low dpi leaves
## the size alone, so the scale never shrinks the UI.
func test_phone_content_size_is_window_in_dp() -> void:
	assert_eq(TouchLayout.density(160), 1.0)
	assert_almost_eq(TouchLayout.density(420), 2.625, 0.001)
	assert_eq(TouchLayout.phone_content_size(Vector2i(1080, 2400), 420), Vector2i(411, 914))
	assert_eq(TouchLayout.phone_content_size(Vector2i(1080, 2400), 0), Vector2i(1080, 2400))
	assert_eq(TouchLayout.phone_content_size(Vector2i(800, 1280), 120), Vector2i(800, 1280))


## Insets: a top cutout and the keyboard become UI units by the window-to-viewport ratio; the
## larger of the bottom system bar and the keyboard wins; an empty safe area is ignored.
func test_insets_clear_cutout_and_keyboard() -> void:
	var window := Rect2i(0, 0, 1080, 2400)
	var ui := Vector2(411, 914)
	var ratio := 914.0 / 2400.0
	var safe := Rect2i(0, 120, 1080, 2400 - 120 - 60)
	var clear := TouchLayout.insets(window, safe, 0, ui)
	assert_almost_eq(clear.y, 120.0 * ratio, 0.01, "top cutout")
	assert_almost_eq(clear.w, 60.0 * ratio, 0.01, "bottom bar without keyboard")
	assert_eq(clear.x, 0.0)
	assert_eq(clear.z, 0.0)
	var typing := TouchLayout.insets(window, safe, 900, ui)
	assert_almost_eq(typing.w, 900.0 * ratio, 0.01, "keyboard taller than the bar wins")
	assert_almost_eq(typing.y, 120.0 * ratio, 0.01, "cutout kept while typing")
	var unknown := TouchLayout.insets(window, Rect2i(), 600, ui)
	assert_eq(unknown.y, 0.0, "empty safe area ignored")
	assert_almost_eq(unknown.w, 600.0 * ratio, 0.01)
	assert_eq(TouchLayout.insets(Rect2i(), safe, 600, ui), Vector4.ZERO, "no window, no insets")


## The handheld orientation is portrait, and the PC stretch settings are unchanged by #59.
func test_portrait_on_handhelds_and_pc_stretch_unchanged() -> void:
	assert_eq(
		ProjectSettings.get_setting("display/window/handheld/orientation"),
		DisplayServer.SCREEN_PORTRAIT,
	)
	assert_eq(ProjectSettings.get_setting("display/window/stretch/mode"), "canvas_items")
	assert_eq(ProjectSettings.get_setting("display/window/stretch/aspect"), "expand")



## The safe area is read once and again only on a window change, while the keyboard height passed
## in each frame still changes the bottom inset straight away (review row 4 on PR 166).
func test_screen_insets_cache_safe_area() -> void:
	var reads: Array[int] = [0]
	var areas: Array[Rect2i] = [Rect2i(0, 100, 1000, 1900)]
	var reader := func() -> Rect2i:
		reads[0] += 1
		return areas[0]
	var insets := ScreenInsets.new(reader)
	var window := Rect2i(0, 0, 1000, 2000)
	var ui := Vector2(1000, 2000)
	assert_eq(reads[0], 1, "read once at start")
	assert_eq(insets.current(window, 0, ui), Vector4(0, 100, 0, 0))
	assert_eq(insets.current(window, 700, ui), Vector4(0, 100, 0, 700), "keyboard every frame")
	areas[0] = Rect2i(0, 50, 1000, 1950)
	assert_eq(insets.current(window, 0, ui).y, 100.0, "cached until the window changes")
	assert_eq(reads[0], 1, "frames do not read the safe area")
	insets.window_changed()
	assert_eq(reads[0], 2)
	assert_eq(insets.current(window, 0, ui).y, 50.0, "re-read after a window change")


## touch_sized raises a small minimum size to the touch size and keeps a larger one.
func test_touch_sized_keeps_larger_minimum() -> void:
	var small := Button.new()
	assert_eq(TouchLayout.touch_sized(small).custom_minimum_size, Vector2(48, 48))
	var wide := Button.new()
	wide.custom_minimum_size = Vector2(200, 10)
	assert_eq(TouchLayout.touch_sized(wide).custom_minimum_size, Vector2(200, 48))
	small.free()
	wide.free()


## The first-run screen fits a 360x740 phone with touch-sized controls.
func test_first_run_fits_phone() -> void:
	var frame := _frame()
	_first_run(frame)
	await wait_process_frames(3)
	_assert_fits_phone(frame, "first run")


## The game picker fits a 360x740 phone, game buttons, reload and sign-out all touch-sized.
func test_picker_fits_phone() -> void:
	var frame := _frame()
	var picker := _picker(frame)
	await wait_process_frames(3)
	var games := 0
	for control in _interactive(picker):
		var button := control as Button
		if button != null and button.text.contains("Seat"):
			games += 1
	assert_eq(games, 3, "every game listed")
	_assert_fits_phone(frame, "picker")


## With more games than fit a 360x740 phone, the list scrolls: Reload and Sign out stay on screen,
## the list area ends above them, and every game button can be scrolled fully into view there,
## passes a drag on to the scroll (mouse filter Pass) and can be pressed (#165).
func test_picker_long_list_scrolls_on_phone() -> void:
	var frame := _frame()
	var picker := _picker(frame, 30)
	watch_signals(picker)
	await wait_process_frames(3)
	var games: Array[Button] = []
	var bottom: Array[Button] = []
	for node in picker.find_children("*", "Button", true, false):
		var button := node as Button
		if button == null:
			continue
		if button.text.contains("Seat"):
			games.append(button)
		elif button.text == "Reload" or button.text == GamePickerScreen.SIGN_OUT_TEXT:
			bottom.append(button)
	assert_eq(games.size(), 30, "every game listed")
	assert_eq(bottom.size(), 2, "Reload and Sign out shown")
	var scrolls := picker.find_children("*", "ScrollContainer", true, false)
	assert_eq(scrolls.size(), 1, "one scrolling list")
	var scroll := scrolls[0] as ScrollContainer
	var view := scroll.get_global_rect()
	assert_true(view.position.y >= -SLACK, "list starts on screen: %s" % view)
	for button in bottom:
		var rect := button.get_global_rect()
		var least := TouchLayout.MIN_TOUCH_SIZE - SLACK
		assert_true(rect.size.y >= least, "'%s' touch-sized: %s" % [button.text, rect])
		assert_true(rect.end.y <= PHONE.y + SLACK, "'%s' on screen: %s" % [button.text, rect])
		assert_true(rect.position.y >= view.end.y - SLACK, "'%s' below the list" % button.text)
	assert_gt(
		games[games.size() - 1].get_global_rect().end.y, PHONE.y, "the list is taller than the phone",
	)
	for button in games:
		scroll.ensure_control_visible(button)
		await wait_process_frames(1)
		var rect := button.get_global_rect()
		assert_true(
			view.encloses(rect.grow(-SLACK)), "'%s' scrolls into view: %s" % [button.text, rect],
		)
		assert_true(rect.size.x <= PHONE.x, "'%s' fits the width" % button.text)
		assert_eq(
			button.mouse_filter, Control.MOUSE_FILTER_PASS,
			"'%s' passes a drag on to the scroll" % button.text,
		)
	games[games.size() - 1].pressed.emit()
	assert_signal_emitted(picker, "game_selected", "the last game can be chosen")


## The strip the composer's row lies in.
func _strip_of(edit: LineEdit) -> Rect2:
	return edit.get_parent_control().get_parent_control().get_global_rect()


## The game screen (header, map, inbox, composer) fits a 360x740 phone with touch-sized controls,
## and the composer is the bottom row.
func test_game_screen_fits_phone() -> void:
	var frame := _frame()
	var screen := _game_screen(frame)
	await wait_process_frames(3)
	_assert_fits_phone(frame, "game screen")
	var edit := _message_box(screen)
	assert_not_null(edit)
	assert_almost_eq(_strip_of(edit).end.y, PHONE.y, 1.0, "composer at the bottom")


## The game screen with "Supply" open and all ten goods full fits a 360x740 phone (#502).
func test_open_supply_fits_phone() -> void:
	var goods: Array[Dictionary] = []
	for good: String in [
		"grain", "fish", "logs", "stone", "ore", "gold", "food", "wood", "cut_stone", "metal",
	]:
		var cap := 200 if good == "gold" else 100
		goods.append({ "good": good, "amount": cap, "cap": cap })
	var frame := _frame()
	var screen := _game_screen(frame, goods)
	await wait_process_frames(3)
	for node in screen.find_children("*", "Button", true, false):
		var button := node as Button
		if button.text == GameScreen.SUPPLY_TEXT:
			button.button_pressed = true
	await wait_process_frames(3)
	var panels := screen.find_children("*", "GridContainer", true, false).filter(
		func(node: Node) -> bool: return node is SupplyPanel
	)
	assert_eq(panels.size(), 1, "the supply panel")
	var panel := panels[0] as SupplyPanel
	assert_true(panel.is_visible_in_tree(), "Supply is open")
	assert_eq(panel.get_child_count(), 10, "every good listed")
	_assert_fits_phone(frame, "game screen with Supply open")


## With the supply short of the next upkeep (#509) the marked button and, in "Supply", the warning
## wrapped over its lines fit a 360x740 phone, the composer on the screen.
func test_the_upkeep_warning_fits_a_phone() -> void:
	var frame := _frame()
	var api := FakeApiClient.new()
	var golden := FileAccess.get_file_as_string("res://tests/contract/view_seat0.json")
	api.queue(ApiResult.success(200, JSON.parse_string(golden)))
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = _service(api)
	screen.entry = entry
	frame.add_child(screen)
	await wait_process_frames(3)
	screen._supply_button.button_pressed = true
	await wait_process_frames(4)
	var warning := screen._upkeep.warning
	assert_true(warning.is_visible_in_tree(), "the golden view is short of food")
	assert_lte(warning.get_global_rect().end.x, PHONE.x + SLACK)
	_assert_fits_phone(frame, "game screen with a short upkeep")
	assert_almost_eq(_strip_of(_message_box(screen)).end.y, PHONE.y, 1.0, "composer at the bottom")


## The town's panel (#504), five full lines with their dropdowns and buttons and goods leaving, is
## no wider than the narrowest phone the game is laid out for.
func test_town_panel_fits_a_340_wide_phone() -> void:
	var view := GameView.parse(
		JSON.parse_string(FileAccess.get_file_as_string("res://tests/contract/view_seat0.json")),
	)
	# Full storage makes the widest amounts.
	for line in view.own_towns[0].lines:
		line.stored = line.capacity
	var panel := TownPanel.new()
	var frame := _frame()
	GameTheme.apply(frame, GamePalette.menu_of(0))
	frame.add_child(panel)
	panel.open(view, view.own_towns[0].space)
	panel.update_time(0)
	await wait_process_frames(3)
	assert_lt(panel.get_combined_minimum_size().x, 340.0)
	for node in panel.find_children("*", "Button", true, false):
		var button := node as Button
		assert_gte(button.size.y, TouchLayout.MIN_TOUCH_SIZE, button.text)
		assert_gte(button.size.x, TouchLayout.MIN_TOUCH_SIZE, button.text)


## In the game screen of a 360x740 phone the whole panel of a town shows without scrolling, under a
## header with the Build button in it, and the composer stays on the screen under it. The golden
## view's town is damaged: while its repair is asked about, that stays in reach on the map.
func test_the_whole_town_panel_shows_in_the_game_screen() -> void:
	var frame := _frame()
	GameTheme.apply(frame, GamePalette.menu_of(0))
	var api := FakeApiClient.new()
	var golden := FileAccess.get_file_as_string("res://tests/contract/view_seat0.json")
	var body: Dictionary = JSON.parse_string(golden)
	# A queued repair would not be asked about (#589).
	body["builds"] = []
	api.queue(ApiResult.success(200, body))
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = _service(api)
	screen.entry = entry
	frame.add_child(screen)
	await wait_process_frames(3)
	screen._on_space_tapped("-2,0")
	await wait_process_frames(4)
	assert_true(screen._repair_strip.visible, "a damaged town also asks about its repair")
	var repair := screen._repair_strip.repair_button().get_global_rect()
	assert_true(screen._map.get_global_rect().encloses(repair), "Repair is in reach: %s" % repair)
	screen._repair_strip.close_button().pressed.emit()
	await wait_process_frames(4)
	var panel := screen._town_panel.get_global_rect()
	var shown := screen._lists_scroll.get_global_rect()
	assert_true(screen._town_panel.is_visible_in_tree())
	assert_gte(panel.position.y, shown.position.y - SLACK, "the top of the panel")
	assert_lte(panel.end.y, shown.end.y + SLACK, "the bottom of the panel")
	_assert_fits_phone(frame, "game screen with a town open")
	assert_gte(screen._map.size.y, GameScreen.TOWN_MAP_STRIP - SLACK, "a strip of map stays")
	var open_height := screen._map.size.y
	screen.close_tap_panel()
	screen.set_inbox_collapsed(false)
	await wait_process_frames(3)
	assert_gt(screen._map.size.y, open_height, "the map has its share back")
	assert_almost_eq(screen._map.size.y, 2.0 * screen._below.size.y, 2.0)


## A town panel's title, which clips, still shows the longest town name (#457) whole on a 360x740
## phone, beside the next Wagon's count-down.
func test_the_longest_town_name_fits_the_town_panel() -> void:
	var frame := _frame()
	GameTheme.apply(frame, GamePalette.menu_of(0))
	var api := FakeApiClient.new()
	var golden := FileAccess.get_file_as_string("res://tests/contract/view_seat0.json")
	var body: Dictionary = JSON.parse_string(golden)
	var towns: Array = body["map"]["places"]["towns"]
	# The longest name in `server/src/world/town-names.ts`.
	towns[0]["name"] = "Thistlewhistle"
	api.queue(ApiResult.success(200, body))
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = _service(api)
	screen.entry = entry
	frame.add_child(screen)
	await wait_process_frames(3)
	screen._on_space_tapped(str(towns[0]["space"]))
	await wait_process_frames(4)
	var title := screen._town_panel._title
	assert_eq(title.text, "Thistlewhistle")
	var font := title.get_theme_font("font")
	var font_size := title.get_theme_font_size("font_size")
	var wide := font.get_string_size(title.text, HORIZONTAL_ALIGNMENT_LEFT, -1, font_size).x
	assert_true(screen._town_panel._next.visible, "the count-down takes its share of the line")
	assert_gte(title.size.x, wide, "the name is not cut off")


## The debug overlay is a top strip with a touch-sized button, and does not reach the composer.
func test_overlay_is_touch_sized_top_strip() -> void:
	var frame := _frame()
	var overlay := ServerCheckOverlay.new()
	frame.add_child(overlay)
	await wait_process_frames(2)
	var rect := overlay.get_global_rect()
	assert_eq(rect.position.y, 0.0, "at the top")
	assert_almost_eq(rect.size.x, PHONE.x, SLACK, "full width")
	assert_lt(rect.size.y, 100.0, "a thin strip")
	_assert_fits_phone(overlay, "overlay")


## With the screen inset as `main.gd` does on a debug phone build (a status bar at the top, the
## keyboard at the bottom, the server check strip showing a report), the message box and Send
## button sit fully between the strip and the keyboard, and come back down when it closes.
func test_composer_stays_above_keyboard() -> void:
	var frame := _frame()
	var screen := _game_screen(frame)
	var overlay := ServerCheckOverlay.new()
	overlay.check = ServerCheck.new(FakeApiClient.new(), "http://192.168.1.20:3000", "debug 0.1.0")
	frame.add_child(overlay)
	overlay.resized.connect(TouchLayout.below_strip.bind(screen, overlay))
	TouchLayout.below_strip(screen, overlay)
	await overlay.run_check()
	await wait_process_frames(3)
	assert_gt(overlay.size.y, TouchLayout.MIN_TOUCH_SIZE, "the report makes the strip taller")
	TouchLayout.apply_insets(frame, Vector4(0, STATUS_BAR, 0, KEYBOARD))
	await wait_process_frames(3)
	var strip_bottom := overlay.get_global_rect().end.y
	assert_almost_eq(screen.get_global_rect().position.y, strip_bottom, SLACK, "below the strip")
	var keyboard_top := PHONE.y - KEYBOARD
	for control: Control in [_message_box(screen), _send_button(screen)]:
		var rect := control.get_global_rect()
		assert_true(rect.end.y <= keyboard_top + SLACK, "above the keyboard: %s" % rect)
		assert_true(rect.position.y >= strip_bottom - SLACK, "below the strip: %s" % rect)
	TouchLayout.apply_insets(frame, Vector4(0, STATUS_BAR, 0, 0))
	await wait_process_frames(3)
	var edit := _message_box(screen)
	assert_almost_eq(_strip_of(edit).end.y, PHONE.y, 1.0, "back at the bottom")


## The recipient dropdown's list items are at least the touch size tall, like the buttons.
func test_recipient_popup_items_touch_sized() -> void:
	var frame := _frame()
	var screen := _game_screen(frame)
	await wait_process_frames(3)
	var picker: OptionButton = null
	for node in screen.find_children("*", "OptionButton", true, false):
		picker = node as OptionButton
	assert_not_null(picker)
	var popup := picker.get_popup()
	assert_gt(popup.item_count, 1, "several recipients to choose from")
	var panel := popup.get_theme_stylebox("panel")
	var content := popup.get_contents_minimum_size().y - panel.get_minimum_size().y
	var item_height := content / popup.item_count
	assert_true(
		item_height >= TouchLayout.MIN_TOUCH_SIZE - SLACK,
		"popup item %.1f tall" % item_height,
	)


## The first-run name box stays above the keyboard too: the column recentres in the area the inset
## leaves. The column centred on the whole phone already ends its controls above the keyboard, so
## the recentring is what shows the keyboard inset was applied.
func test_first_run_name_box_above_keyboard() -> void:
	var frame := _frame()
	var screen := _first_run(frame)
	await wait_process_frames(3)
	var column := _first_run_column(screen)
	assert_not_null(column, "the screen's centre container holds the column")
	if column == null:
		return
	assert_almost_eq(column.get_global_rect().get_center().y, PHONE.y / 2, 1.0, "centred")
	TouchLayout.apply_insets(frame, Vector4(0, 0, 0, KEYBOARD))
	await wait_process_frames(2)
	var keyboard_top := PHONE.y - KEYBOARD
	var column_rect := column.get_global_rect()
	assert_almost_eq(column_rect.get_center().y, keyboard_top / 2, 1.0, "recentred above keyboard")
	assert_true(column_rect.end.y <= keyboard_top + SLACK, "column above: %s" % column_rect)
	for control in _interactive(screen):
		var rect := control.get_global_rect()
		assert_true(rect.end.y <= keyboard_top + SLACK, "above the keyboard: %s" % rect)
