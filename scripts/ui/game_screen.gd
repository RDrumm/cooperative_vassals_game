class_name GameScreen
extends Control
## The game screen: map, order row, message composer and inbox. It polls while open. It only wires
## the logic classes (`ViewPoller`, `OrderDraft`, `MessageDraft`, `Inbox`, `GameService`) to nodes.
## The composer is built once and never rebuilt by a refresh, so a refresh cannot overwrite a draft.
## Orders (#202): tapping the map fills the `OrderDraft`, and the `OrderBar` above the composer
## confirms it. After the server accepts an order the status line says only that it was sent.
## While the on-screen keyboard is open the map ignores taps (#235); a selection stays as it was.
## Portrait phone layout (#59): the header wraps, the inbox is one scroll (Received above Sent) and
## the composer sits at the bottom, so it stays just above the on-screen keyboard when `main.gd`
## insets the screen. The map and inbox have no minimum height, so while the keyboard is open they
## shrink and only the header and composer keep their height. Buttons, the text box and the
## recipient list are touch-sized.
## Network loss (#42): a `ConnectionBanner` at the top shows while polls cannot reach the server.
## The poller keeps polling at its normal interval, and the next answer from the server hides it. A
## send is never resent by itself, so a send that cannot get through says so in the status line
## instead (press Send again); its answer still hides the banner when the server replied.

signal back_requested

## Status text for a send that could not reach the server; nothing resends it by itself.
const SEND_LOST_TEXT := "Message not sent: %s Press Send again."
const ORDER_LOST_TEXT := "Order not sent: %s Press Send again."
const ORDER_SENT_TEXT := "Order sent."
## The map's share of the height left over, against 1 for the message lists.
const MAP_STRETCH := 2.0

var service: GameService
var entry: GameEntry
## Returns the on-screen keyboard's height, 0 while it is closed; tests pass a fake.
var read_keyboard_height: Callable = TouchLayout.keyboard_height

var _poller: ViewPoller
var _draft := MessageDraft.new()
var _map: MapView
var _time_label: Label
var _status_label: Label
var _banner: ConnectionBanner
var _orders := OrderDraft.new()
var _order_bar: OrderBar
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


## Leaving the screen gives up an order that was not confirmed as sent.
func _exit_tree() -> void:
	if _poller != null:
		_poller.stop()
	_forget_selected_order()


## The service outlives this screen, so an abandoned order's key must be dropped there: reused
## later, the server would answer it as a repeat and move nothing.
func _forget_selected_order() -> void:
	if _orders.is_selecting() and not _orders.sending:
		service.forget_order(entry.game_id, _orders.unit_id)


func _process(delta: float) -> void:
	_poller.tick(delta)
	if _poller.clock.synced:
		var now := _poller.clock.now_ms(ServerClock.device_now_ms())
		_time_label.text = "Game time %s" % ServerClock.format_game_time(now)


func _build() -> void:
	var root := VBoxContainer.new()
	root.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	add_child(root)

	_banner = ConnectionBanner.new()
	root.add_child(_banner)

	var header := HFlowContainer.new()
	root.add_child(header)
	var back := Button.new()
	back.text = "Games"
	back.pressed.connect(back_requested.emit)
	header.add_child(TouchLayout.touch_sized(back))
	var game := Label.new()
	game.text = entry.game_label()
	_add_header_label(header, game)
	var title := Label.new()
	title.text = "You are %s" % GameEntry.seat_label(entry.seat)
	_add_header_label(header, title)
	_time_label = Label.new()
	_add_header_label(header, _time_label)
	var progress_toggle := CheckBox.new()
	progress_toggle.text = "Progress markers"
	progress_toggle.button_pressed = true
	progress_toggle.toggled.connect(_on_progress_toggled)
	header.add_child(TouchLayout.touch_sized(progress_toggle))
	_status_label = Label.new()
	_status_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	root.add_child(_status_label)

	_map = MapView.new()
	_map.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_map.size_flags_stretch_ratio = MAP_STRETCH
	_map.clip_contents = true
	_map.order = _orders
	_map.space_tapped.connect(_on_space_tapped)
	root.add_child(_map)

	# The order row shares the lists' part of the screen, so showing it does not resize the map
	# under the player's finger.
	var below := VBoxContainer.new()
	below.size_flags_vertical = Control.SIZE_EXPAND_FILL
	root.add_child(below)

	var scroll := ScrollContainer.new()
	scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	below.add_child(scroll)
	var lists := VBoxContainer.new()
	lists.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll.add_child(lists)
	_received_box = _add_list(lists, "Received")
	_sent_box = _add_list(lists, "Sent")

	_order_bar = OrderBar.new()
	_order_bar.unit_chosen.connect(_on_unit_chosen)
	_order_bar.send_pressed.connect(send_order)
	_order_bar.cancel_pressed.connect(_on_order_cancelled)
	below.add_child(_order_bar)

	var composer := HBoxContainer.new()
	root.add_child(composer)
	_recipient_button = OptionButton.new()
	_recipient_button.item_selected.connect(_on_recipient_selected)
	TouchLayout.touch_sized_popup(_recipient_button.get_popup())
	composer.add_child(TouchLayout.touch_sized(_recipient_button))
	_text_edit = LineEdit.new()
	_text_edit.placeholder_text = "Message"
	_text_edit.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_text_edit.text_changed.connect(_on_text_changed)
	_text_edit.text_submitted.connect(_on_text_submitted)
	composer.add_child(TouchLayout.touch_sized(_text_edit))
	_send_button = Button.new()
	_send_button.text = "Send"
	_send_button.disabled = true
	_send_button.pressed.connect(send)
	composer.add_child(TouchLayout.touch_sized(_send_button))


## Header labels are as tall as the touch-sized buttons beside them and centred on them.
func _add_header_label(header: Container, label: Label) -> void:
	label.custom_minimum_size = Vector2(0, TouchLayout.MIN_TOUCH_SIZE)
	label.vertical_alignment = VERTICAL_ALIGNMENT_CENTER
	header.add_child(label)


func _on_progress_toggled(pressed: bool) -> void:
	_map.show_progress = pressed


func _add_list(parent: Control, heading: String) -> VBoxContainer:
	var box := VBoxContainer.new()
	box.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	parent.add_child(box)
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
	var lost := ConnectionBanner.is_connection_failure(result)
	if not lost:
		_banner.observe(result)
	if result.ok:
		_draft.clear_text()
		_text_edit.text = ""
		_status_label.text = ""
		refresh_now()
	elif lost:
		_status_label.text = SEND_LOST_TEXT % result.error_message
	else:
		_status_label.text = result.error_message
	_update_send_button()


func _on_view_changed(view: GameView) -> void:
	_map.view = view
	_orders.sync(view)
	_update_order_bar()
	_rebuild_list(_received_box, "Received", Inbox.received(view), false)
	_rebuild_list(_sent_box, "Sent", Inbox.sent(view), true)


func _on_space_tapped(space: String) -> void:
	var keyboard_px: int = read_keyboard_height.call()
	if keyboard_px > 0:
		return
	var was_selecting := _orders.is_selecting()
	_orders.tap(_poller.view, space)
	if not was_selecting and _orders.is_selecting() and _status_label.text == ORDER_SENT_TEXT:
		_status_label.text = ""
	_update_order_bar()


func _on_unit_chosen(unit_id: String) -> void:
	_orders.choose(unit_id)
	_update_order_bar()


func _on_order_cancelled() -> void:
	_forget_selected_order()
	_orders.cancel()
	_update_order_bar()


func _update_order_bar() -> void:
	_order_bar.show_draft(_orders, _poller.view)


## Sends the confirmed order. The selection stays unless the server accepts it, so a failed send can
## be retried (with the same idempotency key). Only that it was sent is reported, never when it
## will arrive.
func send_order() -> void:
	if not _orders.can_send(_poller.view):
		return
	_orders.sending = true
	_update_order_bar()
	_status_label.text = "Sending order..."
	var result := await service.send_order(entry.game_id, _orders.unit_id, _orders.destination)
	if not is_inside_tree():
		return
	_orders.sending = false
	# The status line now holds the order's outcome, so an accepted poll must not clear it.
	_poll_error_shown = false
	var lost := ConnectionBanner.is_connection_failure(result)
	if not lost:
		_banner.observe(result)
	if result.ok:
		_orders.clear()
		_status_label.text = ORDER_SENT_TEXT
		refresh_now()
	else:
		_orders.sync(_poller.view)
		_status_label.text = ORDER_LOST_TEXT % result.error_message if lost else result.error_message
	_update_order_bar()


## A connection failure goes to the banner (dropping an older poll error text); any other poll
## failure is shown in the status line.
func _on_refresh_failed(result: ApiResult) -> void:
	if _banner.observe(result):
		if _poll_error_shown:
			_poll_error_shown = false
			_status_label.text = ""
		return
	_poll_error_shown = true
	_status_label.text = result.error_message


## A poll was accepted: hide the banner and drop the poll error text, but leave a send message
## alone.
func _on_refresh_accepted() -> void:
	_banner.recovered()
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
