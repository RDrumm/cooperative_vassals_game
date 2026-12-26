class_name KeyboardHeight
extends RefCounted
## The on-screen keyboard height the layout believes (#439). Godot 4.7.2 on Android only
## stores a new height while the keyboard animates, so a keyboard that goes without an animation
## in this app leaves the old height, and the screen keeps room for a keyboard that is not there
## (seen after a notification tap). Only the app's own text fields can open a keyboard, so the
## height counts only from the moment a `LineEdit` is edited until the height is 0 again (which
## keeps the screen following the closing keyboard), and not once that field is gone with its
## screen.
## Workaround for that engine behaviour. Remove when: a pinned Godot reports 0 whenever the
## keyboard is not shown.

var _read_px: Callable
var _read_focus: Callable
## The field that last had the keyboard, while its keyboard may still be on screen.
var _field: WeakRef = null


## `read_px` returns the reported height in screen pixels and `read_focus` the control with the
## focus (or null); tests pass fakes.
func _init(read_px: Callable, read_focus: Callable) -> void:
	_read_px = read_px
	_read_focus = read_focus


## The keyboard height in screen pixels to lay out for, 0 while no keyboard can be open.
func current() -> int:
	var reported: int = _read_px.call()
	var focused := _read_focus.call() as LineEdit
	if focused != null and focused.is_editing():
		_field = weakref(focused)
	elif reported <= 0:
		_field = null
	if _field == null:
		return 0
	var field := _field.get_ref() as LineEdit
	if field == null or not field.is_inside_tree():
		return 0
	return reported


## Ends the editing of the field with the keyboard and drops any reported height until a field is
## edited again. For an app pause: the keyboard may be gone on return with the old height left.
func forget() -> void:
	var fields: Array[LineEdit] = [_read_focus.call() as LineEdit]
	if _field != null:
		fields.append(_field.get_ref() as LineEdit)
	for field in fields:
		if field != null:
			field.unedit()
	_field = null
