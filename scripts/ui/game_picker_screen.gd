class_name GamePickerScreen
extends Control
## Lists the games this account has a seat in. The UI is built in code; the loading lives in
## `GameService`. The column fits a 360-unit (dp) wide phone in portrait, with touch-sized buttons
## (#59).

signal game_selected(entry: GameEntry)
## The debug-only "Sign out" button was pressed.
signal sign_out_requested

const SIGN_OUT_TEXT := "Sign out (debug)"

var service: GameService
## Shows the "Sign out" button. Only debug builds set it (`main.gd`); a release build never shows
## it, because a sign-out cannot be undone until account recovery exists (Milestone 10).
var show_sign_out: bool = false

var _list: VBoxContainer
var _status_label: Label


func _ready() -> void:
	set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	var center := CenterContainer.new()
	center.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	add_child(center)
	var column := VBoxContainer.new()
	column.custom_minimum_size = Vector2(320, 0)
	center.add_child(column)

	var title := Label.new()
	title.text = "Your games"
	title.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	column.add_child(title)

	_list = VBoxContainer.new()
	column.add_child(_list)

	_status_label = Label.new()
	_status_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	column.add_child(_status_label)

	var reload := Button.new()
	reload.text = "Reload"
	reload.pressed.connect(load_games)
	column.add_child(TouchLayout.touch_sized(reload))

	if show_sign_out:
		var sign_out := Button.new()
		sign_out.text = SIGN_OUT_TEXT
		sign_out.pressed.connect(_on_sign_out_pressed.bind(sign_out))
		column.add_child(TouchLayout.touch_sized(sign_out))
	load_games()


func _on_sign_out_pressed(button: Button) -> void:
	button.disabled = true
	sign_out_requested.emit()


func load_games() -> void:
	_status_label.text = "Loading..."
	var answer := await service.list_games()
	if not is_inside_tree():
		return
	var result: ApiResult = answer["result"]
	for child in _list.get_children():
		child.queue_free()
	if not result.ok:
		_status_label.text = result.error_message
		return
	var games: Array[GameEntry] = []
	games.assign(answer["games"])
	_status_label.text = "" if not games.is_empty() else "You have no games yet."
	for entry in games:
		var button := Button.new()
		button.text = "Game %s - %s" % [entry.game_id.substr(0, 8), GameEntry.seat_label(entry.seat)]
		button.pressed.connect(game_selected.emit.bind(entry))
		_list.add_child(TouchLayout.touch_sized(button))
