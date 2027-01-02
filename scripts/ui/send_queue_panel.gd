class_name SendQueuePanel
extends ReorderList
## The inbox's "Waiting for a bearer" list (#496): the seat's orders and messages that are not sent
## yet, in the order they leave, each with a handle to drag it and a button to remove it. An order
## shows its destination on the map when pressed, a message its place. Hidden while nothing waits.

const HEADING_TEXT := "Waiting for a bearer (%d of %d)"

var _view: GameView


## "1. Order: Scout to Marrowford" or "2. Message to Seat 2: hello".
static func item_text(view: GameView, item: SendQueueState.Item, number: int) -> String:
	if item.kind == "order":
		var who := "Unit"
		for unit in view.own_units:
			if unit.id == item.unit_id:
				who = OrderDraft.unit_name(view, unit)
		var where := MapMarkers.space_label(view, item.destination)
		return "%d. Order: %s to %s" % [number, who, where]
	var text_now := "%d. Message to %s: %s" % [
		number,
		GameEntry.seat_label(item.to_seat),
		item.body,
	]
	if not item.place.is_empty():
		text_now += "\nWith a location: %s" % MapMarkers.space_label(view, item.place)
	return text_now


func show_view(view: GameView) -> void:
	_view = view
	if _dragged.is_empty():
		_rebuild()


## Forgets the view and hides the list, also while a row is held.
func clear() -> void:
	_view = null
	_dragged = ""
	_rebuild()


## The heading as shown, or "" while the list is hidden.
func heading() -> String:
	if not visible or get_child_count() == 0:
		return ""
	return (get_child(0) as Label).text


## The waiting item `id` of the shown view, or null.
func item(id: String) -> SendQueueState.Item:
	if _view == null:
		return null
	for entry in _view.send_queue.items:
		if entry.id == id:
			return entry
	return null


func _can_move(id: String) -> bool:
	return item(id) != null


func _row_text(id: String, number: int) -> String:
	var found := item(id)
	return "" if found == null else item_text(_view, found, number)


func _fill() -> void:
	visible = _view != null and not _view.send_queue.items.is_empty()
	if not visible:
		return
	_add_label(HEADING_TEXT % [_view.send_queue.items.size(), _view.send_queue.limit])
	for entry in _view.send_queue.items:
		var space := entry.destination if entry.kind == "order" else entry.place
		_add_remove(_add_row(entry.id, space), entry.id)
