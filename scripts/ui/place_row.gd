class_name PlaceRow
extends PanelContainer
## The row above the composer for a letter's place (#577), shown only while one is being picked or
## is on the letter: what to do or which space, and "Cancel" or "Remove". It names the space by its
## id only, never by what is there. It only reports presses; `PlaceDesk` changes the draft.

signal remove_pressed

const PICK_TEXT := "Tap a space on the map for the letter."
const PLACE_TEXT := "Letter place: %s"
const CANCEL_TEXT := "Cancel"
const REMOVE_TEXT := "Remove"

var _label: Label
var _button: Button


func _init() -> void:
	visible = false
	theme_type_variation = GameTheme.BAR
	var row := HBoxContainer.new()
	add_child(row)
	_label = Label.new()
	_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	row.add_child(_label)
	_button = Button.new()
	_button.pressed.connect(remove_pressed.emit)
	row.add_child(TouchLayout.touch_sized(_button))


func show_draft(draft: MessageDraft) -> void:
	visible = draft.picking_place or not draft.place.is_empty()
	_label.text = PICK_TEXT if draft.picking_place else PLACE_TEXT % draft.place
	_button.text = CANCEL_TEXT if draft.picking_place else REMOVE_TEXT


func text() -> String:
	return _label.text


func button() -> Button:
	return _button
