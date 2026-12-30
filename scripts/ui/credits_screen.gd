class_name CreditsScreen
extends Control
## Who made what, and under which licence (#517): categories that drop their content down when
## tapped, at most one open, and a Back button fixed at the bottom. A screen of its own that only
## says `back_requested`, so that the settings screen (#527) can open the same one.
## The art credits are read from `assets/CREDITS.md`, the only place they are written; the licences
## of the engine, the font and the engine's built-in libraries come from the engine itself. A
## category's content is built when it is first opened.
## Everything in the scrolling area passes the mouse on, so a finger can scroll from anywhere.

signal back_requested

const CATEGORIES: Array[String] = ["Art", "Engine", "Font", "Other components", "AI disclosure"]
const CREDITS_PATH := "res://assets/CREDITS.md"
const CLOSED_MARK := "\u25b6  "
const OPEN_MARK := "\u25bc  "
const AI_DISCLOSURE: Array[String] = [
	(
		"This game is made with AI. Most of its code, tests and documents were written by Claude, "
		+ "an AI model by Anthropic, under the direction of the game's designer."
	),
	(
		"The art pack and the font were made by people, not AI (see Art and Font). "
		+ "Minor alterations to the art were made by code that was written with AI."
	),
]
## The space between paragraphs, in UI units: the blank line of a text.
const PARAGRAPH_GAP := 12

## Opens a tapped link in the browser. Tests replace it, so that none is really opened.
var open_url: Callable = OS.shell_open
## The art credits file. Tests read other ones.
var credits_path: String = CREDITS_PATH

var _scroll: ScrollContainer
var _buttons: Dictionary[String, Button] = { }
## The panels of the categories that have been opened once.
var _panels: Dictionary[String, PanelContainer] = { }
var _list: VBoxContainer
## The open category, or "".
var _open: String = ""


func _ready() -> void:
	set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	GameTheme.apply(self, GamePalette.stone_menu())
	# The theme's boxes are a few pixels stretched: smoothed, a tall panel fades instead.
	texture_filter = CanvasItem.TEXTURE_FILTER_NEAREST
	# The same column as the list of games.
	var row := HBoxContainer.new()
	row.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	row.alignment = BoxContainer.ALIGNMENT_CENTER
	add_child(row)
	var column := VBoxContainer.new()
	column.custom_minimum_size = Vector2(320, 0)
	row.add_child(column)

	var title := _label(column, "Credits")
	title.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER

	_scroll = ScrollContainer.new()
	_scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	_scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_scroll.follow_focus = true
	column.add_child(_scroll)
	_list = VBoxContainer.new()
	_list.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_scroll.add_child(_list)
	for category in CATEGORIES:
		var button := Button.new()
		button.text = CLOSED_MARK + category
		button.pressed.connect(toggle.bind(category))
		button.mouse_filter = Control.MOUSE_FILTER_PASS
		_list.add_child(TouchLayout.touch_sized(button))
		_buttons[category] = button

	var back := Button.new()
	back.text = "Back"
	back.pressed.connect(back_requested.emit)
	column.add_child(TouchLayout.touch_sized(back))


## Opens `category`, closing the open one, or closes it if it is the open one.
func toggle(category: String) -> void:
	var was := _open
	if not was.is_empty():
		_panels[was].visible = false
		_buttons[was].text = CLOSED_MARK + was
		_open = ""
	if category == was:
		return
	if not _panels.has(category):
		_build(category)
	_open = category
	_panels[category].visible = true
	_buttons[category].text = OPEN_MARK + category
	# Closing a long category above moves this one up, maybe out of sight.
	_scroll.ensure_control_visible.call_deferred(_buttons[category])


func _build(category: String) -> void:
	var panel := PanelContainer.new()
	panel.mouse_filter = Control.MOUSE_FILTER_PASS
	_list.add_child(panel)
	_list.move_child(panel, _buttons[category].get_index() + 1)
	_panels[category] = panel
	var content := VBoxContainer.new()
	content.add_theme_constant_override("separation", PARAGRAPH_GAP)
	panel.add_child(content)
	match category:
		"Art":
			# A link is taller than its text, which is room enough between the lines.
			content.remove_theme_constant_override("separation")
			_build_art(content)
		"Engine":
			_heading(content, "Godot Engine")
			_text(content, Engine.get_license_text())
		"Font":
			_build_font(content)
		"Other components":
			_build_components(content)
		"AI disclosure":
			for paragraph in AI_DISCLOSURE:
				_label(content, paragraph)


func _build_art(content: VBoxContainer) -> void:
	var link_pattern := RegEx.create_from_string("<(https?://[^>]+)>")
	for entry: Dictionary in art_entries(FileAccess.get_file_as_string(credits_path)):
		_heading(content, str(entry["title"]))
		var items: Array[String] = []
		items.assign(entry["items"])
		for item in items:
			var text := link_pattern.sub(item, "", true).strip_edges().trim_suffix(",")
			_label(content, text)
			for found in link_pattern.search_all(item):
				_link(content, found.get_string(1))


## The entries of a credits file, as `{ "title": String, "items": Array[String] }`: each `## `
## heading, then each list item or paragraph under it with its lines joined. What comes before the
## first entry, and what follows a `### ` heading in an entry (notes for developers), is left out.
static func art_entries(markdown: String) -> Array[Dictionary]:
	var entries: Array[Dictionary] = []
	var items: Array[String] = []
	var shown := false
	var joins := false
	for line: String in markdown.replace("\r", "").split("\n"):
		var text := line.strip_edges().replace("`", "")
		if line.begins_with("## "):
			items = []
			entries.append({ "title": text.trim_prefix("## "), "items": items })
			shown = true
			joins = false
		elif line.begins_with("### "):
			shown = false
		elif text.is_empty():
			joins = false
		elif shown:
			if joins and not text.begins_with("- "):
				items[-1] += " " + text
			else:
				items.append(text.trim_prefix("- "))
			joins = true
	return entries


func _build_font(content: VBoxContainer) -> void:
	_heading(content, "Open Sans")
	var holders: Array[String] = []
	var licences: Array[String] = []
	for component: Dictionary in Engine.get_copyright_info():
		for part: Dictionary in component["parts"]:
			if not str(part["files"]).contains("OpenSans"):
				continue
			for holder: String in part["copyright"]:
				holders.append("Copyright " + holder)
			licences.append_array(licence_names(str(part["license"])))
	_label(content, "\n".join(holders))
	for licence in licences:
		_text(content, str(Engine.get_license_info()[licence]))


func _build_components(content: VBoxContainer) -> void:
	_heading(content, "Built into the Godot Engine")
	var named: Array[String] = []
	for component: Dictionary in Engine.get_copyright_info():
		var lines: Array[String] = [str(component["name"])]
		for part: Dictionary in component["parts"]:
			for holder: String in part["copyright"]:
				lines.append("Copyright " + holder)
			lines.append("Licence: " + str(part["license"]))
			for licence in licence_names(str(part["license"])):
				if not named.has(licence):
					named.append(licence)
		_label(content, "\n".join(lines))
	var texts := Engine.get_license_info()
	for licence in named:
		_heading(content, licence)
		_text(content, str(texts[licence]))


## The licences a component names, for example both of "Expat and Zlib" or "Apache-2.0 or Expat".
static func licence_names(expression: String) -> Array[String]:
	var names: Array[String] = []
	for either in expression.split(" or "):
		for licence in either.split(" and "):
			names.append(licence.strip_edges())
	return names


## The paragraphs of a licence text without the hard line breaks of its source. A line that starts a
## list item, a copyright line, a heading in capitals or a ruled line under a title stays a line
## of its own.
static func paragraphs(text: String) -> Array[String]:
	var own_line := RegEx.create_from_string(
		"^((\\d{1,2}(\\.\\d{1,2})*[.)]|\\(?([a-z]|[ivx]{1,4}|\\d{1,2})\\)|[ivx]{1,4}\\.|[*•o-])\\s"
		+ "|Copyright (\\([cC]\\)|©|\\d{4})|[-=]{3,}$)"
	)
	var ends_line := RegEx.create_from_string("^(Copyright (\\([cC]\\)|©|\\d{4})|[-=]{3,}$)")
	var found: Array[String] = []
	var current := ""
	var last := ""
	for line: String in text.replace("\r", "").split("\n"):
		var stripped := line.strip_edges()
		if stripped.is_empty():
			if not current.is_empty():
				found.append(current)
			current = ""
		elif current.is_empty():
			current = stripped
		elif (
			own_line.search(stripped) != null
			or ends_line.search(last) != null
			or (current == last and _is_heading(last))
		):
			current += "\n" + stripped
		else:
			current += " " + stripped
		last = stripped
	if not current.is_empty():
		found.append(current)
	return found


## A short first line in capitals, such as "PREAMBLE".
static func _is_heading(line: String) -> bool:
	return line.length() < 40 and line == line.to_upper() and line != line.to_lower()


## A long text, a label to each paragraph.
func _text(content: VBoxContainer, text: String) -> void:
	for paragraph in paragraphs(text):
		_label(content, paragraph)


func _heading(content: VBoxContainer, text: String) -> void:
	_label(content, text).horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER


func _label(parent: Control, text: String) -> Label:
	var label := Label.new()
	label.text = text
	label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	parent.add_child(label)
	return label


func _link(content: VBoxContainer, url: String) -> void:
	var link := LinkButton.new()
	link.text = url
	# An address is one long word: rather cut short than wider than a phone.
	link.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	link.theme_type_variation = GameTheme.LINK
	link.mouse_filter = Control.MOUSE_FILTER_PASS
	link.pressed.connect(_on_link_pressed.bind(url))
	content.add_child(TouchLayout.touch_sized(link))


func _on_link_pressed(url: String) -> void:
	open_url.call(url)
