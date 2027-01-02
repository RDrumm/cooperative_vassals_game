class_name GameTheme
extends RefCounted
## The one theme every screen uses (#391), built from `GamePalette`: the same boxes, buttons and
## text everywhere, in the player's colour inside a game and in stone outside one. A screen calls
## `apply` once; its controls then need no colours of their own, only a variation's name
## (`theme_type_variation`) where they are more than a plain button, label or panel. The font is
## the engine's own (Open Sans).

## The main button of a row, for example "Send".
const MAIN_BUTTON := &"MainButton"
## A button that is a box of text to read and press, for example a past fight.
const LIST_BUTTON := &"ListButton"
## A place name to press, for example where a past fight was (`PlaceLink`).
const PLACE_LINK := &"PlaceLink"
## A web address to tap, small enough to fit a phone.
const LINK := &"SmallLink"
## The strip along the top or bottom of a screen.
const BAR := &"BarPanel"
const WARNING := &"WarningPanel"
const NOTICE := &"NoticePanel"
## Text on a warning or a notice, which are dark in every menu.
const WARNING_LABEL := &"WarningLabel"

## The side of a "pixel" of the boxes, in UI units.
const PIXEL := 3
## The corners of the triangles that mark a category closed and open, in UI units. Drawn, because
## the font has no such signs.
const CLOSED_MARK: Array[Vector2] = [Vector2(0, 0), Vector2(11, 6), Vector2(0, 12)]
const OPEN_MARK: Array[Vector2] = [Vector2(0, 0), Vector2(12, 0), Vector2(6, 11)]
const CHECK_PICTURE: Array[String] = [
	"iiiiiiii",
	"iffffffi",
	"iffffkfi",
	"iffffkfi",
	"ifkfkffi",
	"iffkfffi",
	"iffffffi",
	"iiiiiiii",
]


## Gives a whole screen the menus of `menu`, background included.
static func apply(screen: Control, menu: GamePalette.Menu) -> void:
	screen.theme = build(menu)
	RenderingServer.set_default_clear_color(menu.page)


static func build(menu: GamePalette.Menu) -> Theme:
	var theme := Theme.new()
	theme.set_color("font_color", "Label", menu.text)
	_add_buttons(theme, menu)
	_add_links(theme, menu)
	_add_fields(theme, menu)
	_add_panels(theme, menu)
	_add_check_box(theme, menu)
	return theme


static func _add_buttons(theme: Theme, menu: GamePalette.Menu) -> void:
	var on := box(menu.main, menu.ink, menu.main.darkened(0.28), menu.main)
	var off := box(GamePalette.BUTTON_OFF, menu.ink, GamePalette.BUTTON_OFF, GamePalette.BUTTON_OFF)
	var plain := box(GamePalette.BUTTON, menu.ink, GamePalette.BUTTON, GamePalette.BUTTON_LOW)
	var bright := GamePalette.BUTTON_HOVER
	var hover := box(bright, menu.ink, bright, GamePalette.BUTTON_LOW)
	_set_button(theme, &"Button", [plain, hover, on, off], [GamePalette.BUTTON_TEXT, menu.main_text])
	var lit := menu.main.lightened(0.12)
	var main_hover := box(lit, menu.ink, menu.main.darkened(0.2), lit)
	theme.set_type_variation(MAIN_BUTTON, &"Button")
	_set_button(theme, MAIN_BUTTON, [on, main_hover, on, off], [menu.main_text, menu.main_text])
	var row := box(menu.panel, menu.ink, menu.rim, menu.rim, menu.rim)
	theme.set_type_variation(LIST_BUTTON, &"Button")
	_set_button(theme, LIST_BUTTON, [row, row, row, row], [menu.text, menu.text])
	var bare := StyleBoxEmpty.new()
	bare.set_content_margin_all(PIXEL * 2)
	# Low in its touch area, so a place line reads as the head of what is under it.
	bare.content_margin_top = PIXEL * 7
	bare.content_margin_bottom = 0
	theme.set_type_variation(PLACE_LINK, &"Button")
	_set_button(theme, PLACE_LINK, [bare, bare, bare, bare], [menu.text, menu.text])
	theme.set_stylebox("focus", PLACE_LINK, bare)
	var focus := StyleBoxFlat.new()
	focus.draw_center = false
	focus.border_color = menu.rim
	focus.set_border_width_all(PIXEL)
	theme.set_stylebox("focus", "Button", focus)
	theme.set_stylebox("focus", "LineEdit", focus)


## `boxes` are the normal, hover, pressed and disabled ones, `texts` the normal and pressed colours.
static func _set_button(theme: Theme, type: StringName, boxes: Array, texts: Array) -> void:
	var states: Array[String] = ["normal", "hover", "pressed", "disabled"]
	for index in states.size():
		var style: StyleBox = boxes[index]
		theme.set_stylebox(states[index], type, style)
	var pressed: StyleBox = boxes[2]
	theme.set_stylebox("hover_pressed", type, pressed)
	var normal_text: Color = texts[0]
	var pressed_text: Color = texts[1]
	for state: String in ["font_color", "font_hover_color", "font_focus_color"]:
		theme.set_color(state, type, normal_text)
	for state: String in ["font_pressed_color", "font_hover_pressed_color"]:
		theme.set_color(state, type, pressed_text)
	theme.set_color("font_disabled_color", type, GamePalette.BUTTON_OFF_TEXT)


static func _add_links(theme: Theme, menu: GamePalette.Menu) -> void:
	theme.set_type_variation(LINK, &"LinkButton")
	theme.set_font_size("font_size", LINK, 13)
	for state: String in ["font_color", "font_hover_color", "font_focus_color"]:
		theme.set_color(state, LINK, menu.text)
	theme.set_color("font_pressed_color", LINK, menu.text)


static func _add_fields(theme: Theme, menu: GamePalette.Menu) -> void:
	var field := box(GamePalette.FIELD, menu.ink, GamePalette.FIELD, GamePalette.FIELD)
	theme.set_stylebox("normal", "LineEdit", field)
	theme.set_stylebox("read_only", "LineEdit", field)
	theme.set_color("font_color", "LineEdit", GamePalette.BUTTON_TEXT)
	theme.set_color("font_uneditable_color", "LineEdit", GamePalette.BUTTON_TEXT)
	theme.set_color("font_selected_color", "LineEdit", GamePalette.BUTTON_TEXT)
	theme.set_color("font_placeholder_color", "LineEdit", GamePalette.FIELD_HINT)
	theme.set_color("caret_color", "LineEdit", GamePalette.BUTTON_TEXT)
	theme.set_color("selection_color", "LineEdit", GamePalette.SELECTION)


static func _add_panels(theme: Theme, menu: GamePalette.Menu) -> void:
	var panel := box(menu.panel, menu.ink, menu.rim, menu.rim, menu.rim)
	theme.set_stylebox("panel", "PanelContainer", panel)
	theme.set_stylebox("panel", "PopupMenu", panel)
	theme.set_color("font_color", "PopupMenu", menu.text)
	theme.set_color("font_hover_color", "PopupMenu", menu.main_text)
	theme.set_stylebox("hover", "PopupMenu", _flat(menu.main, menu.main, 0))
	var strips: Dictionary[StringName, Color] = {
		BAR: menu.bar,
		WARNING: GamePalette.WARNING,
		NOTICE: GamePalette.NOTICE,
	}
	for strip in strips:
		theme.set_type_variation(strip, &"PanelContainer")
		theme.set_stylebox("panel", strip, _flat(strips[strip], menu.ink, PIXEL))
	theme.set_type_variation(WARNING_LABEL, &"Label")
	theme.set_color("font_color", WARNING_LABEL, GamePalette.WARNING_TEXT)
	theme.set_stylebox("scroll", "VScrollBar", _flat(menu.page, menu.page, 0))
	for state: String in ["grabber", "grabber_highlight", "grabber_pressed"]:
		theme.set_stylebox(state, "VScrollBar", _flat(menu.rim, menu.rim, 0))


## A check box is its text with a box before it, not a button.
static func _add_check_box(theme: Theme, menu: GamePalette.Menu) -> void:
	var empty := StyleBoxEmpty.new()
	empty.set_content_margin_all(PIXEL)
	_set_button(theme, &"CheckBox", [empty, empty, empty, empty], [menu.text, menu.text])
	var side := CHECK_PICTURE.size()
	for on: bool in [true, false]:
		var image := Image.create_empty(side, side, false, Image.FORMAT_RGBA8)
		for y in side:
			for x in side:
				var part := CHECK_PICTURE[y][x]
				var ink := part == "i" or (on and part == "k")
				image.set_pixel(x, y, menu.ink if ink else GamePalette.FIELD)
		image.resize(side * PIXEL, side * PIXEL, Image.INTERPOLATE_NEAREST)
		var icon := ImageTexture.create_from_image(image)
		theme.set_icon("checked" if on else "unchecked", "CheckBox", icon)


## A strip that reaches from side to side, with an ink line at its bottom.
static func _flat(fill: Color, line: Color, line_width: int) -> StyleBoxFlat:
	var style := StyleBoxFlat.new()
	style.bg_color = fill
	style.border_color = line
	style.border_width_bottom = line_width
	# Little room around it: a small phone with its keyboard open has none to spare.
	style.set_content_margin_all(PIXEL)
	style.content_margin_bottom = 1 + line_width
	return style


## A box of big pixels: an ink frame without its corners, a line under its top edge, one above its
## bottom edge and, for a panel, one inside its sides.
static func box(
		fill: Color,
		ink: Color,
		top: Color,
		bottom: Color,
		sides: Color = fill,
) -> StyleBoxTexture:
	var side := 7
	var image := Image.create_empty(side, side, false, Image.FORMAT_RGBA8)
	image.fill(ink)
	image.fill_rect(Rect2i(1, 1, side - 2, side - 2), sides)
	image.fill_rect(Rect2i(2, 1, side - 4, side - 2), fill)
	image.fill_rect(Rect2i(1, 1, side - 2, 1), top)
	image.fill_rect(Rect2i(1, side - 2, side - 2, 1), bottom)
	for corner: Vector2i in [Vector2i(0, 0), Vector2i(6, 0), Vector2i(0, 6), Vector2i(6, 6)]:
		image.set_pixelv(corner, GamePalette.CLEAR)
	image.resize(side * PIXEL, side * PIXEL, Image.INTERPOLATE_NEAREST)
	var style := StyleBoxTexture.new()
	style.texture = ImageTexture.create_from_image(image)
	style.set_texture_margin_all(PIXEL * 2)
	style.set_content_margin_all(PIXEL * 2)
	return style
