class_name SendQueueState
extends RefCounted
## The view's `sendQueue` (#496): the seat's own orders and messages waiting for a free bearer, in
## the order they leave, and the most it can hold.


## One waiting order or message.
class Item:
	extends RefCounted
	var id: String = ""
	## "order" or "message".
	var kind: String = ""
	## An order's unit and where it is to go.
	var unit_id: String = ""
	var destination: String = ""
	## A message's recipient, text and the space it carries ("" for none).
	var to_seat: int = -1
	var body: String = ""
	var place: String = ""


var limit: int = 0
var items: Array[Item] = []


## Null when `value` is not a send queue.
static func parse(value: Variant) -> SendQueueState:
	if not value is Dictionary:
		return null
	var data: Dictionary = value
	if not GameView.is_num(data.get("limit")) or not data.get("items") is Array:
		return null
	var state := SendQueueState.new()
	state.limit = int(data["limit"])
	var list: Array = data["items"]
	for raw: Variant in list:
		var item := _parse_item(raw)
		if item == null:
			return null
		state.items.append(item)
	return state


static func _parse_item(raw: Variant) -> Item:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	if not data.get("id") is String or not data.get("kind") is String:
		return null
	var item := Item.new()
	item.id = str(data["id"])
	item.kind = str(data["kind"])
	if item.kind == "order":
		if not data.get("unitId") is String or not data.get("destination") is String:
			return null
		item.unit_id = str(data["unitId"])
		item.destination = str(data["destination"])
		return item
	# The place is left out without one.
	var place: Variant = data.get("place", "")
	if item.kind != "message" or not GameView.is_num(data.get("toSeat")):
		return null
	if not data.get("body") is String or not place is String:
		return null
	item.to_seat = int(data["toSeat"])
	item.body = str(data["body"])
	item.place = str(place)
	return item
