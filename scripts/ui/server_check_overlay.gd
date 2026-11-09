class_name ServerCheckOverlay
extends PanelContainer
## A small corner control, shown in debug builds only, that runs the same `/health` check as
## `--check-server` and shows
## the build label, the server URL and the result, so a phone can be checked without a PC attached.

var check: ServerCheck

var _button: Button
var _label: Label
var _running: bool = false


func _ready() -> void:
	set_anchors_and_offsets_preset(Control.PRESET_BOTTOM_RIGHT, Control.PRESET_MODE_MINSIZE)
	var column := VBoxContainer.new()
	add_child(column)
	_label = Label.new()
	_label.visible = false
	_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_label.custom_minimum_size = Vector2(280, 0)
	column.add_child(_label)
	_button = Button.new()
	_button.text = "Check server"
	_button.pressed.connect(run_check)
	column.add_child(_button)


## Runs the check once at a time and shows the report.
func run_check() -> void:
	if _running or check == null:
		return
	_running = true
	_button.disabled = true
	_label.visible = true
	_label.text = "Checking ..."
	var outcome := await check.run()
	var report: String = outcome["report"]
	_label.text = report
	_button.disabled = false
	_running = false
