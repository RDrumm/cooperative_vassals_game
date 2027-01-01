class_name PlaceDesk
extends RefCounted
## What the game screen does for a letter's place (#577). The writer: `add_button` in the composer
## closes what lies over the map, the screen gives the next tap to `pick`, and `row` above the
## composer says so and cancels or removes it. The reader: `show_button` under a received letter
## closes the same and moves the map to the place.

const ADD_TEXT := "+ Location"
const SHOW_TEXT := "Show place"

var add_button := Button.new()
var row := PlaceRow.new()

var _screen: GameScreen
var _draft: MessageDraft


func _init(screen: GameScreen, draft: MessageDraft) -> void:
	_screen = screen
	_draft = draft
	add_button.text = ADD_TEXT
	add_button.pressed.connect(_on_add)
	TouchLayout.touch_sized(add_button)
	row.remove_pressed.connect(remove)


func is_picking() -> bool:
	return _draft.picking_place


## The tap on the map that picks the place, outlined until the next tap.
func pick(space: String) -> void:
	_draft.pick_place(space)
	_screen._map.highlight_space = space
	update()


## Takes the place off the letter, or gives up picking one.
func remove() -> void:
	_unmark()
	_draft.remove_place()
	update()


## Stops picking, for a letter sent as it stands.
func stop_picking() -> void:
	_draft.picking_place = false
	update()


## Called after the server accepted the letter.
func clear_sent() -> void:
	_unmark()
	_draft.clear_sent()
	update()


## Shows the composer's button and the row above it as the draft stands.
func update() -> void:
	add_button.visible = _draft.place.is_empty() and not _draft.picking_place
	add_button.disabled = _screen._removed
	row.show_draft(_draft)
	_screen._update_order_overlay()


func show_button(space: String) -> Button:
	var button := Button.new()
	button.text = SHOW_TEXT
	button.size_flags_horizontal = Control.SIZE_SHRINK_BEGIN
	# Passes a drag on to the list's scroll.
	button.mouse_filter = Control.MOUSE_FILTER_PASS
	button.pressed.connect(_on_show.bind(space))
	TouchLayout.touch_sized(button)
	return button


func _on_add() -> void:
	# Closes the on-screen keyboard, which would keep the map from taking the tap.
	_screen._text_edit.release_focus()
	_uncover_map()
	_draft.start_place_pick()
	update()


func _on_show(space: String) -> void:
	_uncover_map()
	_screen._map.show_space(space)


## Takes the outline off the letter's place, unless the map outlines something else by now.
func _unmark() -> void:
	if not _draft.place.is_empty() and _screen._map.highlight_space == _draft.place:
		_screen._map.highlight_space = ""


## Closes the lists, the panels and what lies over the top of the map.
func _uncover_map() -> void:
	var headers: Array[Button] = [
		_screen._seats_button,
		_screen._fights_button,
		_screen._supply_button,
		_screen._build_button,
	]
	for header in headers:
		header.button_pressed = false
	_screen._close_tap_panels()
	_screen._wagon_info.close()
	_screen._repair_strip.close()
	_screen._build_desk.close()
	_screen._loss_info.close()
	_screen.set_inbox_collapsed(true)
