class_name ServerCheckOverlay
extends PanelContainer
## A strip along the top, shown in debug builds only, that runs the same `/health` check as
## `--check-server` and shows the build label, the server URL and the result, so a phone can be
## checked without a PC attached. `main.gd` puts the screens below it, so it covers no button.

var check: ServerCheck

var _button: Button
var _label: Label
var _running: bool = false


func _ready() -> void:
	set_anchors_and_offsets_preset(Control.PRESET_TOP_WIDE, Control.PRESET_MODE_MINSIZE)
	var row := HBoxContainer.new()
	add_child(row)
	_button = Button.new()
	_button.text = "Check server"
	_button.pressed.connect(run_check)
	row.add_child(TouchLayout.touch_sized(_button))
	_label = Label.new()
	_label.visible = false
	_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_label.vertical_alignment = VERTICAL_ALIGNMENT_CENTER
	row.add_child(_label)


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
