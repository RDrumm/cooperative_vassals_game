class_name FirstRunScreen
extends Control
## Asks for a display name and registers. The UI is built in code; the logic lives in `Session`.
## The column fits a 360-unit (dp) wide phone in portrait, with touch-sized controls (#59).

signal registered

var session: Session
var notice: String = ""

var _name_edit: LineEdit
var _start_button: Button
var _status_label: Label


func _ready() -> void:
	set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	GameTheme.apply(self, GamePalette.stone_menu())
	var center := CenterContainer.new()
	center.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	add_child(center)
	var column := VBoxContainer.new()
	column.custom_minimum_size = Vector2(320, 0)
	center.add_child(column)

	var title := Label.new()
	title.text = "Choose your name"
	title.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	column.add_child(title)

	_name_edit = LineEdit.new()
	_name_edit.placeholder_text = "Display name"
	_name_edit.max_length = NameRules.MAX_LENGTH
	_name_edit.text_submitted.connect(_on_text_submitted)
	column.add_child(TouchLayout.touch_sized(_name_edit))

	_start_button = Button.new()
	_start_button.text = "Start"
	_start_button.theme_type_variation = GameTheme.MAIN_BUTTON
	_start_button.pressed.connect(submit)
	column.add_child(TouchLayout.touch_sized(_start_button))

	_status_label = Label.new()
	_status_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_status_label.text = notice
	column.add_child(_status_label)
	_name_edit.grab_focus()


## Registers with the name currently typed. Shows the server message when it fails.
func submit() -> void:
	_start_button.disabled = true
	_status_label.text = "Registering..."
	var result := await session.register(_name_edit.text)
	if result.ok:
		registered.emit()
		return
	_status_label.text = result.error_message
	_start_button.disabled = false


func status_text() -> String:
	return _status_label.text


func set_name_text(value: String) -> void:
	_name_edit.text = value


func is_busy() -> bool:
	return _start_button.disabled


func _on_text_submitted(_text: String) -> void:
	submit()
