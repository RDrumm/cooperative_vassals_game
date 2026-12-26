extends GutTest
## Tests `KeyboardHeight` (#439): Android can report a keyboard height while no keyboard is open,
## and the screen must then keep no room for it, yet still follow a real keyboard open and closed.

var _reported: int = 0
var _focused: Control = null
var _keyboard: KeyboardHeight
var _real_reader: Callable


func after_each() -> void:
	TouchLayout.forget_keyboard()
	TouchLayout.read_reported_keyboard_px = _real_reader


func before_each() -> void:
	_real_reader = TouchLayout.read_reported_keyboard_px
	_reported = 0
	_focused = null
	_keyboard = KeyboardHeight.new(
		func() -> int: return _reported, func() -> Control: return _focused
	)


## A height reported while no text field was edited (the state after a notification tap) is ignored,
## so the bottom inset is only the system's own and the screen is filled.
func test_height_without_edited_field_leaves_no_gap() -> void:
	_reported = 1100
	assert_eq(_keyboard.current(), 0, "nothing focused")
	_focused = add_child_autofree(Button.new()) as Control
	assert_eq(_keyboard.current(), 0, "a button opens no keyboard")
	_focused = add_child_autofree(LineEdit.new()) as Control
	assert_eq(_keyboard.current(), 0, "a focused field that is not edited opens none")
	var window := Rect2i(0, 0, 1280, 2856)
	var clear := TouchLayout.insets(window, window, _keyboard.current(), Vector2(1280, 2856))
	assert_eq(clear.w, 0.0, "no room kept at the bottom")


## While a text field is edited the reported height counts, so the message bar moves up with the
## keyboard, and it still counts while the keyboard closes after editing ended (a tap on Send).
func test_height_follows_edited_field_open_and_closed() -> void:
	var field := _edited_field()
	_reported = 400
	assert_eq(_keyboard.current(), 400, "opening")
	_reported = 1100
	assert_eq(_keyboard.current(), 1100, "open")
	field.unedit()
	_focused = null
	_reported = 700
	assert_eq(_keyboard.current(), 700, "closing is followed, not jumped")
	_reported = 0
	assert_eq(_keyboard.current(), 0, "closed")
	_reported = 1100
	assert_eq(_keyboard.current(), 0, "a height after it closed is stale")


## A height left over when the edited field's screen is replaced (a notification tap opening a game
## while the old screen had the keyboard) is ignored.
func test_height_is_dropped_with_the_edited_fields_screen() -> void:
	var field := _edited_field()
	_reported = 1100
	assert_eq(_keyboard.current(), 1100)
	_focused = null
	field.free()
	assert_eq(_keyboard.current(), 0)


## `TouchLayout.keyboard_height()`, which the screens read, goes through the filter with the real
## focus owner: a reported height counts only while a real field has the keyboard.
func test_layout_height_is_filtered_by_the_real_focus() -> void:
	TouchLayout.read_reported_keyboard_px = func() -> int: return 1100
	assert_eq(TouchLayout.keyboard_height(), 0, "no field edited")
	var field := _edited_field()
	assert_eq(TouchLayout.keyboard_height(), 1100, "the focused field is edited")
	field.free()
	assert_eq(TouchLayout.keyboard_height(), 0, "the field is gone")


## Pausing the app ends the editing and drops the height, both while a field is edited and after it
## was (a tap on Send), so no gap is left on return from the app icon. Editing again follows the
## keyboard as before.
func test_app_pause_forgets_the_keyboard() -> void:
	TouchLayout.read_reported_keyboard_px = func() -> int: return 1100
	var main := (load("res://scripts/main.gd") as GDScript).new() as Control
	var field := _edited_field()
	assert_eq(TouchLayout.keyboard_height(), 1100)
	main.notification(Node.NOTIFICATION_APPLICATION_PAUSED)
	assert_false(field.is_editing(), "editing ended")
	assert_eq(TouchLayout.keyboard_height(), 0, "paused while editing")
	field.edit()
	assert_eq(TouchLayout.keyboard_height(), 1100, "followed again")
	field.unedit()
	assert_eq(TouchLayout.keyboard_height(), 1100, "closing after Send")
	main.notification(Node.NOTIFICATION_APPLICATION_PAUSED)
	assert_eq(TouchLayout.keyboard_height(), 0, "paused after Send")
	main.free()


## A `LineEdit` in the tree, being edited and reported as focused.
func _edited_field() -> LineEdit:
	var field := LineEdit.new()
	add_child_autofree(field)
	field.edit()
	assert_true(field.is_editing(), "the field is being edited")
	_focused = field
	return field
