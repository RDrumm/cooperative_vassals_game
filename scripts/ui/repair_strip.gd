class_name RepairStrip
extends PanelContainer
## What a tap on a damaged road, or on the player's own damaged town or building (#507), shows over
## the map (#530): what and where it is and a button that adds its repair to the build queue. Every
## tap on such a space asks, whatever else is there, except
## while a selected unit's destination is being chosen: that tap only sets the destination. It
## closes by its cross, by a tap elsewhere, once its repair is in the build queue, or once the view
## no longer shows anything there for the player to repair. It does not open for a space whose
## repair is already in the queue (#589).

signal repair_pressed(space: String)

var _label: Label
var _repair: Button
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
	_repair = Button.new()
	_repair.text = "Repair"
	_repair.theme_type_variation = GameTheme.MAIN_BUTTON
	_repair.pressed.connect(func() -> void: repair_pressed.emit(_space))
	row.add_child(TouchLayout.touch_sized(_repair))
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


## Opens for `space` when the view shows something the player may repair there that is not in the
## build queue yet, else closes.
func open(view: GameView, space: String) -> void:
	_space = space
	refresh(view)


func refresh(view: GameView) -> void:
	var nothing := _space.is_empty() or DamageState.repairable(view, _space).is_empty()
	if nothing or _is_queued(view, _space):
		close()
		return
	_label.text = "%s: %s" % [damage_text(view, _space), MapMarkers.space_label(view, _space)]
	visible = true


static func _is_queued(view: GameView, space: String) -> bool:
	for job in view.builds:
		if job.kind == "repair" and job.space == space:
			return true
	return false


## "Damaged road", "Fully damaged quarry" or "Damaged town and road".
static func damage_text(view: GameView, space: String) -> String:
	var place := DamageState.own_place(view, space)
	var lead := "Fully damaged" if place != null and place.is_stopped() else "Damaged"
	return "%s %s" % [lead, " and ".join(DamageState.repairable(view, space))]


func close() -> void:
	_space = ""
	visible = false


## Closes only while it still asks about `space`, not about one tapped since.
func close_for(space: String) -> void:
	if _space == space:
		close()


func text() -> String:
	return _label.text


func repair_button() -> Button:
	return _repair


func close_button() -> Button:
	return _close
