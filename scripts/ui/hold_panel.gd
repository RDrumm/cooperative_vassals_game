class_name HoldPanel
extends VBoxContainer
## What the header's "Recruit" button opens below the map (#508, #588): for Soldiers and Scouts a
## button that queues one, with its cost, its training time and what the supply lacks of it, then
## the training queue with the time left and a cross that cancels. Nothing above a Train button
## changes height with the queue or the supply, so the buttons stay where they are. It only shows
## what it is given and reports what the player pressed; the game screen sends it.

signal train_pressed(kind: String)
signal cancel_pressed(job_id: String)
signal close_pressed

## The title doubles as the queue's count, so that the queue starts high enough on a phone.
const COUNT_TEXT := "Your hold: %d of %d queued"
const FULL_TEXT := "Your hold: queue full (%d of %d)"
const EMPTY_TEXT := "Nobody in training."


## One kind's controls, kept while the panel is open, so that a fresh view does not replace a
## button under the player's finger.
class Row:
	extends RefCounted
	var train: Button
	var price: HFlowContainer
	var short: Label
	## Unseen, holds the longest text `short` can have, so that `short` coming moves nothing.
	var room: Label


var _rows: Dictionary[String, Row] = { }
var _offers: VBoxContainer
var _heading: Label
var _queue_box: VBoxContainer
var _close: Button
var _state: TrainingState = TrainingState.new()
var _job_labels: Array[Label] = []
var _cancels: Dictionary[String, Button] = { }
var _busy := false


func _init() -> void:
	visible = false
	size_flags_horizontal = Control.SIZE_EXPAND_FILL
	var header := HBoxContainer.new()
	add_child(header)
	_heading = _line(header, "")
	_heading.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_close = Button.new()
	_close.text = "Close"
	_close.pressed.connect(func() -> void: close_pressed.emit())
	header.add_child(TouchLayout.touch_sized(_close))
	_offers = VBoxContainer.new()
	add_child(_offers)
	_queue_box = VBoxContainer.new()
	add_child(_queue_box)


## "Soldier" for "soldier".
static func unit_name(kind: String) -> String:
	return kind.left(1).to_upper() + kind.substr(1)


## "Not enough: 5 more Gold, 10 more Food".
static func short_text(lacking: Array[GameView.Cargo]) -> String:
	var parts: PackedStringArray = []
	for entry in lacking:
		parts.append("%d more %s" % [entry.amount, SupplyPanel.good_name(entry.good)])
	return "Not enough: %s" % ", ".join(parts)


## "1. Soldier: 3 h 12 min left" for the unit in training, "2. Scout: waiting" for the others;
## `now_ms` is game time. The time is rounded up, so it never reads "0 min".
static func job_text(index: int, job: TrainingState.Job, now_ms: int) -> String:
	var state := "waiting"
	if job.finishes_at >= 0:
		state = "%s left" % _duration_text(maxi(job.finishes_at - now_ms, 1))
	return "%d. %s: %s" % [index + 1, unit_name(job.kind), state]


static func _duration_text(ms: int) -> String:
	return ServerClock.format_minutes((ms + 59999) / 60000)


func open(view: GameView, now_ms: int) -> void:
	visible = true
	show_view(view, now_ms)


func close() -> void:
	visible = false


## Shows the training of `view` as it is at `now_ms`; does nothing while closed.
func show_view(view: GameView, now_ms: int) -> void:
	if not visible or view == null:
		return
	_state = view.training
	for offer in _state.offers:
		if not _rows.has(offer.kind):
			_add_row(offer.kind)
		_show_offer(_rows[offer.kind], offer, view.supply)
	var count := FULL_TEXT if _state.is_full() else COUNT_TEXT
	_heading.text = count % [_state.queue.size(), _state.limit]
	_rebuild_queue(now_ms)


## Counts the unit in training down between views.
func update_time(now_ms: int) -> void:
	if visible and not _job_labels.is_empty():
		_job_labels[0].text = job_text(0, _state.queue[0], now_ms)


## While a command is being sent, no other can be given.
func set_busy(busy: bool) -> void:
	_busy = busy
	for button: Button in _cancels.values():
		button.disabled = busy
	for kind: String in _rows:
		_rows[kind].train.disabled = busy or _rows[kind].train.get_meta("blocked", false)


func train_button(kind: String) -> Button:
	return _rows[kind].train if _rows.has(kind) else null


func cancel_button(job_id: String) -> Button:
	return _cancels.get(job_id)


func close_button() -> Button:
	return _close


func heading_text() -> String:
	return _heading.text


## What the player reads under a kind's button, or "" when it can be paid.
func short_line(kind: String) -> String:
	return _rows[kind].short.text if _rows[kind].short.visible else ""


## The cost and time beside a kind's button, as "Gold 10, Food 10, takes 4 h".
func price_line(kind: String) -> String:
	var parts: PackedStringArray = []
	for piece: Node in _rows[kind].price.get_children():
		if piece is Label:
			parts.append((piece as Label).text)
			continue
		var picture := piece.get_child(0) as TextureRect
		var amount := piece.get_child(1) as Label
		parts.append("%s %s" % [picture.tooltip_text, amount.text])
	return ", ".join(parts)


func job_lines() -> Array[String]:
	var lines: Array[String] = []
	for label in _job_labels:
		lines.append(label.text)
	if lines.is_empty():
		for label: Label in _queue_box.get_children():
			lines.append(label.text)
	return lines


func _add_row(kind: String) -> void:
	var made := Row.new()
	var row := HBoxContainer.new()
	_offers.add_child(row)
	made.train = Button.new()
	made.train.text = "Train %s" % unit_name(kind)
	made.train.theme_type_variation = GameTheme.MAIN_BUTTON
	made.train.pressed.connect(func() -> void: train_pressed.emit(kind))
	row.add_child(TouchLayout.touch_sized(made.train))
	made.price = HFlowContainer.new()
	made.price.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	made.price.size_flags_vertical = Control.SIZE_SHRINK_CENTER
	row.add_child(made.price)
	var line := MarginContainer.new()
	_offers.add_child(line)
	made.room = _line(line, "")
	made.room.modulate.a = 0.0
	made.short = _line(line, "")
	_rows[kind] = made


func _show_offer(row: Row, offer: TrainingState.Offer, supply: Array[GameView.Supply]) -> void:
	for piece in row.price.get_children():
		row.price.remove_child(piece)
		piece.queue_free()
	for price in offer.cost:
		row.price.add_child(GoodIcons.amount_of(price.good, price.amount))
	var time := Label.new()
	time.text = "takes %s" % _duration_text(offer.duration_ms)
	row.price.add_child(time)
	var lacking := TrainingState.shortfall(offer, supply)
	row.room.text = short_text(offer.cost)
	row.short.visible = not lacking.is_empty()
	row.short.text = "" if lacking.is_empty() else short_text(lacking)
	var blocked := _state.is_full() or not lacking.is_empty()
	row.train.set_meta("blocked", blocked)
	row.train.disabled = _busy or blocked


func _rebuild_queue(now_ms: int) -> void:
	for child in _queue_box.get_children():
		_queue_box.remove_child(child)
		child.queue_free()
	_job_labels = []
	_cancels = { }
	if _state.queue.is_empty():
		_line(_queue_box, EMPTY_TEXT)
	for index in _state.queue.size():
		var job := _state.queue[index]
		var row := HBoxContainer.new()
		_queue_box.add_child(row)
		var label := _line(row, job_text(index, job, now_ms))
		label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
		_job_labels.append(label)
		var cancel := Button.new()
		cancel.text = "✕"
		cancel.disabled = _busy
		cancel.pressed.connect(func() -> void: cancel_pressed.emit(job.id))
		row.add_child(TouchLayout.touch_sized(cancel))
		_cancels[job.id] = cancel


func _line(parent: Control, text_now: String) -> Label:
	var label := Label.new()
	label.text = text_now
	label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	parent.add_child(label)
	return label
