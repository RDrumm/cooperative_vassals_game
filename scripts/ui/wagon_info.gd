class_name WagonInfo
extends PanelContainer
## What a tap on a hex with Wagons shows (#503): whose each Wagon is, where it goes, what it
## carries (pictures with amounts, #504) and, for your own, how long until it arrives. It keeps
## following the Wagons it was opened for, and closes by its cross or when none of them is in the
## view any more, also by leaving the vision (#586). The map draws the path of each Wagon shown here
## (`MapView.add_wagon_info`, #549).

var _box: VBoxContainer
var _text := ""
var _close: Button
var _ids: Array[String] = []


func _init() -> void:
	visible = false
	mouse_force_pass_scroll_events = false
	var row := HBoxContainer.new()
	add_child(row)
	_box = VBoxContainer.new()
	_box.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	row.add_child(_box)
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


## What is said about one Wagon at `now_ms` of game time, goods in words: the popup shows the
## second line as pictures. One stopped by a fight has no time of arrival to count down to.
static func wagon_text(view: GameView, wagon: GameView.Wagon, now_ms: int) -> String:
	var own := wagon.seat == view.seat
	var whose := "Your Wagon" if own else "%s's Wagon" % GameEntry.seat_label(wagon.seat)
	var lines: PackedStringArray = [
		"%s to %s" % [whose, MapMarkers.space_label(view, wagon.travel.destination)],
		SupplyPanel.cargo_text(wagon.cargo),
	]
	if wagon.travel.waiting:
		lines.append("Waiting for a fight to end")
	elif wagon.arrives_at >= 0:
		lines.append("Arrives in %s" % ServerClock.format_left(wagon.arrives_at - now_ms))
	return "\n".join(lines)


## The ids of the Wagons the map draws in `space` at `now_ms`, own ones first.
static func ids_in(view: GameView, space: String, now_ms: int) -> Array[String]:
	var ids: Array[String] = []
	for wagon in view.wagons:
		if MapLayout.space_of(wagon.travel, now_ms) == space:
			ids.append(wagon.id)
	return ids


## The ids of the Wagons it is showing; empty while closed.
func shown_ids() -> Array[String]:
	return _ids


## Opens for the Wagons in `space`, or closes when there is none there.
func open(view: GameView, space: String, now_ms: int) -> void:
	_ids = ids_in(view, space, now_ms)
	refresh(view, now_ms)


## Shows the Wagons it was opened for as `view` has them at `now_ms`.
func refresh(view: GameView, now_ms: int) -> void:
	var shown: Array[GameView.Wagon] = []
	var texts: PackedStringArray = []
	for wagon in view.wagons:
		if _ids.has(wagon.id):
			shown.append(wagon)
			texts.append(wagon_text(view, wagon, now_ms))
	if texts.is_empty():
		close()
		return
	var text_now := "\n".join(texts)
	if _text != text_now:
		_text = text_now
		_show_wagons(view, shown, now_ms)
	visible = true


func _show_wagons(view: GameView, wagons: Array[GameView.Wagon], now_ms: int) -> void:
	for child in _box.get_children():
		_box.remove_child(child)
		child.queue_free()
	for wagon in wagons:
		var lines := wagon_text(view, wagon, now_ms).split("\n")
		_box.add_child(_line(lines[0]))
		var cargo := HFlowContainer.new()
		for entry in wagon.cargo:
			cargo.add_child(GoodIcons.amount_of(entry.good, entry.amount))
		_box.add_child(cargo)
		if lines.size() > 2:
			_box.add_child(_line("\n".join(lines.slice(2))))


static func _line(line_text: String) -> Label:
	var label := Label.new()
	label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	label.text = line_text
	return label


func close() -> void:
	_ids = []
	_text = ""
	visible = false


## What the popup says, goods in words.
func text() -> String:
	return _text


func close_button() -> Button:
	return _close
