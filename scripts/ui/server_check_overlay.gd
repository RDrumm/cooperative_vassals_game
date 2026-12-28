class_name ServerCheckOverlay
extends PanelContainer
## A strip along the top, shown in debug builds only, that runs the same `/health` check as
## `--check-server` and shows the build label, the server URL and the result, so a phone can be
## checked without a PC attached. `main.gd` puts the screens below it, so it covers no button. The
## result goes away when its cross is pressed, or by itself after `RESULT_SECONDS` (#465).

## How long a result stays, in seconds.
const RESULT_SECONDS := 10.0

var check: ServerCheck

var _button: Button
var _label: Label
var _close: Button
var _expiry: Timer
var _running: bool = false


func _ready() -> void:
	theme = GameTheme.build(GamePalette.stone_menu())
	theme_type_variation = GameTheme.BAR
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
	_close = Button.new()
	_close.text = "✕"
	_close.visible = false
	_close.pressed.connect(close_result)
	row.add_child(TouchLayout.touch_sized(_close))
	_expiry = Timer.new()
	_expiry.one_shot = true
	_expiry.wait_time = RESULT_SECONDS
	_expiry.timeout.connect(close_result)
	add_child(_expiry)


## Takes the result off the screen; the button stays, so the check can be run again.
func close_result() -> void:
	_expiry.stop()
	_label.visible = false
	_close.visible = false


## Runs the check once at a time and shows the report.
func run_check() -> void:
	if _running or check == null:
		return
	_running = true
	_button.disabled = true
	# The last result's time must not end this one.
	close_result()
	_label.visible = true
	_label.text = "Checking ..."
	var outcome := await check.run()
	var report: String = outcome["report"]
	_label.text = report
	_close.visible = true
	_expiry.start()
	_button.disabled = false
	_running = false
