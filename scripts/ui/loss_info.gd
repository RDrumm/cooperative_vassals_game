class_name LossInfo
extends PanelContainer
## What a tap on a gravestone of the map shows (#454): the space, and who was lost there at what
## game time, newest first, with "Remove" (takes the stone off the map) and a cross (closes this and
## keeps the stone). It only reports "Remove"; the game screen remembers it. It closes by itself
## when the space has no stone left, and stays closed while the loss notice is about a loss that
## has its stone there (#589).

signal remove_pressed(unit_ids: Array[String])

## The most losses listed; the rest are counted.
const MAX_LINES := 4

## The space whose stone is shown, or "" while closed.
var space: String = ""

var _label: Label
var _remove: Button
var _close: Button
var _unit_ids: Array[String] = []


func _init() -> void:
	visible = false
	mouse_force_pass_scroll_events = false
	var row := HBoxContainer.new()
	add_child(row)
	_label = Label.new()
	_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	row.add_child(_label)
	_remove = Button.new()
	_remove.text = "Remove"
	_remove.pressed.connect(func() -> void: remove_pressed.emit(_unit_ids.duplicate()))
	row.add_child(TouchLayout.touch_sized(_remove))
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


static func info_text(view: GameView, at: String, losses: Array) -> String:
	var lines: Array[String] = ["Lost at %s" % MapMarkers.space_label(view, at)]
	for index in mini(losses.size(), MAX_LINES):
		var loss: GameView.Loss = losses[index]
		var unit: String = LossNotice.KIND_TEXTS.get(loss.kind, loss.kind.capitalize())
		var when := ServerClock.format_game_time(loss.lost_at)
		if not loss.cargo.is_empty():
			unit = "%s with %s" % [unit, SupplyPanel.cargo_text(loss.cargo)]
		if not loss.missing.is_empty():
			unit = "%s disbanded, not enough %s" % [unit, LossNotice.missing_text(loss)]
		lines.append("%s, game time %s" % [unit, when])
	if losses.size() > MAX_LINES:
		lines.append("and %d more" % (losses.size() - MAX_LINES))
	return "\n".join(lines)


## Shows the stone of `p_space`, or closes when there is none there or `noticed`, the loss notice's
## loss (null for none), is a loss a stone there stands for.
func show_space(
		view: GameView,
		p_space: String,
		now_ms: int,
		gone: SeenIds,
		noticed: GameView.Loss = null,
) -> void:
	var losses: Array = MapLossMarks.by_space(view, now_ms, gone).get(p_space, [])
	var told := noticed != null and noticed.space == p_space
	if losses.is_empty() or (told and MapLossMarks.KINDS.has(noticed.kind)):
		close()
		return
	space = p_space
	_unit_ids = []
	for loss: GameView.Loss in losses:
		_unit_ids.append(loss.unit_id)
	var text_now := info_text(view, space, losses)
	if _label.text != text_now:
		_label.text = text_now
	visible = true


func close() -> void:
	space = ""
	visible = false


func text() -> String:
	return _label.text


func remove_button() -> Button:
	return _remove


func close_button() -> Button:
	return _close
