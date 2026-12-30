extends GutTest
## Covers the rules of the visual style (#391), never its looks: colours live in `GamePalette`
## alone, every screen's controls take their looks from the shared theme, text can be read on every
## player's menus, red is no player's, what is on the map differs by more than colour, and every art
## file in the repository has its licence recorded.

const UI_FOLDER := "res://scripts/ui"
const ASSETS := "res://assets"
const STORE_PATH := "user://test_style_rules.json"
const GOLDEN := "res://tests/contract/view_seat0.json"
## The contrast WCAG asks of ordinary text (level AA).
const CONTRAST := 4.5


func after_all() -> void:
	RenderingServer.set_default_clear_color(
		ProjectSettings.get_setting("rendering/environment/defaults/default_clear_color") as Color
	)


func _luminance(color: Color) -> float:
	var linear := color.srgb_to_linear()
	return 0.2126 * linear.r + 0.7152 * linear.g + 0.0722 * linear.b


func _contrast(a: Color, b: Color) -> float:
	var high := maxf(_luminance(a), _luminance(b))
	var low := minf(_luminance(a), _luminance(b))
	return (high + 0.05) / (low + 0.05)


func _menus() -> Array[GamePalette.Menu]:
	var menus: Array[GamePalette.Menu] = [GamePalette.stone_menu()]
	for seat in GamePalette.PLAYERS.size():
		menus.append(GamePalette.menu_of(seat))
	return menus


func _session(api: FakeApiClient) -> Session:
	var store := SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	store.write("acc-1", "tok-1")
	var session := Session.new(api, store)
	session.load_saved()
	store.clear()
	return session


## `control` and every control put under it, without the parts the engine adds to its own controls.
func _controls(control: Control) -> Array[Control]:
	var found: Array[Control] = [control]
	for child in control.get_children():
		if child is Control:
			found.append_array(_controls(child as Control))
	return found


## Every screen of the game, in the tree and drawn once.
func _screens() -> Array[Control]:
	var first := FirstRunScreen.new()
	first.session = _session(FakeApiClient.new())
	var api := FakeApiClient.new()
	var picker := GamePickerScreen.new()
	picker.service = GameService.new(_session(api))
	var game_api := FakeApiClient.new()
	var golden: Variant = JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))
	game_api.queue(ApiResult.success(200, golden))
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 2
	entry.seat_count = 3
	var game := GameScreen.new()
	game.service = GameService.new(_session(game_api))
	game.entry = entry
	var check := ServerCheckOverlay.new()
	check.check = ServerCheck.new(FakeApiClient.new(), "http://localhost:3000", "debug 0.1.0")
	var credits := CreditsScreen.new()
	var screens: Array[Control] = [first, picker, game, check, credits]
	for screen in screens:
		add_child_autofree(screen)
	# Each category is built when first opened.
	for category in CreditsScreen.CATEGORIES:
		credits.toggle(category)
	await wait_process_frames(3)
	return screens


## No script or shader of the interface but `GamePalette` holds a colour, so changing one there
## changes it everywhere.
func test_colours_are_in_the_palette_alone() -> void:
	var literal := RegEx.create_from_string(
		"Color8?\\([\\d.\"]|Color\\.(?!WHITE\\b)[A-Z]{3,}|\\bvec4\\((?!0\\.0\\))[\\d., ]+\\)"
	)
	var files := 0
	for file in DirAccess.get_files_at(UI_FOLDER):
		if file == "game_palette.gd" or not file.get_extension() in ["gd", "gdshader"]:
			continue
		files += 1
		var found := literal.search(FileAccess.get_file_as_string(UI_FOLDER.path_join(file)))
		assert_null(found, "%s: %s" % [file, found.get_string() if found != null else ""])
	assert_gt(files, 10, "the folder was read")


## Every screen script in the folder is among the screens these tests look at, so a new one cannot
## go without the theme unseen.
func test_no_screen_is_left_out() -> void:
	var looked_at: Array[String] = []
	for screen: Control in await _screens():
		looked_at.append((screen.get_script() as Script).resource_path.get_file())
	for file in DirAccess.get_files_at(UI_FOLDER):
		if file.ends_with("_screen.gd"):
			assert_has(looked_at, file, "add it to _screens()")


## Every button, box, label and panel on every screen gets its looks from the screen's shared theme:
## none has a style or colour of its own.
func test_every_screen_uses_the_shared_theme() -> void:
	for screen: Control in await _screens():
		var name := (screen.get_script() as Script).get_global_name()
		assert_not_null(screen.theme, name)
		if screen.theme == null:
			continue
		var buttons := 0
		for control in _controls(screen):
			if control != screen:
				assert_null(control.theme, "%s: %s has its own theme" % [name, control])
			var item := ""
			if control is Button or control is LineEdit:
				item = "normal"
				buttons += 1
			elif control is PanelContainer:
				item = "panel"
			if not item.is_empty():
				assert_false(control.has_theme_stylebox_override(item), "%s: %s" % [name, control])
				var type := control.theme_type_variation
				if type.is_empty():
					type = "CheckBox" if control is CheckBox else "Button"
					type = "LineEdit" if control is LineEdit else type
					type = "PanelContainer" if control is PanelContainer else type
				assert_true(screen.theme.has_stylebox(item, type), "%s: no %s" % [name, type])
			assert_false(control.has_theme_color_override("font_color"), "%s: %s" % [name, control])
		assert_true(buttons > 0 or screen is ServerCheckOverlay, "%s has controls" % name)


## A game's menus are in the colour of the seat that is played, and seats past the last colour start
## over.
func test_a_game_has_the_colour_of_its_seat() -> void:
	var screens := await _screens()
	var bar := screens[2].theme.get_stylebox("panel", GameTheme.BAR) as StyleBoxFlat
	assert_eq(bar.bg_color, GamePalette.menu_of(2).bar)
	var count := GamePalette.PLAYERS.size()
	assert_eq(GamePalette.player(count + 1), GamePalette.player(1))
	assert_eq(GamePalette.menu_of(count + 1).bar, GamePalette.menu_of(1).bar)
	assert_eq(GamePalette.PLAYER_MENUS.size(), count)
	assert_eq(GamePalette.PLAYER_NAMES.size(), count)


## In every menu each text stands out from what it is written on.
func test_text_can_be_read_in_every_colour() -> void:
	var index := 0
	for menu in _menus():
		for ground: Color in [menu.bar, menu.page, menu.panel]:
			var got := _contrast(menu.text, ground)
			assert_gte(got, CONTRAST, "menu %d on %s" % [index, ground.to_html()])
		assert_gte(_contrast(menu.main_text, menu.main), CONTRAST, "menu %d main button" % index)
		index += 1
	for pair: Array in [
		[GamePalette.BUTTON_TEXT, GamePalette.BUTTON],
		[GamePalette.BUTTON_TEXT, GamePalette.SELECTION],
		[GamePalette.BUTTON_OFF_TEXT, GamePalette.BUTTON_OFF],
		[GamePalette.FIELD_HINT, GamePalette.FIELD],
		[GamePalette.WARNING_TEXT, GamePalette.WARNING],
		[GamePalette.WARNING_TEXT, GamePalette.NOTICE],
	]:
		assert_gte(_contrast(pair[0] as Color, pair[1] as Color), CONTRAST, str(pair))


## Red is kept for enemies and danger (designer, 2026-12-27): no player's colour comes near it.
func test_no_player_is_red() -> void:
	assert_lt(GamePalette.ENEMY.h, 0.04, "the enemy is red")
	for seat in GamePalette.PLAYERS.size():
		var color := GamePalette.player_color(seat)
		var turn := absf(color.h - GamePalette.ENEMY.h)
		var near := minf(turn, 1.0 - turn) < 0.06 and color.s > 0.4
		assert_false(near, GamePalette.PLAYER_NAMES[seat])


## The solid pixels of a picture, which is what is left of it without colours.
func _shape(picture: MapSprites.Picture) -> Array[bool]:
	var image := picture.texture.get_image()
	var shape: Array[bool] = []
	for y in image.get_height():
		for x in image.get_width():
			shape.append(image.get_pixel(x, y).a > 0.5)
	return shape


## Unit kinds and the raider have different outlines, the same for every player, and another seat's
## unit carries its seat number, so nobody has to tell them apart by colour.
func test_units_differ_by_more_than_colour() -> void:
	var shapes: Array[Array] = [_shape(MapSprites.raider())]
	for kind in MapSprites.UNIT_KINDS:
		var shape := _shape(MapSprites.unit(kind, 0))
		assert_false(shapes.has(shape), kind)
		shapes.append(shape)
		assert_eq(_shape(MapSprites.unit(kind, 5)), shape, "%s of another player" % kind)
	var view := GameView.new()
	view.spaces.assign(["0,0"])
	for seat in 2:
		var unit := GameView.Unit.new()
		unit.kind = "soldier"
		unit.space = "0,0"
		unit.seat = seat
		(view.own_units if seat == 0 else view.ally_units).append(unit)
	var labels: Array[String] = []
	for marker in MapMarkers.for_view(view):
		labels.append(MapView.unit_label(marker))
	assert_eq(labels, ["", "1"] as Array[String])


## Places differ by more than colour too: a claimed town has a flag, which an unclaimed one lacks,
## and the market, a hold and a town have different outlines.
func test_places_differ_by_more_than_colour() -> void:
	var shapes: Array[Array] = []
	for picture: MapSprites.Picture in [
		MapSprites.market(),
		MapSprites.hold(0),
		MapSprites.town(0),
		MapSprites.town(GameView.UNCLAIMED),
	]:
		var shape := _shape(picture)
		assert_false(shapes.has(shape))
		shapes.append(shape)


## The deposit kinds, timber and fish too, differ from one another and from the places by outline,
## not by colour alone, and a kind the client does not know is drawn as stone.
func test_deposits_differ_by_more_than_colour() -> void:
	var shapes: Array[Array] = [_shape(MapSprites.market()), _shape(MapSprites.town(0))]
	for kind: String in ["stone", "ore", "gold", "timber", "fish"]:
		var shape := _shape(MapSprites.deposit(kind))
		assert_false(shapes.has(shape), kind)
		shapes.append(shape)
	assert_same(MapSprites.deposit("marble"), MapSprites.deposit("stone"))


## Trees, hills and peaks stand on their own terrain and never on a road, in the water or at a
## place.
func test_features_keep_clear() -> void:
	var view := GameView.new()
	var kinds: Array[String] = ["forest", "hills", "mountains", "river", "lake"]
	for q in 5:
		for r in 4:
			var space := "%d,%d" % [q, r]
			view.spaces.append(space)
			view.terrain[space] = kinds[(q + r * 2) % kinds.size()]
	view.holds = { 0: "0,0" }
	var road := GameView.Edge.new()
	# From hills into mountains, both full of features.
	road.from_space = "1,0"
	road.to_space = "2,0"
	road.road_condition = 100.0
	view.edges.append(road)
	var ground: MapGround = autofree(MapGround.new())
	ground.show_view(view)
	assert_gt(ground.features.size(), 50)
	var start := MapLayout.unit_center(Vector2i(1, 0))
	var end := MapLayout.unit_center(Vector2i(2, 0))
	for feature in ground.features:
		var at := Vector2((feature[1] as Vector2i) - Vector2i(0, 3) - ground._origin)
		var unit := at / MapGround.PER_UNIT
		# A picture's middle is above the point it stands on.
		var middle := (at - Vector2(0, 4)) / MapGround.PER_UNIT
		var space := MapLayout.space_of_hex(MapLayout.hex_at(unit))
		assert_false(view.terrain[space] in ["river", "lake"] or space == "0,0", space)
		var gap := Geometry2D.get_closest_point_to_segment(middle, start, end).distance_to(middle)
		assert_gt(gap, 0.3, "off the road")


## The capital is a city and mountains stay mountains (designer, 2026-12-27): every capital hex is
## full of houses and a mountain hex keeps its peaks, also with a road straight through it.
func test_roads_do_not_empty_the_city_or_the_mountains() -> void:
	var view := GameView.new()
	for q in 4:
		view.spaces.append("%d,0" % q)
		view.terrain["%d,0" % q] = "open" if q < 2 else "mountains"
	view.capital.assign(["0,0", "1,0"])
	for q in 3:
		var road := GameView.Edge.new()
		road.from_space = "%d,0" % q
		road.to_space = "%d,0" % (q + 1)
		road.road_condition = 100.0
		view.edges.append(road)
	var ground: MapGround = autofree(MapGround.new())
	ground.show_view(view)
	var counts: Dictionary[String, int] = { }
	for feature in ground.features:
		var at := Vector2((feature[1] as Vector2i) - Vector2i(0, 3) - ground._origin)
		var space := MapLayout.space_of_hex(MapLayout.hex_at(at / MapGround.PER_UNIT))
		var picture: MapSprites.Picture = feature[0]
		var kind := MapSprites.CITY if view.capital.has(space) else "mountains"
		assert_has(MapSprites.features(kind), picture, space)
		counts[space] = counts.get(space, 0) + 1
	for space in view.spaces:
		assert_gte(counts.get(space, 0), 5, space)


## Every art file in the repository is named, with its licence and source, in the credits.
func test_every_asset_has_its_licence_recorded() -> void:
	var credits := FileAccess.get_file_as_string(ASSETS.path_join("CREDITS.md"))
	assert_true(credits.contains("Licence:"))
	var folders := DirAccess.get_directories_at(ASSETS)
	assert_gt(folders.size(), 0)
	for folder in folders:
		var path := ASSETS.path_join(folder)
		assert_true(FileAccess.file_exists(path.path_join("LICENSE.txt")), folder)
		for file in DirAccess.get_files_at(path):
			if file != "LICENSE.txt" and file.get_extension() != "import":
				assert_true(credits.contains("%s/%s" % [folder, file]), file)
	assert_eq(DirAccess.get_files_at(ASSETS), PackedStringArray(["CREDITS.md"]))


## Names on the map never get smaller than can be read on a phone, a place's is larger than a hex's
## number, and both stand out from their dark outline, outside the vision too.
func test_map_text_can_be_read() -> void:
	for radius: float in [MapView.NAME_MIN_SIZE, 45.0, MapCamera.MAX_HEX_SIZE]:
		assert_gte(MapView.name_size(radius, false), 10)
		assert_gt(MapView.name_size(radius, true), MapView.name_size(radius, false))
	for color: Color in [GamePalette.TEXT, GamePalette.QUIET_TEXT]:
		assert_gte(_contrast(color, Color(GamePalette.TEXT_OUTLINE, 1.0)), CONTRAST)
