class_name ReorderList
extends VBoxContainer
## A list whose rows can be dragged into another order by a handle and removed: the build queue
## (#530) and what waits for a free bearer (#496). While a row is held it is highlighted and moves
## to where it would land. A row's text is a button that names a space to show on the map. It only
## shows what it is given; whoever listens sends the commands.

signal remove_pressed(id: String)
## `before` is the row to put it in front of, or "" for the end of the list.
signal move_requested(id: String, before: String)
signal space_pressed(space: String)

const HANDLE_TEXT := "≡"

var _busy: bool = false
## The id of the row being dragged, or "". The list is not rebuilt under the finger.
var _dragged: String = ""
## The ids in the order their rows are shown, which during and just after a drag is not the view's.
var _order: Array[String] = []
## The order the rows had when the drag began.
var _start: Array[String] = []
## The movable row the dragged one is shown in front of, or "" for the end.
var _before: String = ""
## The row whose move is being sent, or "", and the row it was put in front of.
var _sent: String = ""
var _sent_before: String = ""
var _text_buttons: Dictionary[String, Button] = { }
var _rows: Dictionary[String, Control] = { }


func _init() -> void:
	size_flags_horizontal = Control.SIZE_EXPAND_FILL


## While a command is under way no other can be given.
func set_busy(busy: bool) -> void:
	_busy = busy
	if not busy:
		_sent = ""
	for button: Node in find_children("*", "Button", true, false):
		if button.has_meta("command"):
			(button as Button).disabled = busy


## The row that `id`, at the height `y`, goes in front of: the first other movable one shown whose
## middle is lower, or "" for the end.
func drop_target(id: String, y: float) -> String:
	for other in _order:
		if other == id or not _can_move(other):
			continue
		var row: Control = _rows[other]
		if y < row.get_global_rect().get_center().y:
			return other
	return ""


## Holds the movable row `id`: it is highlighted until it is let go.
func start_drag(id: String) -> void:
	_dragged = id
	_start = _order.duplicate()
	_before = _next_movable(_start, id)
	_text_buttons[id].theme_type_variation = GameTheme.MAIN_BUTTON


## Moves the held row to where it would land at the height `y`.
func drag_to(y: float) -> void:
	if _dragged.is_empty():
		return
	var before := drop_target(_dragged, y)
	if before != _before:
		_before = before
		_show_order(_moved(_start, _dragged, before))


## Ends a drag of `id` at the height `y`, asking for a move only when the order would change. The
## row stays where it was let go while the move is sent.
func drop(id: String, y: float) -> void:
	if _dragged != id:
		start_drag(id)
	drag_to(y)
	var before := _before
	var moved := before != _next_movable(_start, id)
	_dragged = ""
	_rebuild()
	# A view that arrived during the drag may have locked or dropped either row.
	if _busy or not moved or not _can_move(id):
		return
	if not before.is_empty() and not _can_move(before):
		return
	_sent = id
	_sent_before = before
	_show_order(_moved(_order, id, before))
	move_requested.emit(id, before)


## Lets go of a held row without moving it.
func cancel_drag() -> void:
	_dragged = ""
	_rebuild()


## Shows the list in the view's own order again, unless a row is being held.
func reset_order() -> void:
	_sent = ""
	if _dragged.is_empty():
		_rebuild()


## The button of `kind` ("open", "drag", "remove" or a subclass's own) on a row, or null.
func row_button(id: String, kind: String) -> Button:
	var row: Control = _rows.get(id)
	if row == null:
		return null
	for button: Node in row.get_children():
		if button.get_meta("kind", "") == kind:
			return button as Button
	return null


## The rows' texts in the order shown.
func row_texts() -> Array[String]:
	var lines: Array[String] = []
	for id in _order:
		lines.append(_text_buttons[id].text)
	return lines


## Whether the row `id` exists and can be dragged.
func _can_move(_id: String) -> bool:
	return false


## The text of the row `id` as the `number`th, or "" when the view no longer has it.
func _row_text(_id: String, _number: int) -> String:
	return ""


## Adds everything the list shows; the rows must be the last children.
func _fill() -> void:
	pass


func _rebuild() -> void:
	for child in get_children():
		remove_child(child)
		child.queue_free()
	_text_buttons = { }
	_rows = { }
	_order = []
	_fill()
	_keep_sent_move()


## Adds the next row: a drag handle (or its gap), the text, which shows `space` when pressed unless
## that is "", and room for the buttons the caller adds.
func _add_row(id: String, space: String) -> HBoxContainer:
	var row := HBoxContainer.new()
	add_child(row)
	_rows[id] = row
	_order.append(id)
	if not _can_move(id):
		var gap := Control.new()
		gap.custom_minimum_size = Vector2(TouchLayout.MIN_TOUCH_SIZE, 0)
		row.add_child(gap)
	else:
		var handle := _add_button(row, HANDLE_TEXT, "drag")
		handle.gui_input.connect(_on_handle_input.bind(id))
	var open := _add_button(row, _row_text(id, _order.size()), "open")
	open.theme_type_variation = GameTheme.LIST_BUTTON
	open.alignment = HORIZONTAL_ALIGNMENT_LEFT
	open.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	open.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	# A drag over the text scrolls the list.
	open.mouse_filter = Control.MOUSE_FILTER_PASS
	if not space.is_empty():
		open.pressed.connect(func() -> void: space_pressed.emit(space))
	_text_buttons[id] = open
	return row


func _add_remove(row: Control, id: String) -> void:
	_make_command(_add_button(row, "✕", "remove"), func() -> void: remove_pressed.emit(id))


func _add_label(text_now: String) -> Label:
	var label := Label.new()
	label.text = text_now
	label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	add_child(label)
	return label


func _add_button(row: Control, text_now: String, kind: String) -> Button:
	var button := Button.new()
	button.text = text_now
	button.set_meta("kind", kind)
	row.add_child(TouchLayout.touch_sized(button))
	return button


func _make_command(button: Button, on_press: Callable) -> void:
	button.set_meta("command", true)
	button.disabled = _busy
	button.pressed.connect(on_press)


## While a move is being sent, a view from before it does not put the row back. A view in which
## either row has been locked or gone is shown as it is.
func _keep_sent_move() -> void:
	if _sent.is_empty() or not _can_move(_sent):
		return
	if _sent_before.is_empty() or _can_move(_sent_before):
		_show_order(_moved(_order, _sent, _sent_before))


## `order` with `id` in front of `before` ("" for the end); unchanged when `before` is already the
## movable row after it.
func _moved(order: Array[String], id: String, before: String) -> Array[String]:
	var moved := order.duplicate()
	if before == _next_movable(order, id):
		return moved
	moved.erase(id)
	moved.insert(moved.find(before) if moved.has(before) else moved.size(), id)
	return moved


## The movable row listed after `id` in `order`, or "".
func _next_movable(order: Array[String], id: String) -> String:
	for index in range(order.find(id) + 1, order.size()):
		if _can_move(order[index]):
			return order[index]
	return ""


## Puts the rows, which are the last children, in `order` and numbers them so.
func _show_order(order: Array[String]) -> void:
	_order = order
	var first := get_child_count() - _order.size()
	for index in _order.size():
		move_child(_rows[_order[index]], first + index)
	_write_rows()


func _write_rows() -> void:
	for index in _order.size():
		var text_now := _row_text(_order[index], index + 1)
		if not text_now.is_empty():
			_text_buttons[_order[index]].text = text_now


## A touch arrives here as the mouse button and motion the engine makes of it.
func _on_handle_input(event: InputEvent, id: String) -> void:
	var motion := event as InputEventMouseMotion
	if motion != null:
		if _dragged == id:
			drag_to(motion.global_position.y)
		return
	var press := event as InputEventMouseButton
	if press == null or press.button_index != MOUSE_BUTTON_LEFT:
		return
	if press.pressed:
		start_drag(id)
	elif _dragged == id:
		# Deferred: both rebuild the list, which frees the handle now handling its release.
		if press.canceled:
			cancel_drag.call_deferred()
		else:
			drop.call_deferred(id, press.global_position.y)


## A list hidden mid-drag may never hear the release.
func _notification(what: int) -> void:
	if what == NOTIFICATION_VISIBILITY_CHANGED and not _dragged.is_empty():
		if not is_visible_in_tree():
			cancel_drag()
