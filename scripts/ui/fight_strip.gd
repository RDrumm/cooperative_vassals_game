class_name FightStrip
extends PanelContainer
## What a tap on a space with a running fight shows over the map (#572): the penalties and the bonus
## that apply to it (`FightModifiers`), and a cross. It follows the view and closes by its cross,
## by a tap elsewhere, or once the fight is over. A tap that chooses a selected unit's destination
## opens nothing.

var _label: Label
var _close: Button
var _space: String = ""


func _init() -> void:
	visible = false
	mouse_force_pass_scroll_events = false
	var row := HBoxContainer.new()
	add_child(row)
	_label = Label.new()
	_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	row.add_child(_label)
	_close = Button.new()
	_close.text = "✕"
	_close.pressed.connect(close)
	row.add_child(TouchLayout.touch_sized(_close))
	# A touchpad pinch is not stopped by the mouse filter.
	gui_input.connect(
		func(event: InputEvent) -> void:
			if event is InputEventGesture:
				accept_event()
	)


## Opens for `space` when `view` shows a fight there, else closes.
func open(view: GameView, space: String) -> void:
	_space = space
	refresh(view)


func refresh(view: GameView) -> void:
	if view == null or not view.fights.has(_space):
		close()
		return
	_label.text = view.fights[_space].text(_has_own_soldier(view, _space))
	visible = true


static func _has_own_soldier(view: GameView, space: String) -> bool:
	for unit in view.own_units:
		if unit.fighting and unit.space == space:
			return true
	return false


func close() -> void:
	_space = ""
	visible = false


func text() -> String:
	return _label.text


func close_button() -> Button:
	return _close
