class_name GameScreen
extends Control
## The game screen: map, message composer and inbox. It polls while open. It only wires the
## logic classes (`ViewPoller`, `MessageDraft`, `Inbox`, `GameService`) to nodes. The composer is
## built once and never rebuilt by a refresh, so a refresh cannot overwrite a draft.

signal back_requested

var service: GameService
var entry: GameEntry

var _poller: ViewPoller
var _draft := MessageDraft.new()
var _map: MapView
var _time_label: Label
var _status_label: Label
var _hold_label: Label
var _poll_error_shown: bool = false
var _recipient_button: OptionButton
var _text_edit: LineEdit
var _send_button: Button
var _received_box: VBoxContainer
var _sent_box: VBoxContainer


func _ready() -> void:
	set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	var clock := ServerClock.new()
	_poller = ViewPoller.new(service, entry.game_id, clock)
	_poller.view_changed.connect(_on_view_changed)
	_poller.refresh_failed.connect(_on_refresh_failed)
	_poller.refresh_accepted.connect(_on_refresh_accepted)
	_build()
	_map.clock = clock
	_draft.offer_recipients(entry.recipient_seats())
	_fill_recipients()
	_poller.start()


func _exit_tree() -> void:
	if _poller != null:
		_poller.stop()


func _process(delta: float) -> void:
	_poller.tick(delta)
	if _poller.clock.synced:
		var now := _poller.clock.now_ms(ServerClock.device_now_ms())
		_time_label.text = "Game time %s" % ServerClock.format_game_time(now)


func _build() -> void:
	var root := VBoxContainer.new()
	root.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	add_child(root)

	var header := HBoxContainer.new()
	root.add_child(header)
	var back := Button.new()
	back.text = "Games"
	back.pressed.connect(back_requested.emit)
	header.add_child(back)
	var title := Label.new()
	title.text = "You are %s" % GameEntry.seat_label(entry.seat)
	header.add_child(title)
	_time_label = Label.new()
	header.add_child(_time_label)
	# Interim element: idle bearers are not drawn on the map; replaced by the real UI later.
	# Remove when: the map draws idle bearers (Milestone 3 task 6, client map and fog rendering,
	# docs/roadmap.md; no issue yet).
	_hold_label = Label.new()
	header.add_child(_hold_label)
	_status_label = Label.new()
	header.add_child(_status_label)
	var progress_toggle := CheckBox.new()
	progress_toggle.text = "Progress markers"
	progress_toggle.button_pressed = true
	progress_toggle.toggled.connect(_on_progress_toggled)
	header.add_child(progress_toggle)

	_map = MapView.new()
	_map.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_map.custom_minimum_size = Vector2(0, 260)
	root.add_child(_map)

	var composer := HBoxContainer.new()
	root.add_child(composer)
	_recipient_button = OptionButton.new()
	_recipient_button.item_selected.connect(_on_recipient_selected)
	composer.add_child(_recipient_button)
	_text_edit = LineEdit.new()
	_text_edit.placeholder_text = "Message"
	_text_edit.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_text_edit.text_changed.connect(_on_text_changed)
	_text_edit.text_submitted.connect(_on_text_submitted)
	composer.add_child(_text_edit)
	_send_button = Button.new()
	_send_button.text = "Send"
	_send_button.disabled = true
	_send_button.pressed.connect(send)
	composer.add_child(_send_button)

	var lists := HBoxContainer.new()
	lists.size_flags_vertical = Control.SIZE_EXPAND_FILL
	root.add_child(lists)
	_received_box = _add_list(lists, "Received")
	_sent_box = _add_list(lists, "Sent")


func _on_progress_toggled(pressed: bool) -> void:
	_map.show_progress = pressed


func _add_list(parent: Control, heading: String) -> VBoxContainer:
	var scroll := ScrollContainer.new()
	scroll.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	parent.add_child(scroll)
	var box := VBoxContainer.new()
	box.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll.add_child(box)
	var label := Label.new()
	label.text = heading
	box.add_child(label)
	return box


func _fill_recipients() -> void:
	_recipient_button.clear()
	for seat in _draft.seats:
		_recipient_button.add_item(GameEntry.seat_label(seat), seat)
		if seat == _draft.recipient:
			_recipient_button.select(_recipient_button.item_count - 1)


func _on_recipient_selected(index: int) -> void:
	_draft.recipient = _recipient_button.get_item_id(index)
	_update_send_button()


func _on_text_changed(value: String) -> void:
	_draft.text = value
	_update_send_button()


func _on_text_submitted(_value: String) -> void:
	send()


func _update_send_button() -> void:
	_send_button.disabled = not _draft.can_send()


## Sends the draft. The text stays in the box unless the server accepts it, so a failed send can be
## retried (with the same idempotency key).
func send() -> void:
	if not _draft.can_send():
		return
	_send_button.disabled = true
	_status_label.text = "Sending..."
	var result := await service.send_message(entry.game_id, _draft.recipient, _draft.text)
	if not is_inside_tree():
		return
	if result.ok:
		_draft.clear_text()
		_text_edit.text = ""
		_status_label.text = ""
		refresh_now()
	else:
		_status_label.text = result.error_message
	_update_send_button()


func _on_view_changed(view: GameView) -> void:
	_map.view = view
	_hold_label.text = BearerSummary.at_hold_text(view)
	_rebuild_list(_received_box, "Received", Inbox.received(view), false)
	_rebuild_list(_sent_box, "Sent", Inbox.sent(view), true)


func _on_refresh_failed(result: ApiResult) -> void:
	_poll_error_shown = true
	_status_label.text = result.error_message


## A poll was accepted: drop the poll error text, but leave a send message alone.
func _on_refresh_accepted() -> void:
	if _poll_error_shown:
		_poll_error_shown = false
		_status_label.text = ""


func _rebuild_list(
		box: VBoxContainer,
		heading: String,
		messages: Array[GameView.Message],
		is_sent: bool,
) -> void:
	for child in box.get_children():
		child.queue_free()
	var title := Label.new()
	title.text = heading
	box.add_child(title)
	for message in messages:
		var line := Label.new()
		line.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		if is_sent:
			line.text = "To %s (%s): %s" % [
				GameEntry.seat_label(message.to_seat),
				Inbox.sent_state(message),
				message.body,
			]
		else:
			line.text = "From %s: %s" % [GameEntry.seat_label(message.from_seat), message.body]
		box.add_child(line)


## Asks the server for a fresh view now (also used after a send).
func refresh_now() -> void:
	_poller.refresh()
