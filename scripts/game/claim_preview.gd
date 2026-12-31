class_name ClaimPreview
extends RefCounted
## What `GET /games/:id/towns/:space/claim` says about claiming an outer town reserved for the seat
## (#505): what it takes, the way the supply Wagon would go and whether one is on its way.

var space: String = ""
var cost: Array[GameView.Cargo] = []
## From the hold to the town, both included.
var route: Array[String] = []
var on_its_way: bool = false


## The preview `body` describes, or null when it is not of the expected shape.
static func parse(body: Dictionary) -> ClaimPreview:
	if not body.get("space") is String or not body.get("onItsWay") is bool:
		return null
	var preview := ClaimPreview.new()
	preview.space = str(body["space"])
	preview.on_its_way = bool(body["onItsWay"])
	if not GameView._parse_cargo(body.get("cost"), preview.cost):
		return null
	var route: Variant = body.get("route")
	if not route is Array:
		return null
	var list: Array = route
	for space_id: Variant in list:
		if not space_id is String:
			return null
		preview.route.append(str(space_id))
	return preview
