class_name CategoryButton
extends Button
## A button that opens and closes a category: a triangle before its centred text points right while
## it is closed and down while it is open. It takes the colour of the text.

## The space between the triangle and the text, in UI units.
const GAP := 9.0

var open: bool = false:
	set(value):
		open = value
		queue_redraw()


## The triangle's corners, from its own top left corner.
func mark() -> PackedVector2Array:
	return PackedVector2Array(GameTheme.OPEN_MARK if open else GameTheme.CLOSED_MARK)


func _draw() -> void:
	var font := get_theme_font("font")
	var font_size := get_theme_font_size("font_size")
	var text_width := font.get_string_size(text, HORIZONTAL_ALIGNMENT_LEFT, -1, font_size).x
	var corners := mark()
	var box := Rect2(corners[0], Vector2.ZERO)
	for corner in corners:
		box = box.expand(corner)
	var at := Vector2((size.x - text_width) / 2.0 - GAP - box.size.x, (size.y - box.size.y) / 2.0)
	var pressed := get_draw_mode() == DRAW_PRESSED or get_draw_mode() == DRAW_HOVER_PRESSED
	var color := get_theme_color("font_pressed_color" if pressed else "font_color")
	draw_colored_polygon(Transform2D(0.0, at.round()) * corners, color)
