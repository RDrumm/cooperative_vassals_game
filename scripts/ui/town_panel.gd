class_name TownPanel
extends VBoxContainer
## What a tap on an own town opens below the map (#504): when its next Wagon leaves, one row per
## refining line (what it makes of what, how much a day it asks the hold for, how much of its
## input it has in storage and a switch under "Disable") and what leaves for the hold. It only
## shows what it is given and reports what the player pressed; the game screen sends it.

signal request_chosen(space: String, good: String, hours: int)
signal disable_toggled(space: String, good: String, disabled: bool)
signal close_pressed

const NEVER_TEXT := "Never"
const DAMAGED_TEXT := "Damaged: refining slowed"
const STOPPED_TEXT := "Damaged: no refining"
## The heading of the column of switches: a label on each would not fit a narrow phone.
const DISABLE_TEXT := "Disable"
const COLUMNS := 4
## The space between the picture of a stored good and its amount.
const STORED_GAP := 4


## One refining line's controls, kept while the panel shows the town, so that an open dropdown is
## not closed by a fresh view.
class Row:
	extends RefCounted
	var working: TextureRect
	var request: OptionButton
	## The picture of the good that `stored` counts: the line's input.
	var stored_icon: TextureRect
	var stored: Label
	var disable: CheckBox


## The town shown, or "" while closed.
var space: String = ""

var _title: Label
var _next: Label
var _damage: Label
var _grid: GridContainer
var _leaving: HFlowContainer
var _rows: Dictionary[String, Row] = { }
var _close: Button
var _next_wagon_at := -1
var _busy := false


func _init() -> void:
	visible = false
	size_flags_horizontal = Control.SIZE_EXPAND_FILL
	# Every line of height counts: the whole panel shows on a phone, under a wrapped header.
	add_theme_constant_override("separation", 0)
	var header := HBoxContainer.new()
	add_child(header)
	_title = Label.new()
	_title.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_title.clip_text = true
	header.add_child(_title)
	_next = Label.new()
	header.add_child(_next)
	_grid = GridContainer.new()
	_grid.columns = COLUMNS
	# The rows are touch-sized already; space between them would push the last off a phone.
	_grid.add_theme_constant_override("v_separation", 0)
	add_child(_grid)
	# Close takes the empty corner above the goods, where it costs no height of its own.
	_close = Button.new()
	_close.text = "Close"
	_close.size_flags_horizontal = Control.SIZE_SHRINK_BEGIN
	_close.pressed.connect(func() -> void: close_pressed.emit())
	_grid.add_child(TouchLayout.touch_sized(_close))
	# The damage shares this line: a line of its own would push the panel off a phone.
	var leaving_row := HBoxContainer.new()
	add_child(leaving_row)
	var heading := Label.new()
	heading.text = "Leaving for your hold:"
	leaving_row.add_child(heading)
	_damage = Label.new()
	_damage.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_damage.horizontal_alignment = HORIZONTAL_ALIGNMENT_RIGHT
	_damage.clip_text = true
	_damage.visible = false
	leaving_row.add_child(_damage)
	_leaving = HFlowContainer.new()
	add_child(_leaving)


## Opens for the own town on `at`, or closes when there is none there.
func open(view: GameView, at: String) -> void:
	if space != at:
		_clear_rows()
	space = at
	show_view(view)


func close() -> void:
	space = ""
	visible = false
	_clear_rows()


## Shows the town it was opened for as `view` has it now; closes when the view has none there.
func show_view(view: GameView) -> void:
	var town := view.own_town(space) if view != null and not space.is_empty() else null
	if town == null:
		close()
		return
	var title := MapMarkers.space_label(view, space)
	_title.text = title.left(1).to_upper() + title.substr(1)
	_next_wagon_at = town.next_wagon_at
	var damage := DamageState.own_place(view, space)
	_damage.visible = damage != null
	if damage != null:
		_damage.text = STOPPED_TEXT if damage.is_stopped() else DAMAGED_TEXT
	for line in town.lines:
		if not _rows.has(line.good):
			_add_row(view, line)
		_show_line(_rows[line.good], line)
	for child in _leaving.get_children():
		_leaving.remove_child(child)
		child.queue_free()
	for entry in town.leaving:
		_leaving.add_child(GoodIcons.amount_of(entry.good, entry.amount))
	if town.leaving.is_empty():
		var nothing := Label.new()
		nothing.text = "nothing yet"
		_leaving.add_child(nothing)
	visible = true


## Counts down to the next Wagon at `now_ms` of game time.
func update_time(now_ms: int) -> void:
	_next.visible = _next_wagon_at >= 0
	if _next.visible:
		_next.text = "Next Wagon in %s" % ServerClock.format_left(_next_wagon_at - now_ms)


## While a change is being sent, no other can be made.
func set_busy(busy: bool) -> void:
	_busy = busy
	for row: Row in _rows.values():
		row.request.disabled = busy
		row.disable.disabled = busy


func row(good: String) -> Row:
	return _rows.get(good)


## What the panel says of the town's damage, "" while it has none.
func damage_text() -> String:
	return _damage.text if _damage.visible else ""


func next_text() -> String:
	return _next.text


func close_button() -> Button:
	return _close


func leaving_box() -> HFlowContainer:
	return _leaving


func _clear_rows() -> void:
	_rows.clear()
	for child in _grid.get_children():
		if child == _close:
			continue
		_grid.remove_child(child)
		child.queue_free()


## The dropdown shows pieces a day; its items carry the hours the server knows them by.
func _add_row(view: GameView, line: TownState.Line) -> void:
	if _rows.is_empty():
		for heading: String in ["Deliver\na day", "In\nstorage", DISABLE_TEXT]:
			var label := Label.new()
			label.text = heading
			_grid.add_child(label)
	var made := Row.new()
	var goods := HBoxContainer.new()
	# A narrow gap: full storage must still fit a narrow phone.
	goods.add_theme_constant_override("separation", 2)
	goods.add_child(GoodIcons.picture(line.good))
	var arrow := Label.new()
	arrow.text = "->"
	goods.add_child(arrow)
	goods.add_child(GoodIcons.picture(line.output))
	made.working = GoodIcons.picture(GoodIcons.WORKING)
	goods.add_child(made.working)
	_grid.add_child(goods)
	made.request = OptionButton.new()
	for choice in view.request_choices:
		made.request.add_item(str(choice.per_day))
		made.request.set_item_metadata(made.request.item_count - 1, choice.hours)
	made.request.add_item(NEVER_TEXT)
	made.request.set_item_metadata(made.request.item_count - 1, 0)
	made.request.item_selected.connect(_on_request_selected.bind(line.good))
	TouchLayout.touch_sized_popup(made.request.get_popup())
	_grid.add_child(TouchLayout.touch_sized(made.request))
	var storage := HBoxContainer.new()
	storage.add_theme_constant_override("separation", STORED_GAP)
	made.stored_icon = GoodIcons.picture(line.good)
	storage.add_child(made.stored_icon)
	made.stored = Label.new()
	storage.add_child(made.stored)
	_grid.add_child(storage)
	made.disable = CheckBox.new()
	made.disable.toggled.connect(
		func(on: bool) -> void: disable_toggled.emit(space, line.good, on)
	)
	_grid.add_child(TouchLayout.touch_sized(made.disable))
	_rows[line.good] = made


func _show_line(shown: Row, line: TownState.Line) -> void:
	# Kept in its place while idle, so the row does not move.
	shown.working.modulate.a = 1.0 if line.working else 0.0
	for index in shown.request.item_count:
		if int(shown.request.get_item_metadata(index)) == line.request_hours:
			shown.request.select(index)
	shown.request.disabled = _busy
	shown.stored.text = "%d/%d" % [line.stored, line.capacity]
	shown.disable.set_pressed_no_signal(line.disabled)
	shown.disable.disabled = _busy


func _on_request_selected(index: int, good: String) -> void:
	var hours := int(_rows[good].request.get_item_metadata(index))
	request_chosen.emit(space, good, hours)
