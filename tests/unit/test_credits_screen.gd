extends GutTest
## Covers the Credits screen (#517): every entry and field of `assets/CREDITS.md` is shown, its
## links open (never really, here), the categories drop down one at a time, the engine's licences
## are all there without the hard wraps of their source, a finger can scroll from anywhere, and the
## list of games leads to the screen and back.

const OTHER_CREDITS := "user://test_credits_screen.md"
const STORE_PATH := "user://test_credits_screen.json"
const SEEN_PATH := "user://test_credits_screen_seen.json"


func after_all() -> void:
	DirAccess.remove_absolute(OTHER_CREDITS)
	RenderingServer.set_default_clear_color(
		ProjectSettings.get_setting("rendering/environment/defaults/default_clear_color") as Color
	)


func _screen(credits_path: String = CreditsScreen.CREDITS_PATH) -> CreditsScreen:
	var screen := CreditsScreen.new()
	screen.credits_path = credits_path
	add_child_autofree(screen)
	return screen


func _button(screen: Control, ending: String) -> Button:
	for node in screen.find_children("*", "Button", true, false):
		var button := node as Button
		if button != null and button.text.ends_with(ending):
			return button
	return null


## The texts of the labels and links that can be seen, in order, with spaces and line breaks as
## one space.
func _shown(screen: Control) -> String:
	var texts: Array[String] = []
	for node in screen.find_children("*", "Control", true, false):
		var control := node as Control
		if not control.is_visible_in_tree():
			continue
		if control is Label:
			texts.append((control as Label).text)
		elif control is LinkButton:
			texts.append((control as LinkButton).text)
	return _flat(" ".join(texts))


func _flat(text: String) -> String:
	return " ".join(text.replace("\n", " ").split(" ", false))


func _category(screen: Control, category: String) -> CategoryButton:
	return _button(screen, category) as CategoryButton


func _android_list() -> Dictionary:
	return JSON.parse_string(FileAccess.get_file_as_string(CreditsScreen.ANDROID_PATH))


## `text` without spaces, line breaks and the `*` of frames: what joining lines must keep.
func _letters(text: String) -> String:
	return text.replace("\r", "").replace("\n", "").replace(" ", "").replace("*", "")


func _links(screen: Control) -> Array[LinkButton]:
	var found: Array[LinkButton] = []
	for node in screen.find_children("*", "LinkButton", true, false):
		found.append(node as LinkButton)
	return found


## Every line of a credits file's entries, up to their developers' notes, is on the screen: its
## headings and words in the text, its addresses as links. Read here from the raw file, not with the
## screen's own reader, so that whatever is added to the file and not shown fails.
func _assert_file_is_shown(screen: CreditsScreen, path: String) -> void:
	var shown := _shown(screen)
	var linked: Array[String] = []
	for link in _links(screen):
		linked.append(link.text)
	var address := RegEx.create_from_string("<([^>]+)>")
	var in_entry := false
	var entries := 0
	for line: String in FileAccess.get_file_as_string(path).replace("\r", "").split("\n"):
		if line.begins_with("## "):
			in_entry = true
			entries += 1
		elif line.begins_with("### "):
			in_entry = false
		if not in_entry or line.begins_with("### "):
			continue
		for found in address.search_all(line):
			assert_has(linked, found.get_string(1), line)
		var words := address.sub(line, "", true).replace("`", "").strip_edges()
		words = words.trim_prefix("## ").trim_prefix("- ").trim_suffix(",")
		if not words.is_empty():
			assert_true(shown.contains(_flat(words)), "not shown: " + line)
	assert_gt(entries, 0, "the file has entries")


## The Art category shows everything the credits file says of each entry, with the source and
## licence as links, and neither the file's introduction nor its developers' notes.
func test_art_shows_every_entry_of_the_credits_file() -> void:
	var screen := _screen()
	screen.toggle("Art")
	await wait_process_frames(2)
	_assert_file_is_shown(screen, CreditsScreen.CREDITS_PATH)
	assert_eq(_links(screen).size(), 2)
	var shown := _shown(screen)
	for hidden: String in ["Files:", "tiles.png", ".gd", "Every file here", "For developers"]:
		assert_false(shown.contains(hidden), hidden)


## An entry and fields that the file gains later are shown too, a paragraph without a list mark
## among them.
func test_new_entries_and_fields_are_shown() -> void:
	var file := FileAccess.open(OTHER_CREDITS, FileAccess.WRITE)
	file.store_string(
		FileAccess.get_file_as_string(CreditsScreen.CREDITS_PATH)
		+ "\n## Another pack\n\n- Author: Someone\n- Thanks: a new field,\n  on two lines\n\n"
		+ "A closing paragraph.\n- Web: <https://example.test/pack>\n"
	)
	file.close()
	var screen := _screen(OTHER_CREDITS)
	screen.toggle("Art")
	await wait_process_frames(2)
	_assert_file_is_shown(screen, OTHER_CREDITS)


## A tapped link asks for its own address, once.
func test_links_open_their_address() -> void:
	var screen := _screen()
	var opened: Array[String] = []
	screen.open_url = func(url: String) -> void: opened.append(url)
	screen.toggle("Art")
	for link in _links(screen):
		link.pressed.emit()
	assert_eq(
		opened,
		[
			"http://toen.itch.io/toens-medieval-strategy",
			"https://creativecommons.org/licenses/by/4.0",
		] as Array[String]
	)


## The five categories start closed, in order; a tap opens one under its button and closes the
## other, a second tap closes it, and the marks follow. Nothing is built twice.
func test_one_category_is_open_at_a_time() -> void:
	var screen := _screen()
	var titles: Array[String] = []
	for node in screen.find_children("*", "Button", true, false):
		titles.append((node as Button).text)
	assert_eq(titles, CreditsScreen.CATEGORIES + (["Back"] as Array[String]))
	for category in CreditsScreen.CATEGORIES:
		assert_false(_category(screen, category).open, category)
	assert_eq(_shown(screen), "Credits")

	var art := _category(screen, "Art")
	var engine := _category(screen, "Engine")
	art.pressed.emit()
	assert_true(art.open)
	assert_true(_shown(screen).contains("Andre Mari Coppola"))
	var under := art.get_parent().get_child(art.get_index() + 1) as PanelContainer
	assert_not_null(under, "the content is right under its button")
	var children := art.get_parent().get_child_count()

	engine.pressed.emit()
	assert_false(art.open)
	assert_true(engine.open)
	assert_false(under.visible)
	assert_false(_shown(screen).contains("Andre Mari Coppola"))

	engine.pressed.emit()
	assert_false(engine.open)
	assert_eq(_shown(screen), "Credits")
	art.pressed.emit()
	assert_true(under.visible)
	assert_eq(art.get_parent().get_child_count(), children + 1, "only Engine's was added")


## The triangle before a category's name is drawn, not typed: it points right while closed and down
## while open, and every sign on the buttons is one the game's font has.
func test_marks_are_drawn_and_no_sign_is_missing_from_the_font() -> void:
	var screen := _screen()
	var art := _category(screen, "Art")
	var closed := art.mark()
	assert_gt(closed[1].x, closed[0].x, "points right")
	assert_eq(closed[1].y, (closed[0].y + closed[2].y) / 2.0)
	art.pressed.emit()
	var open := art.mark()
	assert_gt(open[2].y, open[0].y, "points down")
	assert_eq(open[2].x, (open[0].x + open[1].x) / 2.0)
	var font := art.get_theme_font("font")
	for node in screen.find_children("*", "Button", true, false):
		var text := (node as Button).text
		for index in text.length():
			assert_true(font.has_char(text.unicode_at(index)), text)


## Engine, Font and AI disclosure show the engine's licence, the font's copyright and licence, and
## the designer's words.
func test_engine_font_and_disclosure() -> void:
	var screen := _screen()
	screen.toggle("Engine")
	var shown := _shown(screen)
	assert_true(shown.contains("Godot Engine"))
	assert_true(shown.contains(_flat(Engine.get_license_text())))

	screen.toggle("Font")
	shown = _shown(screen)
	assert_true(shown.contains("Open Sans Copyright 2020, The Open Sans Project Authors"), shown)
	assert_true(shown.contains(_flat(str(Engine.get_license_info()["OFL-1.1"]))))

	screen.toggle("AI disclosure")
	assert_eq(
		_shown(screen),
		(
			"Credits This game is made with AI. Most of its code, tests and documents were written "
			+ "by Claude, an AI model by Anthropic, under the direction of the game's designer. The "
			+ "art pack and the font were made by people, not AI (see Art and Font). Minor "
			+ "alterations to the art were made by code that was written with AI."
		)
	)


## Every built-in component is listed with its copyright holders and licence, and the text of every
## licence any of them names follows.
func test_other_components_are_all_listed() -> void:
	var screen := _screen()
	screen.toggle("Other components")
	var shown := _shown(screen)
	var texts := Engine.get_license_info()
	for component: Dictionary in Engine.get_copyright_info():
		var lines: Array[String] = [str(component["name"])]
		for part: Dictionary in component["parts"]:
			for holder: String in part["copyright"]:
				lines.append("Copyright " + holder)
			lines.append("Licence: " + str(part["license"]))
			for licence in CreditsScreen.licence_names(str(part["license"])):
				assert_true(texts.has(licence), "no text for " + licence)
				var text := str(texts.get(licence, "-"))
				assert_true(_letters(shown).contains(_letters(text)), licence)
		assert_true(shown.contains(_flat("\n".join(lines))), lines[0])


## The boxed sections of a licence lose their frames of `*`, and a reference cut before its number
## stays one; neither loses a word.
func test_frames_and_cut_references() -> void:
	var boxed := (
		"*******\n*     *\n*  6. No Warranty  *\n*  -----  *\n"
		+ "*     *\n*  as it  *\n*  is  *\n*******\n"
	)
	assert_eq(
		CreditsScreen.paragraphs(boxed),
		["6. No Warranty\n-----", "as it is"] as Array[String]
	)
	assert_eq(
		CreditsScreen.paragraphs("by this Section 2(a)\n(4) never\n(5) next"),
		["by this Section 2(a)(4) never\n(5) next"] as Array[String]
	)
	for licence: String in ["MPL-2.0", "CC-BY-4.0"]:
		var text := str(Engine.get_license_info()[licence])
		var joined := "\n".join(CreditsScreen.paragraphs(text))
		assert_eq(_letters(joined), _letters(text), licence)
		assert_false(joined.contains("*  "), licence)
	var cc := "\n".join(CreditsScreen.paragraphs(str(Engine.get_license_info()["CC-BY-4.0"])))
	assert_true(cc.contains("Section 2(a)(4) never"))


## The Android app's push plugin is shown with its notice, and each library with its version and
## licence; the open licences' texts follow and the Android SDK's is linked.
func test_android_additions_are_all_listed() -> void:
	var screen := _screen()
	screen.toggle("Other components")
	var shown := _shown(screen)
	var listed := _android_list()
	var plugin: Dictionary = listed["plugin"]
	assert_true(shown.contains("%s %s" % [plugin["name"], plugin["version"]]))
	var notice := FileAccess.get_file_as_string(CreditsScreen.PLUGIN_NOTICE_PATH)
	assert_true(_letters(shown).contains(_letters(notice)), "the plugin's notice")
	var libraries: Array = listed["libraries"]
	assert_gt(libraries.size(), 2)
	for library: Dictionary in libraries:
		var head := "%s %s" % [library["name"], library["version"]]
		assert_true(shown.contains(head), head)
		var licence := str(library["licence"])
		assert_true(shown.contains("Licence: " + licence), licence)
		if library.has("copyright"):
			assert_true(shown.contains(str(library["copyright"])), head)
		if licence != CreditsScreen.ANDROID_SDK_LICENCE:
			var text := str(Engine.get_license_info()[licence])
			assert_true(_letters(shown).contains(_letters(text)), licence)
	assert_eq(_links(screen).size(), 1)
	assert_eq(_links(screen)[0].text, CreditsScreen.ANDROID_SDK_URL)


## The plugin's version and notice on the screen are those of the copy in the repository.
func test_plugin_notice_matches_the_vendored_plugin() -> void:
	var versions := DirAccess.get_directories_at("res://third_party/godotx-firebase")
	var plugin: Dictionary = _android_list()["plugin"]
	assert_eq(versions, PackedStringArray([str(plugin["version"])]))
	var vendored := "res://third_party/godotx-firebase/%s/LICENSE" % plugin["version"]
	assert_eq(
		FileAccess.get_file_as_string(CreditsScreen.PLUGIN_NOTICE_PATH).replace("\r", ""),
		FileAccess.get_file_as_string(vendored).replace("\r", "")
	)


## Each library the export script adds to a build, for the modules the presets turn on, is listed in
## the version it adds.
func test_listed_libraries_match_the_export_script() -> void:
	var script := FileAccess.get_file_as_string("res://addons/godotx_firebase/export_plugin.gd")
	var versions: Dictionary = { }
	for library: Dictionary in _android_list()["libraries"]:
		versions[library["name"]] = library["version"]
	var presets := ConfigFile.new()
	assert_eq(presets.load("res://export_presets.cfg"), OK)
	var added := 0
	for preset: String in ["preset.0.options", "preset.1.options"]:
		for module: String in ["core", "analytics", "crashlytics", "messaging"]:
			if not presets.get_value(preset, "firebase/enable_" + module, false):
				continue
			var artifact := RegEx.create_from_string(
				'"(com\\.google\\.firebase:firebase-%s):"' % ("common" if module == "core" else module)
			).search(script)
			var usual := RegEx.create_from_string(
				'"firebase/%s_version",[^}]*\\},\\s*"default_value": "([^"]+)"' % module
			).search(script)
			assert_not_null(artifact, module)
			assert_not_null(usual, module)
			var key := "firebase/%s_version" % module
			var version: String = presets.get_value(preset, key, usual.get_string(1))
			assert_eq(str(versions.get(artifact.get_string(1))), version, artifact.get_string(1))
			added += 1
	assert_eq(added, 4, "Core and Messaging in both presets")


## A licence's lines are joined within a paragraph; paragraphs, list items, copyright lines,
## headings in capitals and ruled titles stay apart.
func test_hard_wraps_are_joined() -> void:
	var text := (
		"Title\n=====\n\nCopyright (c) 2001 A.\nCopyright 2002 B\nsome words\nthat wrap\n\n"
		+ "1. first\nitem\n2. second\n* third\n(a) fourth\n\nPREAMBLE\nThe goals\n\n"
		+ "AS IS, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED\n"
	)
	assert_eq(
		CreditsScreen.paragraphs(text),
		[
			"Title\n=====",
			"Copyright (c) 2001 A.\nCopyright 2002 B\nsome words that wrap",
			"1. first item\n2. second\n* third\n(a) fourth",
			"PREAMBLE\nThe goals",
			"AS IS, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED",
		] as Array[String]
	)


## A finger drag that starts on any text, panel, link or button reaches the scrolling area, and what
## can be tapped is at least the touch size.
func test_a_finger_can_scroll_from_anywhere() -> void:
	var screen := _screen()
	for category in CreditsScreen.CATEGORIES:
		screen.toggle(category)
	await wait_process_frames(2)
	var scroll := screen.find_children("*", "ScrollContainer", true, false)[0] as ScrollContainer
	var list := scroll.get_child(0, false) as Control
	var inside: Array[Node] = list.find_children("*", "Control", true, false)
	assert_gt(inside.size(), 100)
	for node in inside + ([list] as Array[Node]):
		var control := node as Control
		assert_ne(control.mouse_filter, Control.MOUSE_FILTER_STOP, str(control))
	for node in screen.find_children("*", "BaseButton", true, false):
		var button := node as BaseButton
		assert_gte(button.custom_minimum_size.x, TouchLayout.MIN_TOUCH_SIZE, str(button))
		assert_gte(button.custom_minimum_size.y, TouchLayout.MIN_TOUCH_SIZE, str(button))


## On a 360 wide phone nothing is wider than the column, Back stays at the bottom below the
## scrolling area, and a category opened under a long one that closes is scrolled into view.
func test_fits_a_phone() -> void:
	var view := SubViewport.new()
	view.size = Vector2i(360, 780)
	add_child_autofree(view)
	var screen := CreditsScreen.new()
	view.add_child(screen)
	var scroll := screen.find_children("*", "ScrollContainer", true, false)[0] as ScrollContainer
	for category in CreditsScreen.CATEGORIES:
		screen.toggle(category)
		await wait_process_frames(3)
		var list := scroll.get_child(0, false) as Control
		assert_lte(list.size.x, scroll.size.x, category)
		assert_lte(scroll.size.x, 360.0, category)
		var back := _button(screen, "Back")
		assert_lte(back.get_global_rect().end.y, 780.0, category)
		assert_gte(back.get_global_rect().position.y, scroll.get_global_rect().end.y, category)
		var button := _button(screen, category)
		assert_true(scroll.get_global_rect().encloses(button.get_global_rect()), category)
	screen.toggle("AI disclosure")
	screen.toggle("Other components")
	await wait_process_frames(3)
	scroll.scroll_vertical = 100000
	await wait_process_frames(2)
	screen.toggle("AI disclosure")
	await wait_process_frames(3)
	var last := _button(screen, "AI disclosure")
	assert_true(scroll.get_global_rect().encloses(last.get_global_rect()), "scrolled into view")


## The list of games has Credits under Reload; pressing it opens the screen and Back returns.
func test_the_game_list_opens_credits_and_back_returns() -> void:
	var had_env := OS.has_environment(ServerConfig.ENV_NAME)
	var old_env := OS.get_environment(ServerConfig.ENV_NAME)
	OS.set_environment(ServerConfig.ENV_NAME, "https://credits-wiring.test")
	var main := WiredMain.new()
	main.transport = FakeTransportClient.new()
	add_child_autofree(main)
	SessionStore.new("https://credits-wiring.test", STORE_PATH).write("acc-1", "tok-1")
	main._session.load_saved()
	var empty := '{"games":[],"removed":[]}'
	main.transport.queue_answer(HTTPRequest.RESULT_SUCCESS, 200, empty)
	main._show_picker()
	var picker := main._current as GamePickerScreen
	var credits := _button(picker, "Credits")
	assert_eq(credits.get_index(), _button(picker, "Reload").get_index() + 1)
	credits.pressed.emit()
	assert_true(main._current is CreditsScreen)
	main.transport.queue_answer(HTTPRequest.RESULT_SUCCESS, 200, empty)
	_button(main._current, "Back").pressed.emit()
	assert_true(main._current is GamePickerScreen)
	DirAccess.remove_absolute(STORE_PATH)
	if had_env:
		OS.set_environment(ServerConfig.ENV_NAME, old_env)
	else:
		OS.unset_environment(ServerConfig.ENV_NAME)


## `Main` with the network and the identity file replaced.
class WiredMain:
	extends "res://scripts/main.gd"

	var transport: FakeTransportClient

	func _new_client(_url: String) -> HttpApiClient:
		return transport

	func _new_store(url: String) -> SessionStore:
		return SessionStore.new(url, STORE_PATH)

	func _seen_path() -> String:
		return SEEN_PATH
