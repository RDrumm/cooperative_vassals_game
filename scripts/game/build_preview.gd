class_name BuildPreview
extends RefCounted
## What `GET /games/:id/builds/preview` says about a building before it is built (#506): what it
## takes and makes, and the routes its Wagons would take.

var space: String = ""
var building: String = ""
## Where the Builder and the Wagons stop: `space`, except for a fishery.
var access: String = ""
var cost: Array[GameView.Cargo] = []
## What it sends once finished (one entry).
var makes: Array[GameView.Cargo] = []
## From the hold to `access`, both included.
var materials_route: Array[String] = []
## The town its goods would go to, or "" with none in reach.
var town: String = ""
## From `access` to `town`, both included; empty with no town.
var product_route: Array[String] = []


## The preview `body` describes, or null when it is not of the expected shape.
static func parse(body: Dictionary) -> BuildPreview:
	for key: String in ["space", "building", "access"]:
		if not body.get(key) is String:
			return null
	var preview := BuildPreview.new()
	preview.space = str(body["space"])
	preview.building = str(body["building"])
	preview.access = str(body["access"])
	if not GameView._parse_cargo(body.get("cost"), preview.cost):
		return null
	if not GameView._parse_cargo([body.get("makes")], preview.makes):
		return null
	if not body.has("town") or (body["town"] != null and not body["town"] is String):
		return null
	preview.town = "" if body["town"] == null else str(body["town"])
	if not _read_route(body.get("materialsRoute"), preview.materials_route):
		return null
	if not _read_route(body.get("productRoute"), preview.product_route):
		return null
	return preview


static func _read_route(value: Variant, into: Array[String]) -> bool:
	if not value is Array:
		return false
	var list: Array = value
	for space_id: Variant in list:
		if not space_id is String:
			return false
		into.append(str(space_id))
	return true
