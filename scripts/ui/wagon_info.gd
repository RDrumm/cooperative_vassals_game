class_name WagonInfo
extends PanelContainer
## What a tap on a hex with Wagons shows (#503): whose each Wagon is, where it goes and what it
## carries, and for an own one when it arrives. It keeps following the Wagons it was opened for, and
## closes by its cross or when none of them is in the view any more.

var _label: Label
var _close: Button
var _ids: Array[String] = []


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


## The text for one Wagon.
static func wagon_text(view: GameView, wagon: GameView.Wagon) -> String:
	var own := wagon.seat == view.seat
	var whose := "Your Wagon" if own else "%s's Wagon" % GameEntry.seat_label(wagon.seat)
	var lines: PackedStringArray = [
		"%s to %s" % [whose, MapMarkers.space_label(view, wagon.travel.destination)],
		SupplyPanel.cargo_text(wagon.cargo),
	]
	if wagon.arrives_at >= 0:
		lines.append("Arrives at game time %s" % ServerClock.format_game_time(wagon.arrives_at))
	if wagon.travel.waiting:
		lines.append("Waiting for a fight to end")
	return "\n".join(lines)


## The ids of the Wagons the map draws in `space` at `now_ms`, own ones first.
static func ids_in(view: GameView, space: String, now_ms: int) -> Array[String]:
	var ids: Array[String] = []
	for wagon in view.wagons:
		if MapLayout.space_of(wagon.travel, now_ms) == space:
			ids.append(wagon.id)
	return ids


## Opens for the Wagons in `space`, or closes when there is none there.
func open(view: GameView, space: String, now_ms: int) -> void:
	_ids = ids_in(view, space, now_ms)
	refresh(view)


## Shows the Wagons it was opened for as `view` has them now.
func refresh(view: GameView) -> void:
	var texts: PackedStringArray = []
	for wagon in view.wagons:
		if _ids.has(wagon.id):
			texts.append(wagon_text(view, wagon))
	if texts.is_empty():
		close()
		return
	var text_now := "\n".join(texts)
	if _label.text != text_now:
		_label.text = text_now
	visible = true


func close() -> void:
	_ids = []
	visible = false


func text() -> String:
	return _label.text


func close_button() -> Button:
	return _close
