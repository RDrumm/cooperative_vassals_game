class_name OrderBar
extends VBoxContainer
## The order row above the message composer, shown only while a unit is selected: the question from
## `OrderDraft`, a button per own unit when the selected unit's space holds several (until a
## destination is chosen), "Send" once there is a destination, and "Cancel". It only reports
## presses; the game screen changes the draft and sends.

signal unit_chosen(unit_id: String)
signal send_pressed
signal cancel_pressed

var _prompt: Label
var _units: HFlowContainer
var _send: Button
var _cancel: Button
## The ids and names the unit buttons were built from, so a refresh does not rebuild them.
var _shown_units: Array[String] = []


func _init() -> void:
	visible = false
	_prompt = Label.new()
	_prompt.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	add_child(_prompt)
	_units = HFlowContainer.new()
	add_child(_units)
	var buttons := HBoxContainer.new()
	add_child(buttons)
	_send = Button.new()
	_send.text = "Send"
	_send.theme_type_variation = GameTheme.MAIN_BUTTON
	_send.pressed.connect(send_pressed.emit)
	buttons.add_child(TouchLayout.touch_sized(_send))
	_cancel = Button.new()
	_cancel.text = "Cancel"
	_cancel.pressed.connect(cancel_pressed.emit)
	buttons.add_child(TouchLayout.touch_sized(_cancel))


## Shows the row for the draft as it stands against `view`.
func show_draft(draft: OrderDraft, view: GameView) -> void:
	var unit := draft.selected(view)
	visible = unit != null
	if unit == null:
		_show_units([], "")
		return
	_prompt.text = draft.prompt(view)
	var choices: Array[GameView.Unit] = []
	if draft.destination.is_empty():
		choices = OrderDraft.own_units_in(view, unit.space)
	var entries: Array = []
	if choices.size() > 1:
		for choice in choices:
			entries.append([choice.id, OrderDraft.unit_name(view, choice)])
	_show_units(entries, unit.id)
	_send.visible = not draft.destination.is_empty()
	_send.disabled = not draft.can_send(view)
	_cancel.disabled = draft.sending


## Rewrites the question alone, so a repair's time left counts down between views.
func update_prompt(draft: OrderDraft, view: GameView, server_ms: int) -> void:
	if visible:
		_prompt.text = draft.prompt(view, server_ms)


func prompt_text() -> String:
	return _prompt.text


func send_button() -> Button:
	return _send


func cancel_button() -> Button:
	return _cancel


func unit_buttons() -> Array[Button]:
	var found: Array[Button] = []
	for child in _units.get_children():
		var button: Button = child as Button
		if button != null:
			found.append(button)
	return found


## `entries` holds an [id, name] pair per button.
func _show_units(entries: Array, selected_id: String) -> void:
	var wanted: Array[String] = []
	for entry: Array in entries:
		wanted.append("%s|%s" % [entry[0], entry[1]])
	if wanted != _shown_units:
		_shown_units = wanted
		for child in _units.get_children():
			_units.remove_child(child)
			child.queue_free()
		for entry: Array in entries:
			var button := Button.new()
			var id: String = entry[0]
			button.text = entry[1]
			button.toggle_mode = true
			button.pressed.connect(unit_chosen.emit.bind(id))
			_units.add_child(TouchLayout.touch_sized(button))
	var buttons := unit_buttons()
	for index in buttons.size():
		var entry: Array = entries[index]
		buttons[index].set_pressed_no_signal(entry[0] == selected_id)
