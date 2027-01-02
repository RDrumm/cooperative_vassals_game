class_name GameScreen
extends Control
## The game screen: map, order row, message composer and inbox. It polls while open. It only wires
## the logic classes (`ViewPoller`, `OrderDraft`, `MessageDraft`, `Inbox`, `GameService`) to nodes.
## The header's "Seats" button shows the `SeatsPanel` (frozen seats, votes and the invite code,
## #304, #322); a vote against this seat shows as a notice under the status line whether or not it
## is open.
## The "Fights" button shows the `FightsPanel` (#417); the list is asked for each time it is opened.
## The "Supply" button shows the `SupplyPanel`: the seat's own goods and their caps (#502).
## A tap on an own town shows its `TownPanel` in the same part of the screen (#504). The "Recruit"
## button shows the `HoldPanel` there, where units are trained (#508, #588); `HoldDesk` owns both.
## The "Build" button shows the `BuildPanel`: the seat's Builders and build queue (#530). A tap on a
## damaged space, while no destination is being chosen, opens the `RepairStrip` under the other
## strips; the tap does the rest of what it did. A tap on a space that could take a resource
## building, or on an own one, opens the `BuildingStrip` under that (#506). `BuildDesk` sends what
## both strips and the queue ask for. A tap on an outer town reserved for the seat opens the
## `BuildingStrip` too, to claim it (#505).
## The inbox, Seats, Fights, Supply, Build and Recruit share one space, at most one open (#473):
## opening one closes the others, and a closed one does not come back by itself.
## When a poll finds the game gone and the game list says this account was removed, polling stops
## and the screen says so.
## A tap on a space with a running fight shows the `FightStrip` above the Wagons' and the other
## strips (#572).
## The composer is built once and never rebuilt by a refresh, so a refresh cannot overwrite a draft.
## A letter may carry a place (#577, `PlaceDesk`): while one is picked, the next tap on a space goes
## to the letter, not to an order.
## Orders (#202): tapping the map fills the `OrderDraft`, and the `OrderBar` above the composer
## confirms it. After the server accepts an order the status line says only that it was sent.
## While the on-screen keyboard is open the map ignores taps (#235); a selection stays as it was.
## Portrait phone layout (#59): the header wraps, the inbox is one scroll (Received above Sent) and
## the composer sits at the bottom, so it stays just above the on-screen keyboard when `main.gd`
## insets the screen. The map and inbox have no minimum height, so while the keyboard is open they
## shrink and only the header and composer keep their height. Buttons, the text box and the
## recipient list are touch-sized.
## Collapsible inbox (#369): a badge button in the map's top-left corner opens or closes the message
## lists with one tap. Collapsed, the map takes the freed height and the badge counts received
## messages not yet seen with the inbox open (`InboxSeen`); a new message never expands the inbox.
## The order row stays, over the bottom of the map, so that showing, hiding or changing it never
## changes the map's size or position (#384). While the on-screen keyboard is open that row is
## hidden; the selection is kept. The screen always opens collapsed, so nothing is marked seen until
## the player opens the inbox (#370); only a tapped notification opens it expanded
## (`start_inbox_expanded`). Whether it is collapsed is kept only while this screen is open; the
## seen ids are saved on the device.
## Losses (#421): a `LossNotice` over the top of the map, under its two buttons, names the newest
## lost unit not yet seen; "Show" moves the map there, and only its cross marks it seen (saved on
## the device, `loss_seen`).
## Gravestones (#454): `MapLossMarks` marks where a Soldier or Builder was lost; a tap on one, while
## no destination is being chosen, also opens `LossInfo` under the notice. What the tap does on the
## map (selecting a unit) still happens. "Remove" is saved on the device (`loss_removed`).
## Network loss (#42): a `ConnectionBanner` at the top shows while polls cannot reach the server.
## The poller keeps polling at its normal interval, and the next answer from the server hides it. A
## send is never resent by itself, so a send that cannot get through says so in the status line
## instead (press Send again); its answer still hides the banner when the server replied.

signal back_requested

## Status text for a send that could not reach the server; nothing resends it by itself.
const SEND_LOST_TEXT := "Message not sent: %s Press Send again."
const ORDER_LOST_TEXT := "Order not sent: %s Press Send again."
const ORDER_SENT_TEXT := "Order sent."
const ORDER_QUEUED_TEXT := "Order waiting for a free bearer. It is listed in the inbox."
const MESSAGE_QUEUED_TEXT := "Message waiting for a free bearer. It is listed in the inbox."
const REMOVED_TEXT := "You were removed from this game."
const VOTE_LOST_TEXT := "Vote not sent: %s Press the button again."
const VOTE_SENT_TEXT := "Vote sent."
const YES_TAKEN_BACK_TEXT := "Yes taken back."
const CODE_COPIED_TEXT := "Invite code copied."
const SEATS_TEXT := "Seats"
const FIGHTS_TEXT := "Fights"
const SUPPLY_TEXT := "Supply"
const BUILD_TEXT := "Build"
const CODE_TEXT := "ID %s"
const CODE_FONT_SIZE := 11
## The map's share of the height left over, against 1 for the message lists.
const MAP_STRETCH := 2.0
## The height of map that stays while a town's panel is open and needs the rest.
const TOWN_MAP_STRIP := 64.0
const INBOX_HIDE_TEXT := "Hide inbox"
const INBOX_BADGE_MARGIN := 8.0
## The loss notice starts under the map's two buttons.
const LOSS_NOTICE_TOP := INBOX_BADGE_MARGIN * 2.0 + TouchLayout.MIN_TOUCH_SIZE
const INBOX_SHOW_TEXT := "Inbox"

var service: GameService
var entry: GameEntry
## Returns the on-screen keyboard's height, 0 while it is closed; tests pass a fake.
var read_keyboard_height: Callable = TouchLayout.keyboard_height
## Puts text on the system clipboard; tests pass a fake.
var write_clipboard := Callable(DisplayServer, "clipboard_set")
## The seen message ids; `main.gd` passes the saved ones, otherwise they live in memory only.
var inbox_seen := InboxSeen.new()
## The unit ids of the losses already seen; `main.gd` passes the saved ones.
var loss_seen := SeenIds.new()
## The unit ids of the losses whose gravestone was removed; `main.gd` passes the saved ones.
var loss_removed := SeenIds.new()
## Opens with the message lists showing; `main.gd` sets it for a tapped notification.
var start_inbox_expanded := false

var _poller: ViewPoller
var _draft := MessageDraft.new()
var _map: MapView
var _borders: MapBorders
var _loss_notice: LossNotice
var _loss_marks: MapLossMarks
var _loss_info: LossInfo
var _fight_strip: FightStrip
var _wagon_info: WagonInfo
var _time_label: Label
var _status_label: Label
var _banner: ConnectionBanner
var _orders := OrderDraft.new()
var _order_bar: OrderBar
var _order_overlay: PanelContainer
var _keyboard_open: bool = false
var _recentre_button: Button
var _poll_error_shown: bool = false
var _notice_label: Label
var _seats_button: Button
var _seats_panel: SeatsPanel
var _fights_button: Button
var _fights_panel: FightsPanel
var _supply_button: Button
var _supply_panel: SupplyPanel
var _upkeep: UpkeepDesk
var _town_panel: TownPanel
var _town_desk: TownDesk
var _hold_desk: HoldDesk
var _build_button: Button
var _build_panel: BuildPanel
var _repair_strip: RepairStrip
var _build_desk: BuildDesk
var _queue_desk: SendQueueDesk
## Counts the openings of the Fights view, so an answer to an earlier one is dropped.
var _fights_request: int = 0
var _inbox_box: VBoxContainer
var _below: VBoxContainer
var _lists_scroll: ScrollContainer
var _inbox_badge: Button
var _inbox_collapsed: bool = false
var _voting: bool = false
var _removed: bool = false
var _checking_removed: bool = false
## Set once the list was read and did not name this game removed; the next accepted poll clears it.
var _removal_ruled_out: bool = false
var _recipient_button: OptionButton
var _text_edit: LineEdit
var _send_button: Button
var _place_desk: PlaceDesk
var _received_box: VBoxContainer
var _sent_box: VBoxContainer


func _ready() -> void:
	set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	GameTheme.apply(self, GamePalette.menu_of(entry.seat))
	var clock := ServerClock.new()
	_poller = ViewPoller.new(service, entry.game_id, clock)
	_poller.view_changed.connect(_on_view_changed)
	_poller.refresh_failed.connect(_on_refresh_failed)
	_poller.refresh_accepted.connect(_on_refresh_accepted)
	_build()
	_map.clock = clock
	_draft.offer_recipients(entry.recipient_seats())
	_fill_recipients()
	set_inbox_collapsed(not start_inbox_expanded)
	_poller.start()


## Leaving the screen gives up an order or a vote start that was not confirmed as sent.
func _exit_tree() -> void:
	if _poller != null:
		_poller.stop()
	_forget_selected_order()
	service.forget_vote_starts(entry.game_id)
	service.towns.forget(entry.game_id)
	service.training.forget(entry.game_id)
	service.claims.forget(entry.game_id)


## The service outlives this screen, so an abandoned order's key must be dropped there: reused
## later, the server would answer it as a repeat and move nothing.
func _forget_selected_order() -> void:
	if _orders.is_selecting() and not _orders.sending:
		service.forget_order(entry.game_id, _orders.unit_id)


func _process(delta: float) -> void:
	_poller.tick(delta)
	var keyboard_open: bool = read_keyboard_height.call() > 0
	if keyboard_open != _keyboard_open:
		_keyboard_open = keyboard_open
		_update_order_overlay()
		_town_desk.share_height()
	if _poller.clock.synced:
		var now := _poller.clock.now_ms(ServerClock.device_now_ms())
		_time_label.text = "Game time %s" % ServerClock.format_game_time(now)
		_hold_desk.panel.update_time(now)
		if _loss_info.visible:
			_show_loss_info(_loss_info.space)
		if _town_panel.visible:
			_town_panel.update_time(now)
		if _build_panel.visible:
			_build_panel.update_times(now)
		_build_desk.update_time(now)
		if _wagon_info.visible:
			_wagon_info.refresh(_poller.view, now)


func _build() -> void:
	var root := VBoxContainer.new()
	# The strips have edges of their own, and a small phone needs the height for its keyboard.
	root.add_theme_constant_override("separation", 0)
	root.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	add_child(root)

	_banner = ConnectionBanner.new()
	root.add_child(_banner)

	var top := PanelContainer.new()
	top.theme_type_variation = GameTheme.BAR
	root.add_child(top)
	var header := HFlowContainer.new()
	top.add_child(header)
	var back := Button.new()
	back.text = "Games"
	back.pressed.connect(back_requested.emit)
	header.add_child(TouchLayout.touch_sized(back))
	var game := Label.new()
	game.text = entry.game_label()
	_add_header_label(header, game)
	var title := Label.new()
	title.text = GameEntry.seat_label(entry.seat)
	_add_header_label(header, title)
	var code := Label.new()
	code.text = CODE_TEXT % GameEntry.code_for(entry.game_id)
	code.add_theme_font_size_override("font_size", CODE_FONT_SIZE)
	_add_header_label(header, code)
	_time_label = Label.new()
	_add_header_label(header, _time_label)
	var progress_toggle := CheckBox.new()
	progress_toggle.text = "Progress markers"
	progress_toggle.button_pressed = true
	progress_toggle.toggled.connect(_on_progress_toggled)
	header.add_child(TouchLayout.touch_sized(progress_toggle))
	_seats_button = Button.new()
	_seats_button.text = SEATS_TEXT
	_seats_button.toggle_mode = true
	_seats_button.toggled.connect(_on_seats_toggled)
	header.add_child(TouchLayout.touch_sized(_seats_button))
	_fights_button = Button.new()
	_fights_button.text = FIGHTS_TEXT
	_fights_button.toggle_mode = true
	_fights_button.toggled.connect(_on_fights_toggled)
	header.add_child(TouchLayout.touch_sized(_fights_button))
	_supply_button = Button.new()
	_supply_button.text = SUPPLY_TEXT
	_supply_button.toggle_mode = true
	_supply_button.toggled.connect(_on_supply_toggled)
	header.add_child(TouchLayout.touch_sized(_supply_button))
	_build_button = Button.new()
	_build_button.text = BUILD_TEXT
	_build_button.toggle_mode = true
	_build_button.toggled.connect(_on_build_toggled)
	header.add_child(TouchLayout.touch_sized(_build_button))
	_status_label = Label.new()
	_status_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	root.add_child(_status_label)
	_notice_label = Label.new()
	_notice_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_notice_label.visible = false
	root.add_child(_notice_label)

	_map = MapView.new()
	_map.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_map.size_flags_stretch_ratio = MAP_STRETCH
	_map.order = _orders
	_map.space_tapped.connect(_on_space_tapped)
	root.add_child(_map)
	# The building ranges lie over all the map draws; everything added to it after them lies over them.
	_borders = MapBorders.new(_map)
	_map.add_child(_borders)
	# The badge floats over the map's top-left corner and covers the hexes under it; taps on the
	# button do not reach the map, taps elsewhere do.
	_inbox_badge = Button.new()
	TouchLayout.touch_sized(_inbox_badge)
	_inbox_badge.name = "InboxToggle"
	_inbox_badge.position = Vector2(INBOX_BADGE_MARGIN, INBOX_BADGE_MARGIN)
	_inbox_badge.pressed.connect(toggle_inbox)
	_map.add_child(_inbox_badge)
	_recentre_button = Button.new()
	TouchLayout.touch_sized(_recentre_button)
	_recentre_button.name = "RecentreButton"
	_recentre_button.text = "My hold"
	_recentre_button.set_anchors_and_offsets_preset(Control.PRESET_TOP_RIGHT)
	# It grows to the left from the margin, however wide the theme makes it.
	_recentre_button.grow_horizontal = Control.GROW_DIRECTION_BEGIN
	_recentre_button.offset_left = -INBOX_BADGE_MARGIN
	_recentre_button.offset_right = -INBOX_BADGE_MARGIN
	_recentre_button.offset_top = INBOX_BADGE_MARGIN
	_recentre_button.pressed.connect(_map.recentre_on_hold)
	_map.add_child(_recentre_button)
	_loss_notice = LossNotice.new()
	_loss_notice.set_anchors_and_offsets_preset(Control.PRESET_TOP_WIDE)
	_loss_notice.offset_top = LOSS_NOTICE_TOP
	_loss_notice.show_pressed.connect(_on_loss_show)
	_loss_notice.dismiss_pressed.connect(_on_loss_dismissed)
	_map.add_child(_loss_notice)
	_loss_info = LossInfo.new()
	_loss_info.set_anchors_and_offsets_preset(Control.PRESET_TOP_WIDE)
	_loss_info.remove_pressed.connect(_on_loss_mark_removed)
	_map.add_child(_loss_info)
	_fight_strip = FightStrip.new()
	_fight_strip.set_anchors_and_offsets_preset(Control.PRESET_TOP_WIDE)
	_map.add_child(_fight_strip)
	_wagon_info = WagonInfo.new()
	_wagon_info.set_anchors_and_offsets_preset(Control.PRESET_TOP_WIDE)
	_map.add_wagon_info(_wagon_info)
	_repair_strip = RepairStrip.new()
	_repair_strip.set_anchors_and_offsets_preset(Control.PRESET_TOP_WIDE)
	_map.add_child(_repair_strip)
	_build_desk = BuildDesk.new(self)
	_repair_strip.repair_pressed.connect(_build_desk.add_repair)
	_map.add_child(_build_desk.strip)
	# Each lies under whatever of those above it is showing.
	for above: Control in [_loss_notice, _loss_info, _fight_strip, _wagon_info, _repair_strip]:
		above.resized.connect(_place_strips)
		above.visibility_changed.connect(_place_strips)

	# While the lists show, the order row shares their part of the screen, and while they do not it
	# lies over the map (`_place_order_bar`): showing it never resizes the map under the
	# player's finger.
	_below = VBoxContainer.new()
	_below.size_flags_vertical = Control.SIZE_EXPAND_FILL
	root.add_child(_below)

	var scroll := ScrollContainer.new()
	_lists_scroll = scroll
	scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	_below.add_child(scroll)
	var lists := VBoxContainer.new()
	lists.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll.add_child(lists)
	_inbox_box = VBoxContainer.new()
	lists.add_child(_inbox_box)
	_queue_desk = SendQueueDesk.new(self)
	_inbox_box.add_child(_queue_desk.panel)
	_received_box = _add_list(_inbox_box, "Received")
	_sent_box = _add_list(_inbox_box, "Sent")
	_seats_panel = SeatsPanel.new()
	_seats_panel.visible = false
	_seats_panel.start_vote_pressed.connect(start_vote)
	_seats_panel.vote_yes_pressed.connect(vote_yes)
	_seats_panel.take_back_pressed.connect(withdraw_yes)
	_seats_panel.copy_code_pressed.connect(copy_code)
	lists.add_child(_seats_panel)
	_fights_panel = FightsPanel.new()
	_fights_panel.visible = false
	lists.add_child(_fights_panel)
	_supply_panel = SupplyPanel.new()
	_supply_panel.visible = false
	lists.add_child(_supply_panel)
	_upkeep = UpkeepDesk.new(_supply_button, _supply_panel, _poller.clock)
	_town_panel = TownPanel.new()
	_town_desk = TownDesk.new(self)
	_town_panel.request_chosen.connect(_town_desk.set_request)
	_town_panel.disable_toggled.connect(_town_desk.set_line_disabled)
	_town_panel.close_pressed.connect(close_tap_panel)
	# Its height is known only once it is laid out, and changes with what it shows.
	_town_panel.minimum_size_changed.connect(_town_desk.share_height, CONNECT_DEFERRED)
	resized.connect(_town_desk.share_height, CONNECT_DEFERRED)
	for strip: Control in [_fight_strip, _repair_strip]:
		strip.item_rect_changed.connect(_town_desk.share_height, CONNECT_DEFERRED)
		strip.visibility_changed.connect(_town_desk.share_height, CONNECT_DEFERRED)
	lists.add_child(_town_panel)
	_hold_desk = HoldDesk.new(self)
	_hold_desk.panel.close_pressed.connect(close_tap_panel)
	_map.resized.connect(_town_desk.on_layout_changed, CONNECT_DEFERRED)
	_below.item_rect_changed.connect(_town_desk.on_layout_changed, CONNECT_DEFERRED)
	lists.add_child(_hold_desk.panel)
	_build_panel = BuildPanel.new()
	_build_panel.visible = false
	_build_panel.move_requested.connect(_build_desk.move_job)
	_build_panel.remove_pressed.connect(_build_desk.remove_job)
	_build_panel.resume_pressed.connect(_build_desk.resume_job)
	_build_panel.space_pressed.connect(_map.show_space)
	lists.add_child(_build_panel)

	_order_bar = OrderBar.new()
	_order_bar.unit_chosen.connect(_on_unit_chosen)
	_order_bar.send_pressed.connect(send_order)
	_order_bar.cancel_pressed.connect(_on_order_cancelled)
	_below.add_child(_order_bar)
	_build_order_overlay()
	_loss_marks = MapLossMarks.new(_map, loss_removed)

	_place_desk = PlaceDesk.new(self, _draft)
	root.add_child(_place_desk.row)

	var bottom := PanelContainer.new()
	bottom.theme_type_variation = GameTheme.BAR
	root.add_child(bottom)
	var composer := HBoxContainer.new()
	bottom.add_child(composer)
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
	composer.add_child(_place_desk.add_button)
	_send_button = Button.new()
	_send_button.text = "Send"
	_send_button.theme_type_variation = GameTheme.MAIN_BUTTON
	_send_button.disabled = true
	_send_button.pressed.connect(send)
	composer.add_child(TouchLayout.touch_sized(_send_button))


## The panel over the bottom of the map that holds the order row while the lists are hidden. It
## stops taps, drags and the mouse wheel, so none of them reaches the map under it, and it is under
## the map's two buttons, which stay tappable when the keyboard leaves the map very short.
func _build_order_overlay() -> void:
	var overlay := PanelContainer.new()
	_order_overlay = overlay
	overlay.name = "OrderOverlay"
	overlay.visible = false
	overlay.mouse_force_pass_scroll_events = false
	overlay.set_anchors_and_offsets_preset(Control.PRESET_BOTTOM_WIDE)
	overlay.grow_vertical = Control.GROW_DIRECTION_BEGIN
	# A touchpad pinch is not stopped by the mouse filter.
	overlay.gui_input.connect(
		func(event: InputEvent) -> void:
			if event is InputEventGesture:
				overlay.accept_event()
	)
	overlay.resized.connect(_update_covered_bottom)
	overlay.visibility_changed.connect(_update_covered_bottom)
	_order_bar.visibility_changed.connect(_update_order_overlay)
	_map.add_child(overlay)
	# Under the buttons, but over the building ranges, which are part of the map.
	_map.move_child(overlay, _borders.get_index() + 1)


## Puts the order row under the lists while they show and over the map while they do not.
func _place_order_bar() -> void:
	var parent: Control = _below if _lists_scroll.visible else _order_overlay
	if _order_bar.get_parent() != parent:
		_order_bar.reparent(parent, false)
	_update_order_overlay()


## The panel shows when the row is in it, except while the on-screen keyboard is open (the map is
## short then, and the row would cover most of it) or a letter's place is being picked (the next tap
## is not an order's).
func _update_order_overlay() -> void:
	var hidden := _keyboard_open or _draft.picking_place
	_order_overlay.visible = _has_row_over_map() and not hidden
	_update_covered_bottom()


func _has_row_over_map() -> bool:
	return _order_bar.visible and _order_bar.get_parent() == _order_overlay


## Counts the row as covering the map while the keyboard hides it too, so the map's height changing
## with the keyboard does not move a view that was dragged out from under the row.
func _update_covered_bottom() -> void:
	_map.covered_bottom = _order_overlay.size.y if _has_row_over_map() else 0.0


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
	_send_button.disabled = _removed or not _draft.can_send()


func _on_seats_toggled(pressed: bool) -> void:
	if pressed:
		_close_tap_panels()
		_fights_button.button_pressed = false
		_supply_button.button_pressed = false
		_build_button.button_pressed = false
		set_inbox_collapsed(true)
	_show_panels()


func _on_fights_toggled(pressed: bool) -> void:
	if pressed:
		_close_tap_panels()
		_seats_button.button_pressed = false
		_supply_button.button_pressed = false
		_build_button.button_pressed = false
		set_inbox_collapsed(true)
		_load_fights()
	_show_panels()


func _on_supply_toggled(pressed: bool) -> void:
	if pressed:
		_close_tap_panels()
		_seats_button.button_pressed = false
		_fights_button.button_pressed = false
		_build_button.button_pressed = false
		set_inbox_collapsed(true)
	_show_panels()


func _on_build_toggled(pressed: bool) -> void:
	if pressed:
		_close_tap_panels()
		_seats_button.button_pressed = false
		_fights_button.button_pressed = false
		_supply_button.button_pressed = false
		set_inbox_collapsed(true)
	_show_panels()


## Shows what is open, the inbox or the panel whose button is pressed, and gives that part of the
## screen its height only while something is open.
func _show_panels() -> void:
	_seats_panel.visible = _seats_button.button_pressed
	_fights_panel.visible = _fights_button.button_pressed
	_supply_panel.visible = _supply_button.button_pressed
	_build_panel.visible = _build_button.button_pressed
	_inbox_box.visible = not _inbox_collapsed
	var shown := _inbox_box.visible or _seats_panel.visible or _fights_panel.visible
	shown = shown or _supply_panel.visible or _build_panel.visible or _town_panel.visible
	shown = shown or _hold_desk.panel.visible
	_lists_scroll.visible = shown
	_below.size_flags_vertical = Control.SIZE_EXPAND_FILL if shown else Control.SIZE_SHRINK_BEGIN
	_place_order_bar()
	_town_desk.share_height()
	_mark_shown_seen()


func _load_fights() -> void:
	_fights_request += 1
	var request := _fights_request
	_fights_panel.show_loading()
	var answer := await service.fetch_fights(entry.game_id)
	if not is_inside_tree() or request != _fights_request:
		return
	var result: ApiResult = answer["result"]
	if not ConnectionBanner.is_connection_failure(result):
		_banner.observe(result)
	if result.ok:
		var fight_log: FightLog = answer["log"]
		_fights_panel.show_log(fight_log, _poller.view)
	else:
		_fights_panel.show_error(result.error_message)


## Collapses the inbox when it is open and expands it when it is collapsed.
func toggle_inbox() -> void:
	set_inbox_collapsed(not _inbox_collapsed)


## Closes or opens the inbox; opening it closes Seats, Fights, Supply, Build and Recruit. While none
## of them is open the map takes the freed height and the order row lies over the bottom of the map.
func set_inbox_collapsed(collapsed: bool) -> void:
	_inbox_collapsed = collapsed
	if not collapsed:
		_seats_button.button_pressed = false
		_fights_button.button_pressed = false
		_supply_button.button_pressed = false
		_close_tap_panels()
		_build_button.button_pressed = false
	_show_panels()
	_update_inbox_badge()


func is_inbox_collapsed() -> bool:
	return _inbox_collapsed


## Marks the received messages seen, but only while the inbox is open.
func _mark_shown_seen() -> void:
	if _inbox_collapsed or _poller == null or _poller.view == null:
		return
	inbox_seen.mark_seen(Inbox.received(_poller.view))


## The badge says "Hide inbox" while it is open, and "Inbox" with the count of unseen received
## messages while it is collapsed.
func _update_inbox_badge() -> void:
	if not _inbox_collapsed:
		_inbox_badge.text = INBOX_HIDE_TEXT
		return
	var unseen := 0
	if _poller != null and _poller.view != null:
		unseen = inbox_seen.unseen_count(Inbox.received(_poller.view))
	_inbox_badge.text = INBOX_SHOW_TEXT if unseen == 0 else "%s (%d new)" % [INBOX_SHOW_TEXT, unseen]


## Sends the draft. The text stays in the box unless the server accepts it, so a failed send can be
## retried (with the same idempotency key).
func send() -> void:
	if _removed or not _draft.can_send():
		return
	_send_button.disabled = true
	_status_label.text = "Sending..."
	# Sent as it stands, so a place still being picked is given up.
	_place_desk.stop_picking()
	var place := _draft.place
	var result := await service.send_message(entry.game_id, _draft.recipient, _draft.text, place)
	if not is_inside_tree():
		return
	# The status line now holds the send's outcome, so an accepted poll must not clear it.
	_poll_error_shown = false
	var lost := ConnectionBanner.is_connection_failure(result)
	if not lost:
		_banner.observe(result)
	if result.ok:
		_place_desk.clear_sent()
		_text_edit.text = ""
		_status_label.text = ""
		if GameService.is_queued(result):
			_queue_desk.report_queued(result, MESSAGE_QUEUED_TEXT)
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
	_loss_notice.show_view(view, loss_seen)
	service.settle_vote_starts(entry.game_id, view)
	_update_seats(view)
	_supply_panel.show_view(view)
	_upkeep.show_view(view, _poller.game_now_ms(view))
	_hold_desk.show_view(view)
	_fight_strip.refresh(view)
	_build_desk.show_view(view)
	_queue_desk.show_view(view)
	service.towns.settle(entry.game_id, view)
	if _town_panel.visible:
		_town_panel.show_view(view)
		if not _town_panel.visible:
			_show_panels()
	if _wagon_info.visible:
		_wagon_info.refresh(view, _poller.game_now_ms(view))
	_rebuild_list(_received_box, "Received", Inbox.received(view), false)
	_rebuild_list(_sent_box, "Sent", Inbox.sent(view), true)
	_mark_shown_seen()
	_update_inbox_badge()


func _on_loss_show(loss: GameView.Loss) -> void:
	_map.show_space(loss.space)


func _on_loss_dismissed(loss: GameView.Loss) -> void:
	var ids: Array[String] = [loss.unit_id]
	loss_seen.add(ids)
	_loss_notice.show_view(_poller.view, loss_seen)


## Opens, updates or closes the gravestone's info, under the loss notice when that shows.
func _show_loss_info(space: String) -> void:
	if space.is_empty():
		_loss_info.close()
		return
	var now := _poller.clock.now_ms(ServerClock.device_now_ms())
	_loss_info.show_space(_poller.view, space, now, loss_removed, _loss_notice.shown())
	var notice_height := _loss_notice.size.y if _loss_notice.visible else 0.0
	_loss_info.offset_top = LOSS_NOTICE_TOP + notice_height


func _place_strips() -> void:
	var top: float = LOSS_NOTICE_TOP
	for above: Control in [_loss_notice, _loss_info]:
		if above.visible:
			top += above.size.y
	_fight_strip.offset_top = top
	if _fight_strip.visible:
		top += _fight_strip.size.y
	_wagon_info.offset_top = top
	if _wagon_info.visible:
		top += _wagon_info.size.y
	_repair_strip.offset_top = top
	if _repair_strip.visible:
		top += _repair_strip.size.y
	_build_desk.strip.offset_top = top


func _on_loss_mark_removed(unit_ids: Array[String]) -> void:
	loss_removed.add(unit_ids)
	_loss_info.close()


func _on_space_tapped(space: String, unit_id: String = "") -> void:
	var keyboard_px: int = read_keyboard_height.call()
	if keyboard_px > 0 or _removed:
		return
	if _place_desk.is_picking():
		_place_desk.pick(space)
		return
	var was_selecting := _orders.is_selecting()
	_orders.tap(_poller.view, space, unit_id)
	# A tap that chooses a destination opens nothing; any other tap off a stone closes.
	var stone := "" if was_selecting else _loss_marks.space_of_tap(_map.tapped_at)
	_show_loss_info(stone)
	if was_selecting:
		_fight_strip.close()
		_wagon_info.close()
		_repair_strip.close()
		_build_desk.close()
	else:
		var now := _poller.clock.now_ms(ServerClock.device_now_ms())
		_fight_strip.open(_poller.view, space)
		_wagon_info.open(_poller.view, space, now)
		_repair_strip.open(_poller.view, space)
		_build_desk.open_for(space, now)
		_place_strips()
		_town_desk.open_for(space, now)
	var order_reported := _status_label.text in [ORDER_SENT_TEXT, ORDER_QUEUED_TEXT]
	if not was_selecting and _orders.is_selecting() and order_reported:
		_status_label.text = ""
	_update_order_bar()


## Closes a town's panel or the hold's.
func close_tap_panel() -> void:
	_close_tap_panels()
	_show_panels()


func _close_tap_panels() -> void:
	_town_panel.close()
	_hold_desk.panel.close()


func _on_unit_chosen(unit_id: String) -> void:
	# The player is back at the order, so the next tap is its destination.
	if _place_desk.is_picking():
		_place_desk.remove()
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
		if GameService.is_queued(result):
			_queue_desk.report_queued(result, ORDER_QUEUED_TEXT)
		refresh_now()
	else:
		_orders.sync(_poller.view)
		_status_label.text = ORDER_LOST_TEXT % result.error_message if lost else result.error_message
	_update_order_bar()


## A connection failure goes to the banner (dropping an older poll error text); any other poll
## failure is shown in the status line.
func _on_refresh_failed(result: ApiResult) -> void:
	if result.error_code == "game_not_found":
		_check_removed()
	if _banner.observe(result):
		if _poll_error_shown:
			_poll_error_shown = false
			_status_label.text = ""
		return
	_poll_error_shown = true
	_status_label.text = result.error_message


## Asks the game list whether this account was removed: a lost seat answers like an unknown game.
func _check_removed() -> void:
	if _checking_removed or _removal_ruled_out or _removed:
		return
	_checking_removed = true
	var answer := await service.list_games()
	_checking_removed = false
	if not is_inside_tree():
		return
	var result: ApiResult = answer["result"]
	var removed: Array[String] = []
	removed.assign(answer["removed"])
	if removed.has(entry.game_id):
		_show_removed()
	else:
		# A list that could not be read rules nothing out.
		_removal_ruled_out = result.ok


func _show_removed() -> void:
	_removed = true
	_poller.stop()
	_forget_selected_order()
	_orders.clear()
	_update_order_bar()
	_status_label.text = ""
	_place_desk.remove()
	_notice_label.text = REMOVED_TEXT
	_notice_label.visible = true
	_upkeep.clear()
	_queue_desk.panel.clear()
	_seats_button.button_pressed = false
	_seats_button.disabled = true
	_fights_button.button_pressed = false
	_fights_button.disabled = true
	_supply_button.button_pressed = false
	_supply_button.disabled = true
	_build_button.button_pressed = false
	_build_button.disabled = true
	_hold_desk.button.disabled = true
	_fight_strip.close()
	_repair_strip.close()
	_build_desk.close()
	close_tap_panel()
	_update_send_button()


func _update_seats(view: GameView) -> void:
	var count := SeatsPanel.other_votes(view).size()
	var votes := "%d vote" % count if count == 1 else "%d votes" % count
	_seats_button.text = SEATS_TEXT if count == 0 else "%s (%s)" % [SEATS_TEXT, votes]
	_notice_label.text = SeatsPanel.notice_text(view)
	_notice_label.visible = not _notice_label.text.is_empty()
	_seats_panel.show_view(view, entry.recipient_seats(), _voting)


## Starts a vote to kick `target_seat`.
func start_vote(target_seat: int) -> void:
	await _vote(service.start_kick_vote.bind(entry.game_id, target_seat))


## Says yes to an open vote.
func vote_yes(vote_id: String) -> void:
	await _vote(service.vote_yes.bind(entry.game_id, vote_id))


## Takes this seat's yes on an open vote back.
func withdraw_yes(vote_id: String) -> void:
	await _vote(service.withdraw_yes.bind(entry.game_id, vote_id), YES_TAKEN_BACK_TEXT)


## Copies the host's invite code. The confirmation stays until the next accepted poll.
func copy_code(code: String) -> void:
	write_clipboard.call(code)
	# The status line no longer holds a poll error.
	_poll_error_shown = false
	_status_label.text = CODE_COPIED_TEXT


## Runs one vote command; `sent_text` is the status line once the server has accepted it.
func _vote(command: Callable, sent_text: String = VOTE_SENT_TEXT) -> void:
	if _voting or _removed or _poller.view == null:
		return
	_voting = true
	_update_seats(_poller.view)
	_status_label.text = "Sending vote..."
	var result: ApiResult = await command.call()
	if not is_inside_tree():
		return
	_voting = false
	if _removed:
		return
	# The status line now holds the vote's outcome, so an accepted poll must not clear it.
	_poll_error_shown = false
	var lost := ConnectionBanner.is_connection_failure(result)
	if not lost:
		_banner.observe(result)
	if result.ok:
		_status_label.text = sent_text
		refresh_now()
	else:
		_status_label.text = VOTE_LOST_TEXT % result.error_message if lost else result.error_message
	_update_seats(_poller.view)


## A poll was accepted: hide the banner and drop the poll error text or the copy confirmation, but
## leave a send message alone.
func _on_refresh_accepted() -> void:
	_removal_ruled_out = false
	_banner.recovered()
	_queue_desk.settle_notice()
	if _poll_error_shown or _status_label.text == CODE_COPIED_TEXT:
		_poll_error_shown = false
		_status_label.text = ""


func _rebuild_list(
		box: VBoxContainer,
		heading: String,
		messages: Array[GameView.Message],
		is_sent: bool,
) -> void:
	# The text of each line and the place its button shows, or "".
	var rows: Array = []
	for message in messages:
		if is_sent:
			var to := GameEntry.seat_label(message.to_seat)
			rows.append(["To %s (%s): %s" % [to, Inbox.sent_state(message), message.body], ""])
		else:
			var from := GameEntry.seat_label(message.from_seat)
			rows.append(["From %s: %s" % [from, message.body], message.place])
	# Rebuilt only on a change: a new button would lose a tap that is under way.
	if rows == box.get_meta(&"rows", []):
		return
	box.set_meta(&"rows", rows)
	for child in box.get_children():
		child.queue_free()
	var title := Label.new()
	title.text = heading
	box.add_child(title)
	for row: Array in rows:
		var line := Label.new()
		line.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		line.text = row[0]
		box.add_child(line)
		var place: String = row[1]
		if not place.is_empty():
			box.add_child(_place_desk.show_button(place))


## Asks the server for a fresh view now (also used after a send).
func refresh_now() -> void:
	if not _removed:
		_poller.refresh()
