class_name GamePickerScreen
extends Control
## Lists the games this account has a seat in. The UI is built in code; the loading lives in
## `GameService`. The column fits a 360-unit (dp) wide phone in portrait, with touch-sized buttons
## (#59). The column fills the screen height: the game list scrolls in the space between the title
## and the bottom buttons, so every game, Reload and the debug Sign out stay reachable however many
## games there are (#165).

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
	# Centres the column across the width and gives it the full height.
	var row := HBoxContainer.new()
	row.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	row.alignment = BoxContainer.ALIGNMENT_CENTER
	add_child(row)
	var column := VBoxContainer.new()
	column.custom_minimum_size = Vector2(320, 0)
	row.add_child(column)

	var title := Label.new()
	title.text = "Your games"
	title.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	column.add_child(title)

	var scroll := ScrollContainer.new()
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	scroll.follow_focus = true
	column.add_child(scroll)
	_list = VBoxContainer.new()
	_list.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll.add_child(_list)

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
		# Lets a drag that starts on a game button reach the scroll, so a finger can scroll the list.
		button.mouse_filter = Control.MOUSE_FILTER_PASS
		_list.add_child(TouchLayout.touch_sized(button))
