class_name ScreenInsets
extends RefCounted
## Phone insets for `main.gd` (#59): the display safe area only changes with the window, so it is
## read once and again on each `window_changed()`; the keyboard height has no signal and is passed
## in every frame. The maths is `TouchLayout.insets`.

var _read_safe_area: Callable
var _safe_area := Rect2i()


## `read_safe_area` returns the display safe area in screen pixels; tests pass a fake.
func _init(read_safe_area: Callable = Callable(DisplayServer, "get_display_safe_area")) -> void:
	_read_safe_area = read_safe_area
	window_changed()


## Re-reads the safe area. `main.gd` calls it when the window size changes.
func window_changed() -> void:
	_safe_area = _read_safe_area.call()


## The insets for this frame, from the cached safe area and the current keyboard height.
func current(window_rect: Rect2i, keyboard_px: int, ui_size: Vector2) -> Vector4:
	return TouchLayout.insets(window_rect, _safe_area, keyboard_px, ui_size)
