class_name GameView
extends RefCounted
## One seat's view of a game, parsed from `GET /games/:id/view`. `parse` returns null for a body
## that does not have the expected shape, so a bad answer never half-replaces a good view.


## A bearer's travel along its current edge. Times are server milliseconds.
class Travel:
	extends RefCounted
	var from_space: String = ""
	var to_space: String = ""
	var departed_at: int = 0
	var arrives_at: int = 0
	var destination: String = ""

	## 0.0 at departure to 1.0 at arrival, from the given server time.
	func progress(server_ms: int) -> float:
		var span := arrives_at - departed_at
		if span <= 0:
			return 1.0
		return clampf(float(server_ms - departed_at) / float(span), 0.0, 1.0)


class OwnBearer:
	extends RefCounted
	var slot: int = 0
	var state: String = ""
	## Null while the bearer waits at the hold.
	var travel: Travel = null


class OtherBearer:
	extends RefCounted
	var seat: int = 0
	var travel: Travel = null


class Message:
	extends RefCounted
	var id: String = ""
	var from_seat: int = 0
	var to_seat: int = 0
	var body: String = ""
	var sent_at: int = 0
	## -1 until delivered.
	var delivered_at: int = -1

	func is_delivered() -> bool:
		return delivered_at >= 0


class Edge:
	extends RefCounted
	var from_space: String = ""
	var to_space: String = ""
	var length: float = 0.0


var server_time: int = 0
var revision: int = 0
var seat: int = 0
## The server's refresh interval for this game in milliseconds, or -1 when it sets none.
var refresh_interval_ms: int = -1
var spaces: Array[String] = []
var edges: Array[Edge] = []
var own_bearers: Array[OwnBearer] = []
var others: Array[OtherBearer] = []
var messages: Array[Message] = []


## JSON numbers arrive as floats; whole numbers built in code are ints. Both count.
static func is_num(value: Variant) -> bool:
	return typeof(value) == TYPE_FLOAT or typeof(value) == TYPE_INT


static func parse(body: Dictionary) -> GameView:
	var view := GameView.new()
	for key: String in ["serverTime", "revision", "seat"]:
		if not is_num(body.get(key)):
			return null
	view.server_time = int(body["serverTime"])
	view.revision = int(body["revision"])
	view.seat = int(body["seat"])
	var refresh: Variant = body.get("refreshIntervalMs")
	if refresh != null:
		if not is_num(refresh):
			return null
		var refresh_ms := int(refresh)
		var min_ms := int(ClientConfig.MIN_REFRESH_SEC * 1000.0)
		var max_ms := int(ClientConfig.MAX_REFRESH_SEC * 1000.0)
		# An out-of-range number is ignored, as if the server had set none.
		if refresh_ms >= min_ms and refresh_ms <= max_ms:
			view.refresh_interval_ms = refresh_ms
	var map_value: Variant = body.get("map")
	var units_value: Variant = body.get("units")
	var messages_value: Variant = body.get("messages")
	if not map_value is Dictionary or not units_value is Dictionary or not messages_value is Array:
		return null
	var map_dict: Dictionary = map_value
	var units: Dictionary = units_value
	var message_list: Array = messages_value
	if not (map_dict.get("spaces") is Array and map_dict.get("edges") is Array):
		return null
	if not (units.get("bearers") is Array and units.get("others") is Array):
		return null
	var space_list: Array = map_dict["spaces"]
	for space: Variant in space_list:
		if not space is String:
			return null
		var space_text: String = space
		view.spaces.append(space_text)
	var edge_list: Array = map_dict["edges"]
	for raw_edge: Variant in edge_list:
		var edge := _parse_edge(raw_edge)
		if edge == null:
			return null
		view.edges.append(edge)
	var bearer_list: Array = units["bearers"]
	for raw_bearer: Variant in bearer_list:
		if not raw_bearer is Dictionary:
			return null
		var bearer_dict: Dictionary = raw_bearer
		if not (is_num(bearer_dict.get("slot")) and bearer_dict.get("state") is String):
			return null
		var bearer := OwnBearer.new()
		bearer.slot = int(bearer_dict["slot"])
		bearer.state = str(bearer_dict["state"])
		var travel_value: Variant = bearer_dict.get("travel")
		if travel_value != null:
			bearer.travel = _parse_travel(travel_value)
			if bearer.travel == null:
				return null
		view.own_bearers.append(bearer)
	var other_list: Array = units["others"]
	for raw_other: Variant in other_list:
		if not raw_other is Dictionary:
			return null
		var other_dict: Dictionary = raw_other
		if not is_num(other_dict.get("seat")):
			return null
		var other := OtherBearer.new()
		other.seat = int(other_dict["seat"])
		other.travel = _parse_travel(other_dict.get("travel"))
		if other.travel == null:
			return null
		view.others.append(other)
	for raw_message: Variant in message_list:
		var message := _parse_message(raw_message)
		if message == null:
			return null
		view.messages.append(message)
	return view


static func _parse_edge(raw: Variant) -> Edge:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	if not (data.get("from") is String and data.get("to") is String):
		return null
	if not is_num(data.get("length")):
		return null
	var edge := Edge.new()
	edge.from_space = str(data["from"])
	edge.to_space = str(data["to"])
	edge.length = float(data["length"])
	return edge


static func _parse_travel(raw: Variant) -> Travel:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	for key: String in ["from", "to", "destination"]:
		if not data.get(key) is String:
			return null
	if not (is_num(data.get("departedAt")) and is_num(data.get("arrivesAt"))):
		return null
	var travel := Travel.new()
	travel.from_space = str(data["from"])
	travel.to_space = str(data["to"])
	travel.destination = str(data["destination"])
	travel.departed_at = int(data["departedAt"])
	travel.arrives_at = int(data["arrivesAt"])
	return travel


static func _parse_message(raw: Variant) -> Message:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	if not (data.get("id") is String and data.get("body") is String):
		return null
	for key: String in ["fromSeat", "toSeat", "sentAt"]:
		if not is_num(data.get(key)):
			return null
	# Always sent; null means undelivered.
	if not data.has("deliveredAt"):
		return null
	var delivered: Variant = data["deliveredAt"]
	if delivered != null and not is_num(delivered):
		return null
	var message := Message.new()
	message.id = str(data["id"])
	message.body = str(data["body"])
	message.from_seat = int(data["fromSeat"])
	message.to_seat = int(data["toSeat"])
	message.sent_at = int(data["sentAt"])
	if delivered != null:
		message.delivered_at = int(delivered)
	return message
