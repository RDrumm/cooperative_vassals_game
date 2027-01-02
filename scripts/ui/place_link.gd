class_name PlaceLink
extends Button
## A place name to press: underlined text without a box, in an area big enough to touch (#458). A
## drag that starts on it scrolls the list it is in.


func _init() -> void:
	theme_type_variation = GameTheme.PLACE_LINK
	alignment = HORIZONTAL_ALIGNMENT_LEFT
	size_flags_horizontal = Control.SIZE_SHRINK_BEGIN
	mouse_filter = Control.MOUSE_FILTER_PASS
	TouchLayout.touch_sized(self)


## The underline, where the font has it under the button's line of text.
func _draw() -> void:
	var font := get_theme_font("font")
	var font_size := get_theme_font_size("font_size")
	var style := get_theme_stylebox("normal")
	var left := style.get_margin(SIDE_LEFT)
	var top := style.get_margin(SIDE_TOP)
	var room := size.y - top - style.get_margin(SIDE_BOTTOM)
	var width := font.get_string_size(text, HORIZONTAL_ALIGNMENT_LEFT, -1, font_size).x
	var baseline := top + (room - font.get_height(font_size)) / 2.0 + font.get_ascent(font_size)
	var thickness := maxf(1.0, font.get_underline_thickness(font_size))
	var y := roundf(baseline + font.get_underline_position(font_size))
	draw_rect(Rect2(left, y, width, thickness), get_theme_color("font_color"))
