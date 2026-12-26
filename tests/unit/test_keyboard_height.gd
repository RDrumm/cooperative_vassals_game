extends GutTest
## Tests `KeyboardHeight` (#439): Android can report a keyboard height while no keyboard is open,
## and the screen must then keep no room for it, yet still follow a real keyboard open and closed.

var _reported: int = 0
var _focused: Control = null
var _keyboard: KeyboardHeight


func before_each() -> void:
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


## A `LineEdit` in the tree, being edited and reported as focused.
func _edited_field() -> LineEdit:
	var field := LineEdit.new()
	add_child_autofree(field)
	field.edit()
	assert_true(field.is_editing(), "the field is being edited")
	_focused = field
	return field
